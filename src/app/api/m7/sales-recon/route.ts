import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import { NextResponse } from "next/server";
import { isValidIsoDate } from "@/lib/date-validation";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import {
  displayAmountDiff,
  parseEcountSalesGridWithMeta,
  reconcileShipmentVsEcountSales,
  type ExportedAmountSnapshot,
  type ShipmentLineReconTarget,
} from "@/modules/m7/ecount-recon";

function serializeLine(l: {
  id: string;
  shipmentLineId: string | null;
  traceKey: string | null;
  customerCode: string | null;
  customerName: string;
  itemCode: string;
  lotNo: string | null;
  shipDate: string | null;
  shippedQty: { toString(): string } | number;
  erpQty: { toString(): string } | number;
  qtyDiff: { toString(): string } | number;
  expectedSupply: bigint | null;
  erpSupply: bigint | null;
  expectedVat: bigint | null;
  erpVat: bigint | null;
  expectedTotal: bigint | null;
  erpTotal: bigint | null;
  amountDiff: bigint;
  status: string;
  note: string | null;
}) {
  return {
    id: l.id,
    shipmentLineId: l.shipmentLineId,
    traceKey: l.traceKey,
    customerCode: l.customerCode,
    customerName: l.customerName,
    itemCode: l.itemCode,
    lotNo: l.lotNo,
    shipDate: l.shipDate,
    shippedQty: Number(l.shippedQty),
    erpQty: Number(l.erpQty),
    qtyDiff: Number(l.qtyDiff),
    expectedSupply: l.expectedSupply !== null ? Number(l.expectedSupply) : null,
    erpSupply: l.erpSupply !== null ? Number(l.erpSupply) : null,
    expectedVat: l.expectedVat !== null ? Number(l.expectedVat) : null,
    erpVat: l.erpVat !== null ? Number(l.erpVat) : null,
    expectedTotal: l.expectedTotal !== null ? Number(l.expectedTotal) : null,
    erpTotal: l.erpTotal !== null ? Number(l.erpTotal) : null,
    amountDiff: ((d) => (d === null ? null : Number(d)))(displayAmountDiff(l)),
    status: l.status,
    note: l.note,
  };
}

export async function GET(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const batches = await prisma.ecountSalesReconBatch.findMany({
      orderBy: [{ uploadedAt: "desc" }, { id: "desc" }],
      take: 20,
      include: { lines: { orderBy: [{ status: "asc" }, { id: "asc" }] } },
    });

    return NextResponse.json({
      batches: batches.map((b) => ({
        ...b,
        uploadedAt: b.uploadedAt.toISOString(),
        lines: b.lines.map(serializeLine),
      })),
    });
  } catch (e) {
    return toM7Response(e);
  }
}

export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const form = await req.formData();
    const file = form.get("file");
    const rawFrom = String(form.get("from") ?? "").trim();
    const rawTo = String(form.get("to") ?? "").trim();

    if (!(file instanceof File) || file.size === 0) {
      return NextResponse.json(
        { code: "INVALID_INPUT", message: "ECOUNT 판매현황 엑셀(.xlsx)을 업로드하세요." },
        { status: 400 }
      );
    }
    if (rawFrom && !isValidIsoDate(rawFrom)) {
      return NextResponse.json(
        { code: "INVALID_DATE", message: `시작일이 유효하지 않습니다: ${rawFrom}` },
        { status: 400 }
      );
    }
    if (rawTo && !isValidIsoDate(rawTo)) {
      return NextResponse.json(
        { code: "INVALID_DATE", message: `종료일이 유효하지 않습니다: ${rawTo}` },
        { status: 400 }
      );
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(
      Buffer.from(bytes) as unknown as Parameters<typeof wb.xlsx.load>[0]
    );
    const ws = wb.worksheets[0];
    if (!ws) {
      return NextResponse.json(
        { code: "EMPTY", message: "시트가 비어 있습니다." },
        { status: 400 }
      );
    }

    const grid: unknown[][] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      grid.push(Array.isArray(row.values) ? row.values.slice(1) : []);
    });

    let parsed;
    try {
      parsed = parseEcountSalesGridWithMeta(grid);
    } catch (e) {
      return NextResponse.json(
        {
          code: "INVALID_TEMPLATE",
          message: e instanceof Error ? e.message : "판매현황 엑셀 형식을 읽지 못했습니다.",
        },
        { status: 400 }
      );
    }

    const erpRows = parsed.rows;
    const validDates = erpRows
      .map((r) => r.shipDate)
      .filter((d) => isValidIsoDate(d))
      .sort();
    // P1-2: 기간 미지정 시 ERP 파일의 [최소일자, 최대일자]를 기본 대사 기간으로 설정
    const periodFrom = rawFrom || validDates[0] || null;
    const periodTo = rawTo || validDates[validDates.length - 1] || null;

    // Content-based idempotency key (including period scope)
    const canonical = [
      `PERIOD:${periodFrom ?? ""}..${periodTo ?? ""}`,
      ...erpRows
        .map(
          (r) =>
            `${r.slipKey}|${r.shipDate}|${r.customerCode ?? r.customerName}|${r.itemCode}|${r.lotNo ?? ""}|${r.qty}|${r.supplyAmount?.toString() ?? ""}|${r.vatAmount?.toString() ?? ""}|${r.traceKey ?? ""}`
        )
        .sort(),
    ].join("\n");
    const fileSha256 = createHash("sha256").update(canonical).digest("hex");

    const existing = await prisma.ecountSalesReconBatch.findUnique({
      where: { fileSha256 },
      include: { lines: { orderBy: [{ status: "asc" }, { id: "asc" }] } },
    });
    if (existing) {
      return NextResponse.json({
        duplicate: true,
        batch: {
          ...existing,
          uploadedAt: existing.uploadedAt.toISOString(),
          lines: existing.lines.map(serializeLine),
        },
      });
    }

    // Load original ShipmentLines with exportLines ordered ASC (earliest/original export per traceKey)
    const shipmentLines = await prisma.shipmentLine.findMany({
      where: { matched: true, ecountItemCode: { not: null } },
      include: {
        batch: { select: { id: true, manufacturerCode: true } },
        lot: { select: { normalizedLotNo: true } },
        exportLines: {
          orderBy: { createdAt: "asc" },
          select: {
            traceKey: true,
            supplyAmount: true,
            vatAmount: true,
            totalAmount: true,
          },
        },
      },
    });

    const targets: ShipmentLineReconTarget[] = shipmentLines.map((sl) => {
      // P2-6: 추적 키별 최초 발급 금액 스냅숏 보존 (재다운로드 시 기준 금액 변질 방지)
      const expectedByTraceKey: Record<string, ExportedAmountSnapshot> = {};
      for (const el of sl.exportLines) {
        if (!expectedByTraceKey[el.traceKey]) {
          expectedByTraceKey[el.traceKey] = {
            supplyAmount: el.supplyAmount,
            vatAmount: el.vatAmount,
            totalAmount: el.totalAmount,
          };
        }
      }
      const firstExp = sl.exportLines[0];
      return {
        shipmentLineId: sl.id,
        batchId: sl.batch.id,
        manufacturerCode: sl.batch.manufacturerCode,
        shipDate: sl.shipDate.toISOString().slice(0, 10),
        customerCode: sl.customerCode,
        customerName: sl.customerName,
        itemCode: sl.ecountItemCode!,
        itemName: sl.rawItemName,
        lotNo: sl.lot?.normalizedLotNo ?? sl.lotNo,
        shippedQty: Number(sl.qty),
        exportCount: sl.exportLines.length,
        traceKeys: [...new Set(sl.exportLines.map((el) => el.traceKey))],
        expectedByTraceKey,
        expectedSupply: firstExp?.supplyAmount ?? null,
        expectedVat: firstExp?.vatAmount ?? null,
        expectedTotal: firstExp?.totalAmount ?? null,
      };
    });

    const recon = reconcileShipmentVsEcountSales({
      shipmentLines: targets,
      erpRows,
      periodFrom,
      periodTo,
    });

    const created = await prisma.ecountSalesReconBatch.create({
      data: {
        fileName: file.name,
        fileSha256,
        periodFrom,
        periodTo,
        uploadedBy: user,
        duplicateErpRows: parsed.duplicateRowsSkipped,
        ...recon.summary,
        lines: {
          create: recon.lines.map((l) => ({
            shipmentLineId: l.shipmentLineId,
            traceKey: l.traceKey,
            customerCode: l.customerCode,
            customerName: l.customerName,
            itemCode: l.itemCode,
            lotNo: l.lotNo,
            shipDate: l.shipDate,
            shippedQty: String(l.shippedQty),
            erpQty: String(l.erpQty),
            qtyDiff: String(l.qtyDiff),
            expectedSupply: l.expectedSupply,
            erpSupply: l.erpSupply,
            expectedVat: l.expectedVat,
            erpVat: l.erpVat,
            expectedTotal: l.expectedTotal,
            erpTotal: l.erpTotal,
            amountDiff: l.amountDiff,
            status: l.status,
            note: l.note,
          })),
        },
      },
      include: { lines: { orderBy: [{ status: "asc" }, { id: "asc" }] } },
    });

    return NextResponse.json(
      {
        duplicate: false,
        duplicateRowsSkipped: parsed.duplicateRowsSkipped,
        batch: {
          ...created,
          uploadedAt: created.uploadedAt.toISOString(),
          lines: created.lines.map(serializeLine),
        },
      },
      { status: 201 }
    );
  } catch (e) {
    return toM7Response(e);
  }
}
