import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { endOfKstMonth, isValidYearMonth } from "@/lib/date-validation";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

function normHeader(v: unknown): string {
  return String(v ?? "").replace(/\s+/g, "").trim().toLowerCase();
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "object" && "result" in (v as Record<string, unknown>)) {
    return cellText((v as { result: unknown }).result);
  }
  return String(v).trim();
}

export async function GET(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const [batches, manufacturers, latestStock] = await Promise.all([
      prisma.monthlyStockReconBatch.findMany({
        orderBy: [{ uploadedAt: "desc" }, { id: "desc" }],
        take: 20,
        include: { lines: { orderBy: { itemCode: "asc" } } },
      }),
      prisma.manufacturer.findMany({
        where: { active: true, code: { not: "SEJONG" } },
        orderBy: { code: "asc" },
        select: { id: true, code: true, name: true, ecountWarehouseCode: true },
      }),
      prisma.stockSnapshotImport.findFirst({
        where: { fileSha256: { not: "M7-INITIAL-EMPTY-STOCK-SNAPSHOT" } },
        orderBy: [{ asOf: "desc" }, { id: "desc" }],
        include: { _count: { select: { rows: true } } },
      }),
    ]);

    return NextResponse.json({
      batches: batches.map((b) => ({
        id: b.id,
        yearMonth: b.yearMonth,
        manufacturerCode: b.manufacturerCode,
        warehouseCode: b.warehouseCode,
        fileName: b.fileName,
        uploadedBy: b.uploadedBy,
        uploadedAt: b.uploadedAt.toISOString(),
        matchCount: b.lines.filter((l) => l.status === "MATCH").length,
        diffCount: b.lines.filter((l) => l.status !== "MATCH").length,
        lines: b.lines.map((l) => ({
          ...l,
          ecountQty: String(l.ecountQty),
          mfrQty: String(l.mfrQty),
          diffQty: String(l.diffQty),
        })),
      })),
      manufacturers,
      latestEcountStock: latestStock
        ? {
            id: latestStock.id,
            asOf: latestStock.asOf.toISOString().slice(0, 10),
            rowCount: latestStock._count.rows,
            importedAt: latestStock.asOf.toISOString(),
          }
        : null,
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
    const yearMonth = String(form.get("yearMonth") || new Date().toISOString().slice(0, 7)).trim();

    if (!(file instanceof File)) {
      return NextResponse.json({ code: "INVALID_INPUT", message: "제조소 월말 재고표 엑셀(.xlsx)을 업로드하세요." }, { status: 400 });
    }
    if (!isValidYearMonth(yearMonth)) {
      return NextResponse.json({ code: "INVALID_YEAR_MONTH", message: `유효한 기준월(YYYY-MM)이 아닙니다: ${yearMonth}` }, { status: 400 });
    }
    if (!manufacturerCode || manufacturerCode === "SEJONG") {
      return NextResponse.json({ code: "INVALID_MANUFACTURER", message: "대조할 제조소(뉴앤뉴/다이아제약)를 선택하세요." }, { status: 400 });
    }
    const mfr = await prisma.manufacturer.findFirst({ where: { code: manufacturerCode, active: true } });
    if (!mfr) {
      return NextResponse.json({ code: "INVALID_MANUFACTURER", message: "제조소를 찾을 수 없습니다." }, { status: 400 });
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(bytes) as unknown as Parameters<typeof wb.xlsx.load>[0]);
    const ws = wb.worksheets[0];
    if (!ws) return NextResponse.json({ code: "EMPTY", message: "시트가 비어 있습니다." }, { status: 400 });

    const grid: unknown[][] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      grid.push(Array.isArray(row.values) ? row.values.slice(1) : []);
    });

    const headerIdx = grid.findIndex(
      (r) =>
        r.some((c) => /품목코드|품번/.test(normHeader(c))) &&
        r.some((c) => /재고|수량|현재고|기말/.test(normHeader(c)))
    );
    if (headerIdx < 0) {
      return NextResponse.json({ code: "NO_HEADER", message: "월말 재고표 헤더(품목코드, 재고수량)를 찾을 수 없습니다." }, { status: 400 });
    }

    const header = grid[headerIdx].map(normHeader);
    const codeCol = header.findIndex((h) => /품목코드|품번/.test(h));
    const nameCol = header.findIndex((h) => /품목명|품명/.test(h));
    const qtyCol = header.findIndex((h) => /기말재고|재고수량|현재고|재고|수량/.test(h));

    const mfrQtyByCode = new Map<string, { qty: number; name: string }>();
    for (let i = headerIdx + 1; i < grid.length; i++) {
      const r = grid[i];
      const code = cellText(r[codeCol]);
      if (!code || /합계|소계|총계/.test(code)) continue;
      const qty = Number(cellText(r[qtyCol]).replace(/,/g, ""));
      if (!Number.isFinite(qty)) continue;
      const name = (nameCol >= 0 ? cellText(r[nameCol]) : "") || code;
      const cur = mfrQtyByCode.get(code);
      mfrQtyByCode.set(code, { qty: (cur?.qty ?? 0) + qty, name: cur?.name || name });
    }

    const startAt = new Date(`${yearMonth}-01T00:00:00+09:00`);
    const cutoffAt = endOfKstMonth(yearMonth);
    const [latestStock, items] = await Promise.all([
      prisma.stockSnapshotImport.findFirst({
        where: { asOf: { gte: startAt, lte: cutoffAt } },
        orderBy: [{ asOf: "desc" }, { id: "desc" }],
        include: { rows: { where: { warehouseCode: mfr.ecountWarehouseCode } } },
      }),
      prisma.item.findMany({ where: { ecountCode: { not: null } }, select: { ecountCode: true, name: true } }),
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
    const canonicalContent = [...mfrQtyByCode.entries()]
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([code, v]) => `${code}=${Number(v.qty.toFixed(6))}`)
      .join("|");
    const fileSha256 = createHash("sha256")
      .update(`${yearMonth}:${mfr.code}:${latestStock.id}:${canonicalContent}`)
      .digest("hex");

    const existingByHash = await prisma.monthlyStockReconBatch.findUnique({
      where: { fileSha256 },
      include: { lines: { orderBy: { itemCode: "asc" } } },
    });

    // Also detect duplicates against legacy batches (stored with raw file byte hash)
    // using the same ECOUNT snapshot; corrected snapshots require a fresh comparison.
    let existing = existingByHash;
    if (!existing) {
      const sameScopeBatches = await prisma.monthlyStockReconBatch.findMany({
        where: { yearMonth, manufacturerCode: mfr.code, ecountSnapshotId: latestStock.id },
        orderBy: [{ uploadedAt: "desc" }, { id: "desc" }],
        include: { lines: { orderBy: { itemCode: "asc" } } },
      });
      existing =
        sameScopeBatches.find((b) => {
          const existingCanonical = b.lines
            .filter((l) => Number(l.mfrQty) !== 0 || mfrQtyByCode.has(l.itemCode))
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
          batch: {
            ...existing,
            uploadedAt: existing.uploadedAt.toISOString(),
            matchCount: existing.lines.filter((l) => l.status === "MATCH").length,
            diffCount: existing.lines.filter((l) => l.status !== "MATCH").length,
            lines: existing.lines.map((l) => ({
              ...l,
              ecountQty: String(l.ecountQty),
              mfrQty: String(l.mfrQty),
              diffQty: String(l.diffQty),
            })),
          },
        },
        { status: 200 }
      );
    }

    const ecountQtyByCode = new Map<string, number>();
    for (const row of latestStock.rows) {
      ecountQtyByCode.set(row.itemCode, (ecountQtyByCode.get(row.itemCode) ?? 0) + Number(row.qty));
    }
    const itemNameByCode = new Map(items.map((i) => [i.ecountCode!, i.name]));

    const allCodes = [...new Set([...mfrQtyByCode.keys(), ...ecountQtyByCode.keys()])].sort();
    const lines = allCodes.map((code) => {
      const ecountQty = ecountQtyByCode.get(code) ?? 0;
      const mfrEntry = mfrQtyByCode.get(code);
      const mfrQty = mfrEntry?.qty ?? 0;
      const diffQty = Number((mfrQty - ecountQty).toFixed(3));
      const known = itemNameByCode.has(code);
      const status = !known
        ? "UNMAPPED"
        : Math.abs(diffQty) < 0.0005
          ? "MATCH"
          : diffQty > 0
            ? "SURPLUS"
            : "SHORTAGE";
      return {
        itemCode: code,
        itemName: itemNameByCode.get(code) ?? mfrEntry?.name ?? code,
        ecountQty: String(ecountQty),
        mfrQty: String(mfrQty),
        diffQty: String(diffQty),
        status,
      };
    });

    const created = await prisma.monthlyStockReconBatch.create({
      data: {
        yearMonth,
        manufacturerCode: mfr.code,
        warehouseCode: mfr.ecountWarehouseCode,
        fileName: file.name,
        fileSha256,
        ecountSnapshotId: latestStock.id,
        uploadedBy: user,
        lines: { create: lines },
      },
      include: { lines: { orderBy: { itemCode: "asc" } } },
    });

    return NextResponse.json(
      {
        duplicate: false,
        batch: {
          ...created,
          uploadedAt: created.uploadedAt.toISOString(),
          matchCount: created.lines.filter((l) => l.status === "MATCH").length,
          diffCount: created.lines.filter((l) => l.status !== "MATCH").length,
          lines: created.lines.map((l) => ({
            ...l,
            ecountQty: String(l.ecountQty),
            mfrQty: String(l.mfrQty),
            diffQty: String(l.diffQty),
          })),
        },
      },
      { status: 201 }
    );
  } catch (e) {
    return toM7Response(e);
  }
}
