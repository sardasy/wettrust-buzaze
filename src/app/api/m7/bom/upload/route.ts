import { prisma } from "@/lib/prisma";
import { BOM_HEADER, SHEET_BOM, SHEET_MATERIALS } from "@/modules/m7/bom/template";
import {
  BOM_TRANSITION_MODE_LABEL,
  findBomTransitionImpacts,
  isBomTransitionMode,
  type BomOldMaterialImpact,
} from "@/modules/m7/bom/transition";
import { readWorkbook } from "@/modules/m7/excel-io";
import {
  getM7,
  requireM7User,
  toM7Response,
  withM7Transaction,
} from "@/modules/m7/planning-app/infra/runtime";

const VENDOR_COL_NAMES = new Set(["부자재업체", "공급처", "공급업체", "업체명", "매입처", "제조사"]);

function normVendorLabel(s: string): string {
  return s.replace(/주식회사|\(주\)|㈜|\s+/g, "").toLowerCase();
}

// POST /api/m7/bom/upload (multipart: file, optional transitionMode) -> 검증 통과 시 즉시 적용
// 구자재 잔량이 남아 있는 BOM 전환 시 transitionMode 선택 필수 (409 BOM_TRANSITION_REQUIRED)
export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;
  const form = await req.formData();
  const file = form.get("file");
  const rawMode = form.get("transitionMode");
  const transitionMode = typeof rawMode === "string" && isBomTransitionMode(rawMode.trim()) ? rawMode.trim() : null;

  if (!(file instanceof File)) {
    return Response.json(
      { code: "NO_FILE", message: "엑셀 파일을 첨부하세요" },
      { status: 400 }
    );
  }
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());

    // Pre-check: detect removed old materials with remaining stock compared to current EFFECTIVE BOMs
    // + extract optional sub-material vendor column (부자재업체/공급처/업체명/제조사) to sync Item.vendorId
    const impacts: BomOldMaterialImpact[] = [];
    const vendorNameByMatCode = new Map<string, string>();
    try {
      const sheets = await readWorkbook(bytes);
      for (const sheetName of [SHEET_MATERIALS, SHEET_BOM]) {
        const s = sheets[sheetName];
        if (!s) continue;
        const mIdx = s.header.findIndex((h) => h.trim() === "자재 품번");
        const vIdx = s.header.findIndex((h) => VENDOR_COL_NAMES.has(h.replace(/\s+/g, "")));
        if (mIdx >= 0 && vIdx >= 0) {
          for (const row of s.rows) {
            const mat = String(row.cells[mIdx] ?? "").trim();
            const ven = String(row.cells[vIdx] ?? "").trim();
            if (mat && ven) vendorNameByMatCode.set(mat, ven);
          }
        }
      }
      const bomSheet = sheets[SHEET_BOM];
      if (bomSheet) {
        const fgIdx = bomSheet.header.indexOf(BOM_HEADER[0]); // 완제품 품번
        const matIdx = bomSheet.header.indexOf(BOM_HEADER[5]); // 자재 품번
        if (fgIdx >= 0 && matIdx >= 0) {
          const newMatsByFg = new Map<string, Set<string>>();
          for (const row of bomSheet.rows) {
            const fg = String(row.cells[fgIdx] ?? "").trim();
            const mat = String(row.cells[matIdx] ?? "").trim();
            if (!fg || !mat) continue;
            const set = newMatsByFg.get(fg) ?? new Set<string>();
            set.add(mat);
            newMatsByFg.set(fg, set);
          }

          if (newMatsByFg.size > 0) {
            const [effectiveBoms, latestStock] = await Promise.all([
              prisma.bomVersion.findMany({
                where: { finishedItemId: { in: [...newMatsByFg.keys()] }, status: "EFFECTIVE" },
                include: { lines: { select: { materialItemId: true } } },
              }),
              prisma.stockSnapshotImport.findFirst({
                where: { fileSha256: { not: "M7-INITIAL-EMPTY-STOCK-SNAPSHOT" } },
                orderBy: [{ asOf: "desc" }, { id: "desc" }],
                include: { rows: true },
              }),
            ]);

            const stockRows = (latestStock?.rows ?? []).map((r) => ({
              warehouseCode: r.warehouseCode,
              itemCode: r.itemCode,
              qty: Number(r.qty),
              usable: r.usable,
            }));

            for (const eff of effectiveBoms) {
              const nextMats = newMatsByFg.get(eff.finishedItemId);
              if (!nextMats) continue;
              const oldMats = eff.lines.map((l) => l.materialItemId);
              impacts.push(...findBomTransitionImpacts(eff.finishedItemId, oldMats, nextMats, stockRows));
            }
          }
        }
      }
    } catch {
      // Let standard bom.upload handle malformed workbook errors
    }

    if (impacts.length > 0 && !transitionMode) {
      return Response.json(
        {
          code: "BOM_TRANSITION_REQUIRED",
          message: `BOM 전환 시 구자재 잔량이 ${impacts.length}건 남아 있습니다. 전환 방식을 선택한 뒤 적용하세요.`,
          impacts,
        },
        { status: 409 }
      );
    }

    const r = await withM7Transaction(async (tx) => {
      const uploaded = await getM7({ tx }).bom.upload({
        file: bytes,
        fileName: file.name,
        uploadedBy: user,
        immediately: true,
      });

      // If immediate switch or dispose, mark removed old materials as non-usable (구버전/보류) in latest stock snapshot
      if (impacts.length > 0 && (transitionMode === "IMMEDIATE_SWITCH" || transitionMode === "DISPOSE_OLD")) {
        const latestStock = await tx.stockSnapshotImport.findFirst({
          where: { fileSha256: { not: "M7-INITIAL-EMPTY-STOCK-SNAPSHOT" } },
          orderBy: [{ asOf: "desc" }, { id: "desc" }],
          select: { id: true },
        });
        if (latestStock) {
          const removedCodes = [...new Set(impacts.map((i) => i.materialItemCode))];
          await tx.stockSnapshotRow.updateMany({
            where: { importId: latestStock.id, itemCode: { in: removedCodes } },
            data: {
              usable: false,
              holdReason: `BOM 전환(${BOM_TRANSITION_MODE_LABEL[transitionMode]})`,
            },
          });
        }
      }

      // Sync optional BOM vendor column -> Item.vendorId (keeps BomLine clean per FF-07)
      let vendorSyncedCount = 0;
      if (vendorNameByMatCode.size > 0) {
        const activeVendors = await tx.vendor.findMany({
          where: { isActive: true },
          select: { id: true, name: true, legalName: true, aliases: true },
        });
        for (const [matCode, rawVendor] of vendorNameByMatCode.entries()) {
          const targetNorm = normVendorLabel(rawVendor);
          if (!targetNorm) continue;
          const matchedVendor = activeVendors.find(
            (v) =>
              normVendorLabel(v.name) === targetNorm ||
              (v.legalName && normVendorLabel(v.legalName) === targetNorm) ||
              v.aliases.some((a) => normVendorLabel(a) === targetNorm)
          );
          if (!matchedVendor) continue;
          const res = await tx.item.updateMany({
            where: { ecountCode: matCode, isActive: true },
            data: { vendorId: matchedVendor.id },
          });
          vendorSyncedCount += res.count;
        }
      }

      return {
        ...uploaded,
        transitionMode,
        transitionImpacts: impacts,
        vendorSyncedCount,
      };
    });

    return Response.json(r);
  } catch (e) {
    return toM7Response(e);
  }
}

export async function GET(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;
  const batchId = new URL(req.url).searchParams.get("batchId");
  if (!batchId) return Response.json({ code: "NO_BATCH", message: "업로드 배치를 지정하세요." }, { status: 400 });
  try {
    const bytes = await getM7().bom.issueReport(batchId);
    return new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": 'attachment; filename="bom-validation.xlsx"',
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    return toM7Response(error);
  }
}
