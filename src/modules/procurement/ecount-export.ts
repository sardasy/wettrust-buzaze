import { prisma } from "@/lib/prisma";
import {
  createEcountProvider,
  type DecimalUnitPricePolicy,
  type EcountPurchaseOrderUploadRow,
  type EcountPurchaseReceiptUploadRow,
  type EcountUploadConfig,
} from "@/modules/ecount-adapter";
import {
  createItemMatcher,
  getCompanyProfile,
  listItems,
} from "@/modules/master";
import { calculateLineAmounts } from "./math";
import { kstDate } from "@/modules/m7/shared/time";

const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;

async function loadUploadConfig(): Promise<EcountUploadConfig> {
  const profile = await getCompanyProfile();
  const policy: DecimalUnitPricePolicy =
    profile?.decimalUnitPricePolicy === "ZERO_PRICE"
      ? "ZERO_PRICE"
      : "ROUND_AND_NOTE";

  return {
    warehouseCode: profile?.ecountWarehouseCode ?? "00001",
    managerCode: profile?.ecountManagerCode ?? "SCM01",
    taxableTradeType: profile?.ecountTaxableTradeType ?? "21",
    zeroRatedTradeType: profile?.ecountZeroRatedTradeType ?? "22",
    decimalUnitPricePolicy: policy,
  };
}

export function resolveWarehouseCodeFromDeliveryLocation(
  deliveryLocation: string | null | undefined,
  manufacturers: Array<{ code: string; name: string; ecountWarehouseCode: string }>
): string | undefined {
  const loc = deliveryLocation?.trim();
  if (!loc) return undefined;

  const direct = manufacturers.find(
    (m) =>
      m.name === loc ||
      m.code.toLowerCase() === loc.toLowerCase() ||
      m.ecountWarehouseCode.toLowerCase() === loc.toLowerCase()
  );
  if (direct?.ecountWarehouseCode.trim()) {
    return direct.ecountWarehouseCode.trim();
  }

  if (/다이아|dia/i.test(loc)) {
    const m = manufacturers.find((x) => x.code === "DIA" || x.ecountWarehouseCode === "W-DIA");
    return m?.ecountWarehouseCode.trim() || "W-DIA";
  }
  if (/뉴앤뉴|newnnew/i.test(loc)) {
    const m = manufacturers.find((x) => x.code === "NEWNNEW" || x.ecountWarehouseCode === "W-NN");
    return m?.ecountWarehouseCode.trim() || "W-NN";
  }
  if (/세종|sejong/i.test(loc)) {
    const m = manufacturers.find((x) => x.code === "SEJONG" || x.ecountWarehouseCode === "W-SJ");
    return m?.ecountWarehouseCode.trim() || "W-SJ";
  }

  return undefined;
}

export async function exportPurchaseOrdersToEcount(params: {
  poIds?: string[];
  yearMonth?: string;
  configOverride?: Partial<EcountUploadConfig>;
}) {
  const [baseConfig, items] = await Promise.all([
    loadUploadConfig(),
    listItems(),
  ]);
  const config: EcountUploadConfig = {
    ...baseConfig,
    ...params.configOverride,
  };

  const itemById = new Map(items.map((i) => [i.id, i]));
  const itemMatcher = createItemMatcher(
    items.map((i) => ({ ...i, vendorName: i.vendor?.name ?? null }))
  );

  const orders = await prisma.purchaseOrder.findMany({
    where: params.poIds
      ? { id: { in: params.poIds } }
      : params.yearMonth
      ? {
          OR: [
            { orderDate: { startsWith: `${params.yearMonth}-` } },
            { requestedDeliveryDate: { startsWith: `${params.yearMonth}-` } },
            {
              lines: {
                some: {
                  receipts: {
                    some: { receiptDate: { startsWith: `${params.yearMonth}-` } },
                  },
                },
              },
            },
          ],
        }
      : undefined,
    include: {
      vendor: true,
      lines: { orderBy: { lineCode: "asc" } },
    },
    orderBy: { poNumber: "asc" },
  });

  if (orders.length === 0) {
    throw new Error("ECOUNT 발주서 업로드 대상 발주 건이 없습니다.");
  }

  const needsManufacturers = orders.some(
    (order) =>
      order.poNumber.startsWith("MRP-") ||
      order.lines.some((line) => Boolean(line.manufacturerId || line.deliveryLocation))
  );
  const manufacturers = needsManufacturers
    ? await prisma.manufacturer.findMany({
        select: { id: true, code: true, name: true, ecountWarehouseCode: true },
      })
    : [];
  const manufacturersById = new Map(manufacturers.map((manufacturer) => [manufacturer.id, manufacturer]));

  // Check duplicate export warning per poNumber (Fitness ⑥)
  const existingBatches = await prisma.ecountUploadBatch.findMany({
    where: {
      docType: "PURCHASE_ORDER",
      poNumber: { in: orders.map((o) => o.poNumber) },
    },
  });
  const duplicateWarnings: string[] = [];
  const existingPoSet = new Set(existingBatches.map((b) => b.poNumber));

  const uploadRows: EcountPurchaseOrderUploadRow[] = [];
  const batchPayloads: {
    poNumber: string;
    rowCount: number;
    totalSupplyAmount: bigint;
  }[] = [];

  let sequence = 0;
  orders.forEach((order) => {
    if (existingPoSet.has(order.poNumber)) {
      duplicateWarnings.push(
        `중복 업로드 경고: 발주번호 ${order.poNumber}의 ECOUNT 발주서 파일이 이미 생성된 이력이 있습니다.`
      );
    }

    const sequenceByWarehouse = new Map<string, string>();
    let orderSupply = 0n;

    for (const line of order.lines) {
      const matchedItem =
        (line.itemId ? itemById.get(line.itemId) : null) ??
        itemMatcher.match({
          vendorId: order.vendorId,
          vendorName: order.vendor.name,
          rawItemName: line.itemName,
        });

      const qty = Number(line.orderQty);
      const unitPrice = Number(line.unitPrice);
      const { supplyAmount, vatAmount } = calculateLineAmounts({
        netQty: qty,
        unitPrice,
        taxType: line.taxType,
      });
      orderSupply += supplyAmount;

      let warehouseCode: string | undefined;
      if (line.manufacturerId || order.poNumber.startsWith("MRP-")) {
        // Older MRP orders only recorded the delivery location on each line.
        const matches = manufacturers.filter((manufacturer) => manufacturer.name === line.deliveryLocation);
        const manufacturer = line.manufacturerId ? manufacturersById.get(line.manufacturerId)
          : matches.length === 1 ? matches[0] : undefined;
        warehouseCode = manufacturer?.ecountWarehouseCode.trim();
        if (!warehouseCode) throw new Error(`${line.lineCode}: 제조소의 ECOUNT 입고창고를 확인하세요.`);
      } else if (line.deliveryLocation) {
        warehouseCode = resolveWarehouseCodeFromDeliveryLocation(
          line.deliveryLocation,
          manufacturers
        );
      }
      const warehouseKey = warehouseCode ?? config.warehouseCode;
      let seqNo = sequenceByWarehouse.get(warehouseKey);
      if (!seqNo) {
        seqNo = String(++sequence);
        sequenceByWarehouse.set(warehouseKey, seqNo);
      }

      uploadRows.push({
        orderDate: order.orderDate,
        sequenceNo: seqNo,
        poNumber: order.poNumber,
        lineCode: line.lineCode,
        ecountVendorCode: order.vendor.ecountVendorCode ?? "",
        vendorName: order.vendor.name,
        requestedDeliveryDate: order.requestedDeliveryDate,
        warehouseCode,
        ecountItemCode: matchedItem?.ecountItemCode ?? matchedItem?.ecountCode ?? "",
        itemName: line.itemName,
        spec: line.spec,
        quantity: qty,
        unitPrice,
        supplyAmount,
        vatAmount,
        taxType: line.taxType,
      });
    }

    batchPayloads.push({
      poNumber: order.poNumber,
      rowCount: order.lines.length,
      totalSupplyAmount: orderSupply,
    });
  });

  const provider = createEcountProvider();
  const written = await provider.writePurchaseOrderUpload({
    rows: uploadRows,
    config,
  });

  const fileName = `ECOUNT_발주서입력_${params.yearMonth ?? kstDate(new Date())}.xlsx`;

  await prisma.ecountUploadBatch.createMany({
    data: batchPayloads.map((b) => ({
      docType: "PURCHASE_ORDER",
      poNumber: b.poNumber,
      trackingKey: b.poNumber,
      fileName,
      status: "UPLOAD_PENDING",
      rowCount: b.rowCount,
      totalSupplyAmount: b.totalSupplyAmount,
    })),
  });

  return {
    fileName,
    duplicateWarnings,
    ...written,
  };
}

export async function exportPurchaseReceiptsToEcount(params: {
  yearMonth: string;
  receiptIds?: string[];
  configOverride?: Partial<EcountUploadConfig>;
}) {
  const [baseConfig, items] = await Promise.all([
    loadUploadConfig(),
    listItems(),
  ]);
  const config: EcountUploadConfig = {
    ...baseConfig,
    ...params.configOverride,
  };

  const itemById = new Map(items.map((i) => [i.id, i]));
  const itemMatcher = createItemMatcher(
    items.map((i) => ({ ...i, vendorName: i.vendor?.name ?? null }))
  );

  const receipts = await prisma.receipt.findMany({
    where: {
      status: "CONFIRMED",
      ...(params.receiptIds
        ? { id: { in: params.receiptIds } }
        : { receiptDate: { startsWith: `${params.yearMonth}-` } }),
    },
    include: {
      poLine: {
        include: {
          order: { include: { vendor: true } },
        },
      },
    },
    orderBy: [{ receiptDate: "asc" }, { receiptCode: "asc" }],
  });

  if (receipts.length === 0) {
    throw new Error("ECOUNT 구매입력 업로드 대상 입고 건이 없습니다.");
  }

  const poNumbers = Array.from(
    new Set(receipts.map((r) => r.poLine.order.poNumber))
  );
  const existingBatches = await prisma.ecountUploadBatch.findMany({
    where: {
      docType: "PURCHASE_RECEIPT",
      poNumber: { in: poNumbers },
    },
  });
  const existingTrackingSet = new Set(existingBatches.map((b) => b.trackingKey));
  const duplicateWarnings: string[] = [];

  const uploadRows: EcountPurchaseReceiptUploadRow[] = [];
  const batchRecords: {
    poNumber: string;
    trackingKey: string;
    totalSupplyAmount: bigint;
  }[] = [];

  receipts.forEach((rec, idx) => {
    const order = rec.poLine.order;
    const vendor = order.vendor;
    const trackingKey = `${order.poNumber}-${rec.poLine.lineCode}/${rec.receiptCode}`;

    if (existingTrackingSet.has(trackingKey)) {
      duplicateWarnings.push(
        `중복 업로드 경고: 입고 건 ${trackingKey}의 ECOUNT 구매입력 파일이 이미 생성된 이력이 있습니다.`
      );
    }

    const matchedItem =
      (rec.poLine.itemId ? itemById.get(rec.poLine.itemId) : null) ??
      itemMatcher.match({
        vendorId: vendor.id,
        vendorName: vendor.name,
        rawItemName: rec.poLine.itemName,
      });

    const netQty = rec.type === "RETURN" ? -Number(rec.quantity) : Number(rec.quantity);
    const unitPrice = Number(rec.poLine.unitPrice);
    const { supplyAmount, vatAmount } = calculateLineAmounts({
      netQty,
      unitPrice,
      taxType: rec.poLine.taxType,
    });

    uploadRows.push({
      receiptDate: rec.receiptDate,
      sequenceNo: String(idx + 1), // 1 receipt = 1 sequenceNo (max 4 chars)
      poNumber: order.poNumber,
      lineCode: rec.poLine.lineCode,
      receiptCode: rec.receiptCode,
      ecountVendorCode: vendor.ecountVendorCode ?? "",
      vendorName: vendor.name,
      ecountItemCode: matchedItem?.ecountItemCode ?? matchedItem?.ecountCode ?? "",
      itemName: rec.poLine.itemName,
      spec: rec.poLine.spec,
      quantity: netQty,
      unitPrice,
      supplyAmount,
      vatAmount,
      taxType: rec.poLine.taxType,
    });

    batchRecords.push({
      poNumber: order.poNumber,
      trackingKey,
      totalSupplyAmount: supplyAmount,
    });
  });

  const provider = createEcountProvider();
  const written = await provider.writePurchaseReceiptUpload({
    rows: uploadRows,
    config,
  });

  const fileName = `ECOUNT_구매입력_${params.yearMonth}.xlsx`;

  await prisma.ecountUploadBatch.createMany({
    data: batchRecords.map((b) => ({
      docType: "PURCHASE_RECEIPT",
      poNumber: b.poNumber,
      trackingKey: b.trackingKey,
      fileName,
      status: "UPLOAD_PENDING",
      rowCount: 1,
      totalSupplyAmount: b.totalSupplyAmount,
    })),
  });

  return {
    fileName,
    duplicateWarnings,
    ...written,
  };
}

/**
 * Fitness ⑦: Confirms UPLOAD_PENDING batches as SYNCED when their poNumber/trackingKey
 * appears in next-day ECOUNT purchase report remark, and flags >3-day unconfirmed batches.
 */
export async function confirmEcountSyncFromPurchaseReport(params: {
  buffer: Buffer | Uint8Array;
  reportFileName: string;
  asOf?: Date;
  now?: Date;
}) {
  const provider = createEcountProvider();
  const parsed = await provider.readMonthlyPurchaseReport({
    buffer: params.buffer,
    asOf: params.asOf,
  });

  const remarks = parsed.rows
    .map((r) => (r.remark ?? "").trim())
    .filter(Boolean);

  const pendingBatches = await prisma.ecountUploadBatch.findMany({
    where: { status: "UPLOAD_PENDING" },
  });

  const syncedIds: string[] = [];
  const syncTime = params.asOf ?? new Date();

  for (const batch of pendingBatches) {
    const found = remarks.some(
      (rmk) =>
        rmk.includes(batch.trackingKey) || rmk.includes(batch.poNumber)
    );
    if (found) {
      syncedIds.push(batch.id);
    }
  }

  if (syncedIds.length > 0) {
    await prisma.ecountUploadBatch.updateMany({
      where: { id: { in: syncedIds } },
      data: {
        status: "SYNCED",
        syncedAt: syncTime,
        syncedReportFileName: params.reportFileName,
      },
    });
  }

  const refNow = params.now ?? new Date();
  const remainingPending = await prisma.ecountUploadBatch.findMany({
    where: { status: "UPLOAD_PENDING" },
    orderBy: { exportedAt: "asc" },
  });

  const overdueAlerts = remainingPending
    .filter((b) => refNow.getTime() - b.exportedAt.getTime() > THREE_DAYS_MS)
    .map((b) => ({
      batchId: b.id,
      docType: b.docType,
      poNumber: b.poNumber,
      trackingKey: b.trackingKey,
      exportedAt: b.exportedAt,
      daysPending: Math.floor(
        (refNow.getTime() - b.exportedAt.getTime()) / (24 * 60 * 60 * 1000)
      ),
      message: `ECOUNT 반영 3일 초과 미확인 알림: ${b.trackingKey} (${b.fileName})`,
    }));

  return {
    syncedCount: syncedIds.length,
    remainingPendingCount: remainingPending.length,
    overdueAlerts,
  };
}

export async function listEcountUploadBatches(now = new Date()) {
  const batches = await prisma.ecountUploadBatch.findMany({
    orderBy: { exportedAt: "desc" },
  });

  const overdueAlerts = batches
    .filter(
      (b) =>
        b.status === "UPLOAD_PENDING" &&
        now.getTime() - b.exportedAt.getTime() > THREE_DAYS_MS
    )
    .map((b) => ({
      batchId: b.id,
      poNumber: b.poNumber,
      trackingKey: b.trackingKey,
      daysPending: Math.floor(
        (now.getTime() - b.exportedAt.getTime()) / (24 * 60 * 60 * 1000)
      ),
      message: `ECOUNT 반영 3일 초과 미확인 알림: ${b.trackingKey}`,
    }));

  return { batches, overdueAlerts };
}
