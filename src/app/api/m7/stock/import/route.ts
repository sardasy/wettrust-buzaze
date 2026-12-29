import { isValidIsoDate } from "@/lib/date-validation";
import { prisma } from "@/lib/prisma";
import { parseEcountStockGrid, StockImportError, type GridCell } from "@/modules/m7/consumption/stock-import";
import { applyStockCodeAliases, buildStockCodeAliasMap } from "@/modules/m7/consumption/stock-bom-match";
import { warehousesWithoutMaterials } from "@/modules/m7/consumption/stock-material-check";
import { readWorkbook } from "@/modules/m7/excel-io";
import { readLatestStock } from "@/modules/m7/planning-app/infra/prisma";
import { getM7, requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import { stockAsOf } from "@/modules/m7/planning-app/stock-cutoff";
import { kstDate } from "@/modules/m7/shared/time";

const MAX_FILE_BYTES = 10 * 1024 * 1024;

// GET /api/m7/stock/import -> 최근 현재고 스냅숏 요약
export async function GET(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const latest = await prisma.stockSnapshotImport.findFirst({
      where: { fileSha256: { not: "M7-INITIAL-EMPTY-STOCK-SNAPSHOT" } },
      orderBy: [{ asOf: "desc" }, { id: "desc" }],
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

    if (parsed.skipped.length > 0) {
      return Response.json({
        code: "INVALID_STOCK_ROWS",
        message: `재고를 반영하지 않았습니다. 오류 ${parsed.skipped.length}행을 수정하세요. ${parsed.skipped[0].reason}`,
        skipped: parsed.skipped.slice(0, 50),
      }, { status: 400 });
    }

    const asOfRaw = String(form.get("asOf") ?? "").trim();
    const fileNameDateMatch = file.name.match(/(20\d{2})[-_.]?(0[1-9]|1[0-2])[-_.]?(0[1-9]|[12]\d|3[01])/);
    const fileNameDate = fileNameDateMatch
      ? `${fileNameDateMatch[1]}-${fileNameDateMatch[2]}-${fileNameDateMatch[3]}`
      : undefined;

    const selectedDate = asOfRaw || parsed.detectedAsOfDate || fileNameDate;
    let takenAt: Date | undefined;
    if (selectedDate) {
      takenAt = new Date(selectedDate.length === 10 ? `${selectedDate}T23:59:59+09:00` : selectedDate);
      const hasTimeZone = selectedDate.length === 10 ||
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(selectedDate);
      if (!hasTimeZone || !isValidIsoDate(selectedDate.slice(0, 10)) || Number.isNaN(takenAt.getTime())) {
        return Response.json({ code: "INVALID_STOCK_DATE", message: "유효한 ECOUNT 재고 기준일을 입력하세요." }, { status: 400 });
      }
    }

    // Apply saved stockCode aliases so previously mapped ECOUNT codes automatically link to BOM materials
    const bomMatItems = await prisma.item.findMany({
      where: { isActive: true, ecountCode: { not: null }, rawNameAliases: { isEmpty: false } },
      select: { ecountCode: true, name: true, spec: true, rawNameAliases: true },
    });
    const aliasMap = buildStockCodeAliasMap(
      bomMatItems.map((i) => ({
        ecountCode: i.ecountCode!,
        name: i.name,
        spec: i.spec,
        rawNameAliases: i.rawNameAliases,
      }))
    );
    const aliased = applyStockCodeAliases(parsed.rows, aliasMap);

    const fileWarehouses = [...new Set(aliased.rows.map((row) => row.warehouseCode))];
    const warehouseName = (wh: string) => manufacturers.find((m) => m.ecountWarehouseCode === wh)?.name ?? wh;

    // 완제품만 든 파일은 그 창고의 부자재 재고를 0으로 만들므로 확인을 받습니다(ADR-006).
    if (form.get("confirmNoMaterials") !== "true") {
      const [bomLines, items, current] = await Promise.all([
        prisma.bomLine.findMany({ where: { version: { status: "EFFECTIVE" } }, select: { materialItemId: true }, distinct: ["materialItemId"] }),
        prisma.item.findMany({ where: { ecountCode: { in: [...new Set(aliased.rows.map((r) => r.itemCode))] } }, select: { ecountCode: true, kind: true } }),
        readLatestStock(prisma),
      ]);
      const missing = warehousesWithoutMaterials(
        aliased.rows, new Set(bomLines.map((l) => l.materialItemId)), new Map(items.map((i) => [i.ecountCode!, i.kind])),
      ).filter((w) => {
        // 이력으로만 남을 옛 자료는 현재고를 바꾸지 않습니다.
        const currentAsOf = current?.rows.some((r) => r.warehouseCode === w.warehouseCode) ? stockAsOf(current, w.warehouseCode) : undefined;
        return !(takenAt && currentAsOf && kstDate(takenAt) < currentAsOf);
      }).map((w) => ({ ...w, warehouse: warehouseName(w.warehouseCode) }));
      if (missing.length > 0) {
        return Response.json({
          code: "NO_MATERIAL_STOCK",
          message: `아직 반영하지 않았습니다. 이 파일의 ${missing.map((w) => `${w.warehouse}(완제품·상품 ${w.finishedRows}행, 기타 ${w.otherRows}행)`).join(", ")} 재고에는 BOM 자재가 없습니다. 그대로 반영하면 이 창고의 부자재 재고가 0으로 계산됩니다.`,
          warehouses: missing,
        }, { status: 409 });
      }
    }

    const result = await getM7().planning.importStockSnapshot(bytes, aliased.rows, {
      importedBy: user,
      replaceWarehouses: fileWarehouses,
      takenAt,
    });

    // 더 새로운 재고가 있어 현재고에 쓰지 않은 창고는 반영 행수·창고에서 뺍니다.
    const older = new Set(result.olderWarehouses ?? []);
    const appliedRows = aliased.rows.filter((row) => !older.has(row.warehouseCode));

    const appliedWarehouses = fileWarehouses.filter((wh) => !older.has(wh));
    const pendingDeductionCount = await prisma.consumptionPosting.count({
      where: { status: "PENDING_EXPORT", warehouseCode: { in: appliedWarehouses } },
    });

    return Response.json({
      duplicate: result.duplicate,
      snapshotId: result.snapshot.id,
      asOf: result.snapshot.takenAt.toISOString(),
      fileName: file.name,
      importedRows: appliedRows.length,
      rowCount: aliased.rows.length,
      aliasRemappedCount: aliased.remappedCount,
      carriedRows: result.carriedRows,
      olderWarehouses: [...older].map((wh) => warehouseName(wh)),
      warehouses: appliedWarehouses,
      pendingDeductionCount,
      mappedWarehouseColumns: parsed.mappedWarehouseColumns ?? [],
      unmappedWarehouseColumns: parsed.unmappedWarehouseColumns ?? [],
      omittedCount: parsed.omittedRows?.length ?? 0,
      omittedRows: (parsed.omittedRows ?? []).slice(0, 30),
      skipped: parsed.skipped.slice(0, 50),
      skippedCount: parsed.skipped.length,
    });
  } catch (e) {
    return toM7Response(e);
  }
}
