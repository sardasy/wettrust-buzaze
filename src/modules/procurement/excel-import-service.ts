import { prisma } from "@/lib/prisma";
import { listItems, listVendors, normalizeVendorName } from "@/modules/master";
import type { PaymentType, TaxType } from "@prisma/client";
import { createPurchaseOrder } from "./commands";
import {
  parsePurchaseOrderExcel,
  type ParsedPurchaseOrderExcelResult,
} from "./excel-import";

export async function previewPurchaseOrderExcelImport(params: {
  buffer: Buffer | Uint8Array;
  defaultDeliveryLocation?: string;
  sheetName?: string;
}): Promise<ParsedPurchaseOrderExcelResult> {
  const [vendors, items] = await Promise.all([listVendors(), listItems()]);

  return parsePurchaseOrderExcel({
    buffer: params.buffer,
    defaultDeliveryLocation: params.defaultDeliveryLocation,
    sheetName: params.sheetName,
    vendors: vendors.map((v) => ({
      id: v.id,
      code: v.code,
      name: v.name,
      legalName: v.legalName,
      aliases: v.aliases,
      taxType: v.taxType,
    })),
    items: items.map((i) => ({
      id: i.id,
      name: i.name,
      vendorId: i.vendorId,
      vendorName: i.vendor?.name ?? null,
      vendorItemCode: i.vendorItemCode,
      ecountItemCode: i.ecountItemCode ?? i.ecountCode,
      rawNameAliases: i.rawNameAliases,
      unit: i.unit,
      spec: i.spec,
      defaultUnitPrice: i.defaultUnitPrice,
      paymentType: i.paymentType,
    })),
  });
}

export interface CommitPurchaseOrderExcelRowInput {
  orderDate: string;
  requestedDeliveryDate?: string | null;
  vendorId?: string | null;
  vendorNameRaw: string;
  itemId?: string | null;
  itemName: string;
  spec?: string | null;
  unit?: string;
  orderQty: number;
  unitPrice: number;
  taxType?: TaxType;
  paymentType?: PaymentType;
  deliveryLocation: string;
  isConsigned: boolean;
  sourceSheetName?: string | null;
  sourceRowNumber?: number | null;
  sourceClosingTag?: string | null;
  note?: string | null;
}

export async function commitPurchaseOrderExcelImport(params: {
  rows: CommitPurchaseOrderExcelRowInput[];
  autoCreateMissingVendors?: boolean;
}) {
  if (params.rows.length === 0) {
    throw new Error("등록할 발주 행이 없습니다.");
  }

  const existingVendors = await listVendors();
  const vendorById = new Map(existingVendors.map((v) => [v.id, v]));
  const vendorByNorm = new Map(
    existingVendors.map((v) => [normalizeVendorName(v.name), v])
  );

  const autoCreatedVendors: string[] = [];

  // Resolve or auto-create missing vendors
  const resolvedRows: (CommitPurchaseOrderExcelRowInput & { resolvedVendorId: string })[] = [];

  for (const row of params.rows) {
    let resolvedVendorId =
      row.vendorId && vendorById.has(row.vendorId) ? row.vendorId : null;

    if (!resolvedVendorId) {
      const byName = vendorByNorm.get(normalizeVendorName(row.vendorNameRaw));
      if (byName) {
        resolvedVendorId = byName.id;
      }
    }

    if (!resolvedVendorId) {
      if (!params.autoCreateMissingVendors) {
        throw new Error(
          `미등록 업체 '${row.vendorNameRaw}'가 포함되어 있습니다. 업체를 선택하거나 '미등록 업체 자동 등록'을 켜주세요.`
        );
      }
      const uniqueSuffix = `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
      const placeholderDigits = `999${uniqueSuffix}`.slice(0, 10);
      const placeholderBiz = `${placeholderDigits.slice(0, 3)}-${placeholderDigits.slice(3, 5)}-${placeholderDigits.slice(5)}`;
      const created = await prisma.vendor.create({
        data: {
          name: row.vendorNameRaw.trim(),
          legalName: row.vendorNameRaw.trim(),
          businessRegNo: placeholderBiz,
          businessRegNoDigits: placeholderDigits,
          taxType: row.taxType ?? "TAXABLE",
        },
      });
      vendorById.set(created.id, created);
      vendorByNorm.set(normalizeVendorName(created.name), created);
      autoCreatedVendors.push(created.name);
      resolvedVendorId = created.id;
    }

    resolvedRows.push({
      ...row,
      resolvedVendorId,
    });
  }

  // Duplicate PO line guard: skip rows whose (orderDate, vendorId, itemName, orderQty, deliveryLocation) already exist
  const vendorIds = Array.from(new Set(resolvedRows.map((r) => r.resolvedVendorId)));
  const existingPos = await prisma.purchaseOrder.findMany({
    where: { vendorId: { in: vendorIds } },
    select: {
      orderDate: true,
      vendorId: true,
      lines: {
        select: { itemName: true, orderQty: true, deliveryLocation: true },
      },
    },
  });
  const existingLineKeys = new Set<string>();
  for (const po of existingPos) {
    const ymd = String(po.orderDate).slice(0, 10);
    for (const l of po.lines) {
      existingLineKeys.add(
        `${ymd}|${po.vendorId}|${l.itemName.trim().toLowerCase()}|${Number(l.orderQty).toFixed(3)}|${(l.deliveryLocation ?? "").trim().toLowerCase()}`
      );
    }
  }

  let skippedDuplicateCount = 0;
  const dedupedRows = resolvedRows.filter((row) => {
    const k = `${row.orderDate}|${row.resolvedVendorId}|${row.itemName.trim().toLowerCase()}|${Number(row.orderQty).toFixed(3)}|${row.deliveryLocation.trim().toLowerCase()}`;
    if (existingLineKeys.has(k)) {
      skippedDuplicateCount += 1;
      return false;
    }
    existingLineKeys.add(k);
    return true;
  });

  if (dedupedRows.length === 0) {
    throw new Error(
      `이미 등록된 발주와 동일한 내용입니다 (중복 ${skippedDuplicateCount}행 차단 — 새 발주 0건).`
    );
  }

  // Group by (orderDate, resolvedVendorId)
  const groups = new Map<
    string,
    {
      orderDate: string;
      vendorId: string;
      requestedDeliveryDate: string | null;
      rows: (CommitPurchaseOrderExcelRowInput & { resolvedVendorId: string })[];
    }
  >();

  for (const row of dedupedRows) {
    const key = `${row.orderDate}__${row.resolvedVendorId}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        orderDate: row.orderDate,
        vendorId: row.resolvedVendorId,
        requestedDeliveryDate: row.requestedDeliveryDate ?? null,
        rows: [],
      };
      groups.set(key, g);
    }
    g.rows.push(row);
    if (!g.requestedDeliveryDate && row.requestedDeliveryDate) {
      g.requestedDeliveryDate = row.requestedDeliveryDate;
    }
  }

  // Find existing PO-XL-* sequence per date to guarantee unique poNumber
  const createdOrders = [];
  const seqByDate = new Map<string, number>();

  for (const group of groups.values()) {
    const ymdCompact = group.orderDate.replace(/-/g, "");
    const prefix = `PO-XL-${ymdCompact}-`;

    if (!seqByDate.has(ymdCompact)) {
      const existingCount = await prisma.purchaseOrder.count({
        where: { poNumber: { startsWith: prefix } },
      });
      seqByDate.set(ymdCompact, existingCount);
    }
    const nextSeq = (seqByDate.get(ymdCompact) ?? 0) + 1;
    seqByDate.set(ymdCompact, nextSeq);

    const poNumber = `${prefix}${String(nextSeq).padStart(3, "0")}`;

    const created = await createPurchaseOrder({
      poNumber,
      vendorId: group.vendorId,
      orderDate: group.orderDate,
      requestedDeliveryDate: group.requestedDeliveryDate,
      deliveryLocation: group.rows[0].deliveryLocation,
      note: "엑셀 자동 치환 업로드",
      lines: group.rows.map((r, idx) => ({
        lineCode: `${poNumber}-L${String(idx + 1).padStart(2, "0")}`,
        itemId: r.itemId ?? null,
        itemName: r.itemName.trim(),
        spec: r.spec ?? null,
        unit: r.unit?.trim() || "ea",
        orderQty: r.orderQty,
        unitPrice: r.unitPrice,
        taxType: r.taxType ?? "TAXABLE",
        paymentType: r.paymentType ?? (r.unitPrice === 0 ? "FREE" : "PAID"),
        deliveryLocation: r.deliveryLocation.trim(),
        isConsigned: r.isConsigned,
        sourceSheetName: r.sourceSheetName ?? null,
        sourceRowNumber: r.sourceRowNumber ?? null,
        sourceClosingTag: r.sourceClosingTag ?? null,
        note: r.note ?? null,
      })),
    });

    createdOrders.push(created);
  }

  return {
    createdOrderCount: createdOrders.length,
    createdLineCount: resolvedRows.length,
    autoCreatedVendors,
    orders: createdOrders,
  };
}
