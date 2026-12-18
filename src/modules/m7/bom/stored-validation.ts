import type { ItemCatalog } from "../item-master";
import type { BomVersionRecord } from "./ports";
import { BOM_HEADER, MATERIAL_HEADER_REQUIRED, SHEET_BOM, SHEET_MATERIALS, STAGE_BY_LABEL } from "./template";
import { type Issue, validateUpload } from "./validate";

/** 기존 버전도 현재 품목 마스터와 업로드 규칙으로 검사합니다. */
export function validateStoredVersion(version: BomVersionRecord, catalog: ItemCatalog, today: string): Issue[] {
  if (!version.lines.length) return [{ ruleCode: "EMPTY_BOM", severity: "ERROR", message: "BOM 자재가 없습니다" }];
  const stages = new Map(Object.entries(STAGE_BY_LABEL).map(([label, stage]) => [stage, label]));
  const rows = [...version.lines].sort((a, b) => a.lineNo.localeCompare(b.lineNo)).map((line, index) => ({
    rowNumber: index + 2,
    cells: [
      version.finishedItemCode, catalog.get(version.finishedItemCode)?.name ?? version.finishedItemCode,
      version.baseQty, line.lineNo, stages.get(line.stage) ?? null, line.materialItemCode,
      catalog.get(line.materialItemCode)?.name ?? null, null, null, line.qtyPerBase.toString(),
      line.unit, line.lossRatePct.toString(), version.effectiveFrom, version.sourceDoc, line.note, line.sourceRef,
    ],
  }));
  const result = validateUpload({
    [SHEET_BOM]: { name: SHEET_BOM, header: [...BOM_HEADER], rows },
    [SHEET_MATERIALS]: { name: SHEET_MATERIALS, header: [...MATERIAL_HEADER_REQUIRED], rows: [] },
  }, catalog, today);
  return [
    ...result.fileIssues, ...result.fgs.flatMap((fg) => fg.issues),
    ...(version.effectiveFrom && version.effectiveFrom > today
      ? [{ ruleCode: "APPLY_EARLY", severity: "WARNING" as const, message: `예정일 ${version.effectiveFrom} 전에 즉시 적용됩니다` }]
      : []),
  ];
}
