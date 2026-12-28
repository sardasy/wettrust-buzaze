import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  computeSalesPackMetrics,
  exportSalesShipmentExcel,
} from "@/modules/m7/planning-app/infra/ecount-logistics-export";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import { evaluateShipmentBatchReleaseGate } from "@/modules/m7/release/infra/service";
import { formatRemarkWithTraceKey } from "@/modules/m7/release/rules";

async function handleExport(
  req: Request,
  id: string,
  unitPriceOverrides?: Record<string, number | null>
) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const normalizeName = (s: string) =>
      s
        .replace(/㈜|\(주\)|주식회사/g, "")
        .replace(/\s+/g, "")
        .toLowerCase();

    const txResult = await prisma.$transaction(async (tx) => {
      // WP-08A: Row-locked release gate evaluation (AC-01, AC-02, AC-05)
      const gate = await evaluateShipmentBatchReleaseGate(tx, id);
      if (!gate) {
        return { kind: "NOT_FOUND" as const };
      }

      const unmapped = gate.batch.lines.filter((l) => !l.matched || !l.ecountItemCode);
      if (unmapped.length > 0 && gate.blockedLines.every((b) => b.reasonCode === "UNMAPPED_ITEM")) {
        return {
          kind: "UNMAPPED_ITEMS" as const,
          unmapped: unmapped.map((u) => ({
            lineNo: u.lineNo,
            rawItemCode: u.rawItemCode,
            rawItemName: u.rawItemName,
          })),
        };
      }

      if (gate.blockedLines.length > 0) {
        return {
          kind: "RELEASE_GATE_BLOCKED" as const,
          blockedLines: gate.blockedLines,
          passedCount: gate.passedLines.length,
        };
      }

      const batch = gate.batch;
      const passedByLineId = new Map(
        gate.passedLines.map((p) => [p.shipmentLineId, p])
      );

      const itemCodes = Array.from(
        new Set(batch.lines.map((l) => l.ecountItemCode!).filter(Boolean))
      );
      const [vendors, items, effectiveBoms] = await Promise.all([
        tx.vendor.findMany({
          select: {
            ecountVendorCode: true,
            name: true,
            legalName: true,
            aliases: true,
            taxType: true,
          },
        }),
        tx.item.findMany({
          where: {
            OR: [
              { ecountCode: { in: itemCodes } },
              { ecountItemCode: { in: itemCodes } },
            ],
          },
          select: {
            ecountCode: true,
            ecountItemCode: true,
            spec: true,
            defaultUnitPrice: true,
          },
        }),
        tx.bomVersion.findMany({
          where: { finishedItemId: { in: itemCodes }, status: "EFFECTIVE" },
          select: { finishedItemId: true, baseQty: true },
        }),
      ]);

      const vendorByNorm = new Map<string, (typeof vendors)[number]>();
      for (const v of vendors) {
        for (const candidate of [v.name, v.legalName ?? "", ...(v.aliases ?? [])]) {
          const key = normalizeName(candidate);
          if (key) vendorByNorm.set(key, v);
        }
      }
      const missingCustomers = [
        ...new Set(
          batch.lines
            .filter(
              (line) =>
                !vendorByNorm
                  .get(normalizeName(line.customerName))
                  ?.ecountVendorCode?.trim()
            )
            .map((line) => line.customerName)
        ),
      ];
      if (missingCustomers.length > 0) {
        return {
          kind: "MISSING_ECOUNT_CUSTOMER_CODE" as const,
          customers: missingCustomers,
        };
      }

      const itemInfoByCode = new Map<
        string,
        { defaultUnitPrice: number | null; spec: string | null }
      >();
      for (const i of items) {
        const info = {
          defaultUnitPrice:
            i.defaultUnitPrice != null ? Number(i.defaultUnitPrice) : null,
          spec: i.spec ?? null,
        };
        if (i.ecountCode) itemInfoByCode.set(i.ecountCode, info);
        if (i.ecountItemCode) itemInfoByCode.set(i.ecountItemCode, info);
      }
      const bomBaseQtyByCode = new Map(
        effectiveBoms.map((b) => [b.finishedItemId, Number(b.baseQty)])
      );

      const exportMetaByLineId = new Map<
        string,
        {
          customerCode: string;
          unitPrice: number | null;
          supplyAmount: number | null;
          vatAmount: number | null;
          totalAmount: number | null;
        }
      >();

      const bytes = await exportSalesShipmentExcel(
        batch.lines.map((l, idx) => {
          const code = l.ecountItemCode!;
          const passInfo = passedByLineId.get(l.id)!;
          const matchedVendor = vendorByNorm.get(normalizeName(l.customerName));
          const customerCode = matchedVendor!.ecountVendorCode!.trim();
          const tradeType =
            matchedVendor && matchedVendor.taxType !== "TAXABLE" ? "12" : "11";
          const qty = Number(l.qty);

          const itemInfo = itemInfoByCode.get(code);
          const hasOverride =
            unitPriceOverrides !== undefined &&
            Object.prototype.hasOwnProperty.call(unitPriceOverrides, code);
          const rawUnitPrice = hasOverride
            ? unitPriceOverrides![code]
            : itemInfo?.defaultUnitPrice ?? null;
          const unitPrice =
            rawUnitPrice !== null &&
            rawUnitPrice !== undefined &&
            Number.isFinite(rawUnitPrice) &&
            rawUnitPrice > 0
              ? Math.round(rawUnitPrice)
              : null;
          const supplyAmount =
            unitPrice !== null ? Math.round(qty * unitPrice) : null;
          const vatAmount =
            supplyAmount !== null
              ? tradeType === "12"
                ? 0
                : Math.round(supplyAmount * 0.1)
              : null;
          const totalAmount =
            supplyAmount !== null && vatAmount !== null
              ? supplyAmount + vatAmount
              : null;

          exportMetaByLineId.set(l.id, {
            customerCode,
            unitPrice,
            supplyAmount,
            vatAmount,
            totalAmount,
          });

          const { ct, pcs } = computeSalesPackMetrics({
            itemCode: code,
            itemName: l.rawItemName,
            spec: itemInfo?.spec,
            qty,
            bomBaseQty: bomBaseQtyByCode.get(code) ?? null,
          });

          // M-5 / P2-7 / AC-12: 비고(23열, 100자)에서 추적 키 길이를 먼저 확보
          const combinedNote = formatRemarkWithTraceKey(l.note, passInfo.traceKey, 100);

          return {
            shipDate: l.shipDate.toISOString().slice(0, 10),
            seq: String(idx + 1),
            customerCode,
            customerName: l.customerName,
            warehouseCode: l.warehouseCode,
            tradeType,
            itemCode: code,
            itemName: l.rawItemName,
            spec: itemInfo?.spec ?? "",
            qty,
            unit: l.unit,
            unitPrice,
            supplyAmount,
            vatAmount,
            totalAmount,
            ct,
            pcs,
            lotNo: passInfo.lotNo,
            memo2: combinedNote,
          };
        })
      );

      const fileName = `ECOUNT_sales_shipment_${batch.manufacturerCode}_${batch.id.slice(0, 8)}.xlsx`;
      const fileSha256 = createHash("sha256").update(bytes).digest("hex");

      // R-1: 확정된 ECOUNT 거래처코드를 원출하 행에 저장
      for (const l of batch.lines) {
        const meta = exportMetaByLineId.get(l.id);
        if (meta && l.customerCode !== meta.customerCode) {
          await tx.shipmentLine.update({
            where: { id: l.id },
            data: { customerCode: meta.customerCode },
          });
        }
      }

      // Record append-only export log & used ReleaseDecision IDs + exact integer amounts inside the locked transaction
      const exportLog = await tx.shipmentExportLog.create({
        data: {
          batchId: batch.id,
          fileName,
          fileSha256,
          exportedBy: user,
          lines: {
            create: batch.lines.map((l) => {
              const passInfo = passedByLineId.get(l.id)!;
              const meta = exportMetaByLineId.get(l.id);
              return {
                shipmentLineId: l.id,
                lotId: passInfo.lotId,
                releaseDecisionId: passInfo.releaseDecisionId,
                traceKey: passInfo.traceKey,
                qty: String(l.qty),
                unitPrice: meta?.unitPrice != null ? BigInt(meta.unitPrice) : null,
                supplyAmount: meta?.supplyAmount != null ? BigInt(meta.supplyAmount) : null,
                vatAmount: meta?.vatAmount != null ? BigInt(meta.vatAmount) : null,
                totalAmount: meta?.totalAmount != null ? BigInt(meta.totalAmount) : null,
              };
            }),
          },
        },
      });

      return {
        kind: "OK" as const,
        bytes,
        fileName,
        exportLogId: exportLog.id,
      };
    });

    if (txResult.kind === "NOT_FOUND") {
      return NextResponse.json(
        { code: "NOT_FOUND", message: "출하보고 배치를 찾을 수 없습니다." },
        { status: 404 }
      );
    }
    if (txResult.kind === "UNMAPPED_ITEMS") {
      return NextResponse.json(
        {
          code: "UNMAPPED_ITEMS",
          message: `ECOUNT 품목코드가 매핑되지 않은 행이 ${txResult.unmapped.length}건 있어 판매출고 엑셀을 생성할 수 없습니다: ${txResult.unmapped.map((u) => u.rawItemName).join(", ")}`,
          unmapped: txResult.unmapped,
        },
        { status: 400 }
      );
    }
    if (txResult.kind === "RELEASE_GATE_BLOCKED") {
      return NextResponse.json(
        {
          code: "RELEASE_GATE_BLOCKED",
          message: `시장출하 판정 게이트 차단: ${txResult.blockedLines.length}건이 PASS 상태가 아니거나 미해소 사건이 있어 엑셀을 생성할 수 없습니다.`,
          blockedCount: txResult.blockedLines.length,
          passedCount: txResult.passedCount,
          canSplit: txResult.passedCount > 0,
          blockedLines: txResult.blockedLines,
        },
        { status: 400 }
      );
    }
    if (txResult.kind === "MISSING_ECOUNT_CUSTOMER_CODE") {
      return NextResponse.json(
        {
          code: "MISSING_ECOUNT_CUSTOMER_CODE",
          message: `ECOUNT 거래처코드를 등록한 후 다시 내보내세요: ${txResult.customers.join(", ")}`,
          customers: txResult.customers,
        },
        { status: 400 }
      );
    }

    return new NextResponse(Buffer.from(txResult.bytes), {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${txResult.fileName}"`,
        "X-Shipment-Export-Log-Id": txResult.exportLogId,
      },
    });
  } catch (e) {
    return toM7Response(e);
  }
}

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;
  const { id } = await context.params;
  return handleExport(req, id);
}

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  let unitPrices: Record<string, number | null> | undefined;
  try {
    const body = (await req.json()) as {
      unitPrices?: Record<string, number | null>;
    };
    if (body && typeof body.unitPrices === "object" && body.unitPrices !== null) {
      unitPrices = body.unitPrices;
    }
  } catch {
    // Allow empty body POST
  }
  return handleExport(req, id, unitPrices);
}
