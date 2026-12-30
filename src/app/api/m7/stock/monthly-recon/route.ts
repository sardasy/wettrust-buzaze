import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { endOfKstMonth, isValidYearMonth } from "@/lib/date-validation";
import {
  MonthlyStockParseError,
  parseMonthlyStockWorkbook,
  reconcileMonthlyStock,
} from "@/modules/m7/consumption";
import { findStockTakenBetween, listStockMonths } from "@/modules/m7/planning-app/infra/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import { kstMonth } from "@/modules/m7/shared/time";

function serializeBatch(b: {
  id: string;
  yearMonth: string;
  manufacturerCode: string;
  warehouseCode: string;
  fileName: string;
  unitMode: string;
  sourceColumns: string | null;
  lotDetailsJson: Prisma.JsonValue | null;
  uploadedBy: string;
  uploadedAt: Date;
  lines: {
    id: string;
    itemCode: string;
    itemName: string;
    spec: string | null;
    pcsPerPack: number;
    erpEaQty: Prisma.Decimal | null;
    warehouseQty: Prisma.Decimal | null;
    packagingQty: Prisma.Decimal | null;
    ecountQty: Prisma.Decimal;
    mfrQty: Prisma.Decimal;
    diffQty: Prisma.Decimal;
    status: string;
    causeEstimate: string | null;
  }[];
}) {
  const lotCount = Array.isArray(b.lotDetailsJson) ? b.lotDetailsJson.length : 0;
  return {
    id: b.id,
    yearMonth: b.yearMonth,
    manufacturerCode: b.manufacturerCode,
    warehouseCode: b.warehouseCode,
    fileName: b.fileName,
    unitMode: b.unitMode,
    sourceColumns: b.sourceColumns,
    lotCount,
    uploadedBy: b.uploadedBy,
    uploadedAt: b.uploadedAt.toISOString(),
    matchCount: b.lines.filter((l) => l.status === "MATCH").length,
    diffCount: b.lines.filter((l) => l.status !== "MATCH").length,
    lines: b.lines.map((l) => ({
      id: l.id,
      itemCode: l.itemCode,
      itemName: l.itemName,
      spec: l.spec,
      pcsPerPack: l.pcsPerPack,
      erpEaQty: l.erpEaQty !== null ? String(l.erpEaQty) : null,
      warehouseQty: l.warehouseQty !== null ? String(l.warehouseQty) : null,
      packagingQty: l.packagingQty !== null ? String(l.packagingQty) : null,
      ecountQty: String(l.ecountQty),
      mfrQty: String(l.mfrQty),
      diffQty: String(l.diffQty),
      status: l.status,
      causeEstimate: l.causeEstimate,
    })),
  };
}

export async function GET(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const [batches, manufacturers] = await Promise.all([
      prisma.monthlyStockReconBatch.findMany({
        orderBy: [{ uploadedAt: "desc" }, { id: "desc" }],
        take: 20,
        include: { lines: { orderBy: { itemCode: "asc" } } },
      }),
      prisma.manufacturer.findMany({
        where: { active: true },
        orderBy: { code: "asc" },
        select: { id: true, code: true, name: true, ecountWarehouseCode: true },
      }),
    ]);
    const stockMonths = Object.fromEntries(
      await Promise.all(manufacturers.map(async (m) => [m.code, await listStockMonths(m.ecountWarehouseCode)] as const)),
    );

    return NextResponse.json({
      batches: batches.map(serializeBatch),
      manufacturers,
      stockMonths,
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
    const manufacturerCode = String(form.get("manufacturerCode") || "").trim();
    const yearMonth = String(form.get("yearMonth") || kstMonth(new Date())).trim();

    if (!(file instanceof File)) {
      return NextResponse.json(
        { code: "INVALID_INPUT", message: "제조소 월말 재고표 엑셀(.xlsx)을 업로드하세요." },
        { status: 400 }
      );
    }
    if (!isValidYearMonth(yearMonth)) {
      return NextResponse.json(
        { code: "INVALID_YEAR_MONTH", message: `유효한 기준월(YYYY-MM)이 아닙니다: ${yearMonth}` },
        { status: 400 }
      );
    }
    if (!manufacturerCode) {
      return NextResponse.json(
        {
          code: "INVALID_MANUFACTURER",
          message: "대조할 창고/제조소(세종·뉴앤뉴·다이아제약)를 선택하세요.",
        },
        { status: 400 }
      );
    }
    const mfr = await prisma.manufacturer.findFirst({
      where: { code: manufacturerCode, active: true },
    });
    if (!mfr) {
      return NextResponse.json(
        { code: "INVALID_MANUFACTURER", message: "제조소를 찾을 수 없습니다." },
        { status: 400 }
      );
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    let parsed;
    try {
      parsed = await parseMonthlyStockWorkbook(bytes, yearMonth);
    } catch (e) {
      if (e instanceof MonthlyStockParseError) {
        return NextResponse.json({ code: e.code, message: e.message }, { status: 400 });
      }
      throw e;
    }

    const startAt = new Date(`${yearMonth}-01T00:00:00+09:00`);
    const cutoffAt = endOfKstMonth(yearMonth);
    const [latestStock, items] = await Promise.all([
      findStockTakenBetween(mfr.ecountWarehouseCode, startAt, cutoffAt),
      prisma.item.findMany({
        where: { ecountCode: { not: null } },
        select: { ecountCode: true, name: true, spec: true },
      }),
    ]);

    if (!latestStock || latestStock.rows.length === 0) {
      return NextResponse.json(
        {
          code: "NO_SNAPSHOT_FOR_MONTH",
          message: `${yearMonth} ${mfr.ecountWarehouseCode} ECOUNT 재고 자료가 없습니다. ${yearMonth} 기준 ECOUNT 재고를 먼저 업로드하세요.`,
        },
        { status: 400 }
      );
    }

    // Content-based idempotency key (survives re-saved Excel copies whose ZIP bytes differ)
    const canonicalContent = [...parsed.items.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([code, v]) => `${code}=${Number(v.totalQty.toFixed(6))}`)
      .join("|");
    const fileSha256 = createHash("sha256")
      .update(`${yearMonth}:${mfr.code}:${latestStock.id}:${parsed.unitMode}:${canonicalContent}`)
      .digest("hex");

    const existingByHash = await prisma.monthlyStockReconBatch.findUnique({
      where: { fileSha256 },
      include: { lines: { orderBy: { itemCode: "asc" } } },
    });

    // Also detect duplicates against legacy batches (stored with raw file byte hash)
    let existing = existingByHash;
    if (!existing) {
      const sameScopeBatches = await prisma.monthlyStockReconBatch.findMany({
        where: {
          yearMonth,
          manufacturerCode: mfr.code,
          ecountSnapshotId: latestStock.id,
          unitMode: parsed.unitMode,
        },
        orderBy: [{ uploadedAt: "desc" }, { id: "desc" }],
        include: { lines: { orderBy: { itemCode: "asc" } } },
      });
      existing =
        sameScopeBatches.find((b) => {
          const existingCanonical = b.lines
            .filter((l) => Number(l.mfrQty) !== 0 || parsed.items.has(l.itemCode))
            .map((l) => `${l.itemCode}=${Number(Number(l.mfrQty).toFixed(6))}`)
            .sort()
            .join("|");
          return existingCanonical === canonicalContent;
        }) ?? null;
    }

    if (existing) {
      return NextResponse.json(
        {
          code: "DUPLICATE_RECON",
          duplicate: true,
          message: `이미 동일한 ${yearMonth} ${mfr.code} 월말 재고표가 등록되어 있습니다 (중복 업로드 차단).`,
          batch: serializeBatch(existing),
        },
        { status: 200 }
      );
    }

    const ecountEaByCode = new Map<string, number>();
    for (const row of latestStock.rows) {
      ecountEaByCode.set(row.itemCode, (ecountEaByCode.get(row.itemCode) ?? 0) + Number(row.qty));
    }
    const itemMetaByCode = new Map(
      items.map((i) => [i.ecountCode!, { name: i.name, spec: i.spec ?? null }])
    );

    const recon = reconcileMonthlyStock({
      parsed,
      ecountEaByCode,
      itemMetaByCode,
    });

    const created = await prisma.monthlyStockReconBatch.create({
      data: {
        yearMonth,
        manufacturerCode: mfr.code,
        warehouseCode: mfr.ecountWarehouseCode,
        fileName: file.name,
        fileSha256,
        ecountSnapshotId: latestStock.id,
        unitMode: parsed.unitMode,
        sourceColumns: parsed.sourceColumns.join(", ") || null,
        lotDetailsJson: parsed.lotRows as unknown as Prisma.InputJsonValue,
        uploadedBy: user,
        lines: {
          create: recon.lines.map((l) => ({
            itemCode: l.itemCode,
            itemName: l.itemName,
            spec: l.spec,
            pcsPerPack: l.pcsPerPack,
            erpEaQty: String(l.erpEaQty),
            warehouseQty: String(l.warehouseQty),
            packagingQty: String(l.packagingQty),
            ecountQty: String(l.ecountQty),
            mfrQty: String(l.mfrQty),
            diffQty: String(l.diffQty),
            status: l.status,
            causeEstimate: l.causeEstimate || null,
          })),
        },
      },
      include: { lines: { orderBy: { itemCode: "asc" } } },
    });

    // 월말 재고 차이 행을 재고 대조 · 차이 알림(ReconciliationIssue: MONTHLY_RETURN_DIFF)에도 자동 기록
    const diffLines = recon.lines.filter((l) => l.status !== "MATCH");
    if (diffLines.length > 0) {
      await prisma.reconciliationIssue.createMany({
        data: diffLines.map((l) => ({
          kind: "MONTHLY_RETURN_DIFF",
          materialItemId: l.itemCode,
          manufacturerId: mfr.id,
          warehouseCode: mfr.ecountWarehouseCode,
          expectedQty: String(l.ecountQty),
          actualQty: String(l.mfrQty),
          diffQty: String(l.diffQty),
          refType: "MONTHLY_STOCK_RECON",
          refId: created.id,
          status: "OPEN",
        })),
      });
    }

    return NextResponse.json(
      {
        duplicate: false,
        batch: serializeBatch(created),
      },
      { status: 201 }
    );
  } catch (e) {
    return toM7Response(e);
  }
}
