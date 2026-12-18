import { prisma } from "@/lib/prisma";
import { parseEcountStockGrid, StockImportError, type GridCell } from "@/modules/m7/consumption/stock-import";
import { readWorkbook } from "@/modules/m7/excel-io";
import { getM7, requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import { dec } from "@/modules/m7/shared/decimal";

const MAX_FILE_BYTES = 10 * 1024 * 1024;

// GET /api/m7/stock/import -> 최근 현재고 스냅숏 요약
export async function GET() {
  try {
    const latest = await prisma.stockSnapshotImport.findFirst({
      orderBy: { asOf: "desc" },
      include: { _count: { select: { rows: true } } },
    });
    return Response.json({
      latest: latest
        ? { id: latest.id, asOf: latest.asOf.toISOString(), rowCount: latest._count.rows, importedBy: latest.importedBy }
        : null,
    });
  } catch (e) {
    return toM7Response(e);
  }
}

// POST /api/m7/stock/import -> ECOUNT 재고현황(창고별) 엑셀 업로드 → 새 현재고 스냅숏
// 파일에 없는 창고(제조소)의 재고는 직전 스냅숏 값을 그대로 이어 받습니다.
export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;
  try {
    const form = await req.formData();
    const file = form.get("file");
    const defaultWarehouseCode = String(form.get("warehouseCode") ?? "").trim() || null;
    if (!(file instanceof File)) {
      return Response.json({ code: "INVALID_INPUT", message: "ECOUNT 재고현황 엑셀(file)을 업로드하세요." }, { status: 400 });
    }
    if (!/\.xlsx$/i.test(file.name)) {
      return Response.json({ code: "INVALID_FILE_TYPE", message: "엑셀(.xlsx) 파일만 업로드할 수 있습니다." }, { status: 400 });
    }
    if (file.size > MAX_FILE_BYTES) {
      return Response.json({ code: "FILE_TOO_LARGE", message: "10MB 이하 파일만 업로드할 수 있습니다." }, { status: 400 });
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const sheets = await readWorkbook(bytes);
    const sheet = Object.values(sheets)[0];
    if (!sheet) {
      return Response.json({ code: "EMPTY", message: "엑셀에 시트가 없습니다." }, { status: 400 });
    }
    const grid: GridCell[][] = [sheet.header, ...sheet.rows.map((r) => r.cells)];

    const manufacturers = await prisma.manufacturer.findMany({
      where: { active: true },
      select: { ecountWarehouseCode: true, name: true, code: true },
    });

    let parsed;
    try {
      parsed = parseEcountStockGrid(grid, { warehouses: manufacturers, defaultWarehouseCode });
    } catch (err) {
      if (err instanceof StockImportError) {
        return Response.json({ code: err.code, message: err.message }, { status: 400 });
      }
      throw err;
    }

    // 파일에 없는 창고는 직전 스냅숏 값을 유지
    const fileWarehouses = new Set(parsed.rows.map((r) => r.warehouseCode));
    const prev = await prisma.stockSnapshotImport.findFirst({ orderBy: { asOf: "desc" }, include: { rows: true } });
    const carried = (prev?.rows ?? [])
      .filter((r) => !fileWarehouses.has(r.warehouseCode))
      .map((r) => ({ warehouseCode: r.warehouseCode, itemCode: r.itemCode, qty: dec(String(r.qty)) }));

    const result = await getM7().planning.importStockSnapshot(bytes, [...parsed.rows, ...carried]);
    if (!result.duplicate) {
      await prisma.stockSnapshotImport.update({ where: { id: result.snapshot.id }, data: { importedBy: user } });
    }

    return Response.json({
      duplicate: result.duplicate,
      snapshotId: result.snapshot.id,
      fileName: file.name,
      importedRows: parsed.rows.length,
      carriedRows: result.duplicate ? 0 : carried.length,
      warehouses: [...fileWarehouses],
      skipped: parsed.skipped.slice(0, 50),
      skippedCount: parsed.skipped.length,
    });
  } catch (e) {
    return toM7Response(e);
  }
}
