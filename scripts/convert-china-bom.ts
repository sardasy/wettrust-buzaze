import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { prisma } from "../src/lib/prisma";
import {
  BOM_HEADER,
  MATERIAL_HEADER_REQUIRED,
  SHEET_BOM,
  SHEET_CHECK,
  SHEET_MATERIALS,
} from "../src/modules/m7/bom/template";
import { summarize, validateUpload } from "../src/modules/m7/bom/validate";
import { readWorkbook } from "../src/modules/m7/excel-io";
import { loadM7CatalogFromPrisma } from "../src/modules/m7/planning-app/infra/prisma";

const INPUT_JSON =
  process.argv[2] ??
  "C:/Users/wettrust/.gemini/antigravity/brain/20e360b1-6173-4962-a770-7a9d674d748b/scratch/china_bom_eval.json";
const OUTPUT_XLSX =
  process.argv[3] ?? join(process.cwd(), "fixtures", "m7", "WT_중국_BOM_업로드양식_초안.xlsx");

function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  return String(v).trim();
}

function cellNum(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const s = cellText(v).replace(/,/g, "");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

// Verified 1:1 ECOUNT finished codes for China BOM review products
const FG_CODE_BY_TITLE: Record<string, { code: string; note?: string }> = {
  "인클리어 일반 기존포장 (3P)": {
    code: "GCNI000301C0",
    note: "주의: 카토너용 3P와 동일 품번(GCNI000301C0) — 기존포장/카토너 중 적용 사양 1건 선택 필요",
  },
  "인클리어 일반 카토너용 (3P)": {
    code: "GCNI000301C0",
    note: "주의: 기존포장 3P와 동일 품번(GCNI000301C0) — 기존포장/카토너 중 적용 사양 1건 선택 필요",
  },
  "인클리어 일반 (10P)": { code: "GCNI001001C0" },
  "인클리어 일반 (30P)": { code: "GCNI003001C0" },
  "인클리어 보세 (3P)": { code: "GCNI000301CB" },
  "인클리어 보세 (10P)": { code: "GCNI001001CB" },
  "인클리어 보세 (30P)": { code: "GCNI003001CB" },
  "인클리어 HA10 (10P)": { code: "GCNIH001001C0", note: "ECOUNT 품목마스터 자동매핑(inclear HA10 10PCS)" },
  "인클리어 HA10 에디션 (10P)": {
    code: "",
    note: "에디션 전용 완제품 품번 미확정 (일반 HA10은 GCNIH001001C0)",
  },
  "인클리어 LA5.6 (10P)": { code: "GCNILA1001C0" },
  "PRO (30P)": { code: "GCNPR03001C0", note: "ECOUNT 품목마스터 자동매핑(PRO 30PCS)" },
  "PRO (120P)": { code: "GCNPR12001C0", note: "ECOUNT 품목마스터 자동매핑(PRO 120PCS)" },
  "GOLD (10P)": { code: "GCNG001001C0", note: "ECOUNT 품목마스터 자동매핑(GOLD 10PCS)" },
  "GOLD (30P)": { code: "GCNG003001C0", note: "ECOUNT 품목마스터 자동매핑(GOLD 30PCS)" },
  "레인보우 23 뷰티 (3P)": { code: "GCNRB00301C1", note: "ECOUNT 품목마스터 자동매핑(RAINBOW 23 BEAUTY)" },
  "레인보우 23 워밍 (3P)": { code: "GCNRW00301C1", note: "ECOUNT 품목마스터 자동매핑(RAINBOW 23 WARMING)" },
  "레인보우 23 에이징 (3P)": { code: "GCNRA00301C1", note: "ECOUNT 품목마스터 자동매핑(RAINBOW 23 AGING)" },
  "레인보우 23 플레인 (3P)": { code: "GCNRP00301C1", note: "ECOUNT 품목마스터 자동매핑(RAINBOW 23 PLAIN)" },
  "레인보우 23 모이스처 (3P)": { code: "GCNRM00301C1", note: "ECOUNT 품목마스터 자동매핑(RAINBOW 23 MOISTURE)" },
  "레인보우 23 리프레쉬 (3P)": { code: "GCNRR00301C1", note: "ECOUNT 품목마스터 자동매핑(RAINBOW 23 REFRESH)" },
  "레인보우 23 릴랙스 (3P)": { code: "GCNRX00301C1", note: "ECOUNT 품목마스터 자동매핑(RAINBOW 23 RELAX)" },
};

const RBW_KEY: Record<string, string> = {
  뷰티: "BT",
  워밍: "WM",
  에이징: "AG",
  플레인: "PL",
  모이스처: "MT",
  리프레쉬: "RF",
  릴랙스: "RX",
};

function resolveMaterialCode(
  productTitle: string,
  stage: string,
  matName: string,
  spec: string,
  catalogCodes: Set<string>
): { code: string; reason?: string } {
  const has = (c: string) => (catalogCodes.has(c) ? c : "");

  if (matName.includes("젤 벌크")) {
    if (productTitle.startsWith("PRO")) return { code: has("BLK-PRO-000-01") };
    if (productTitle.startsWith("GOLD")) return { code: has("BLK-GLD-000-01") };
    if (productTitle.startsWith("레인보우")) {
      for (const [kr, en] of Object.entries(RBW_KEY)) {
        if (productTitle.includes(kr)) return { code: has(`BLK-RBW-${en}-01`) };
      }
    }
    if (productTitle.includes("HA10") || productTitle.includes("LA5.6")) {
      return { code: "", reason: "HA10/LA5.6 전용 젤 벌크 ECOUNT 품번 확인 필요" };
    }
    return { code: has("BLK-INC-000-01") };
  }

  if (matName.includes("외통")) return { code: has("WT0001") };
  if (matName.includes("피스톤")) return { code: has("WT0002") };

  if (matName === "개별포장지") {
    if (productTitle.includes("HA10")) return { code: has("PKG-INC-HA10-CN01") };
    if (productTitle.includes("LA5.6")) return { code: has("PKG-INC-LA5.6-CN01") };
    return { code: "", reason: "개별포장지 ECOUNT 품번 확인 필요" };
  }

  if (matName === "단상자") {
    if (productTitle.includes("인클리어 일반") && productTitle.includes("(3P)")) {
      return { code: has("SBX-INC-003-CN04") };
    }
    if (productTitle.includes("인클리어") && !productTitle.includes("HA10") && !productTitle.includes("LA5.6")) {
      if (productTitle.includes("(10P)")) return { code: has("SBX-INC-010-CN03") };
      if (productTitle.includes("(30P)")) return { code: has("SBX-INC-030-CN03") };
      if (productTitle.includes("(3P)")) return { code: has("SBX-INC-003-CN04") };
    }
    if (productTitle.includes("LA5.6")) return { code: has("SBX-INC-LA5.6-CN01") };
    if (productTitle.startsWith("PRO (30P)")) return { code: has("SBX-PRO-030-CN01") };
    if (productTitle.startsWith("PRO (120P)")) return { code: has("SBX-PRO-120-CN01") };
    if (productTitle.startsWith("레인보우")) {
      for (const [kr, en] of Object.entries(RBW_KEY)) {
        if (productTitle.includes(kr)) {
          const c = has(`SBX-RBW-${en}3-CN01`);
          return c ? { code: c } : { code: "", reason: `레인보우 ${kr} 단상자 ECOUNT 품번 미등록` };
        }
      }
    }
    return { code: "", reason: "단상자 ECOUNT 품번 확인 필요" };
  }

  if (matName === "씰링 스티커") {
    if (spec.includes("40")) return { code: has("STK-WT-4cm-01") };
    if (spec.includes("28")) return { code: "", reason: "Ø28mm hanamisui 씰링 스티커 품번 확인 필요" };
    if (productTitle.startsWith("레인보우")) return { code: has("STK-WT-2.5cm-04") };
    return { code: has("STK-WT-2.5cm-01") };
  }

  if (matName === "사용설명서") {
    if (productTitle.includes("LA5.6")) return { code: has("IND-INC-LA5.6-01") };
    if (productTitle.includes("보세")) return { code: "", reason: "보세용 일본판 단면 설명서 품번 확인 필요" };
    return { code: has("IND-INC-000-CN04") };
  }

  if (matName === "중문 스티커") {
    if (productTitle.includes("HA10")) return { code: has("STK-INC-HA10-CN01") };
    if (productTitle.includes("LA5.6")) return { code: has("STK-INC-LA5.6-CN01") };
    if (productTitle.startsWith("PRO (30P)")) return { code: has("STK-PRO-030-CN04") };
    if (productTitle.startsWith("PRO (120P)")) return { code: has("STK-PRO-120-CN04") };
    if (productTitle.startsWith("GOLD (10P)")) return { code: has("STK-GLD-010-CN03") };
    if (productTitle.startsWith("GOLD (30P)")) return { code: has("STK-GLD-030-CN03") };
    if (productTitle.startsWith("레인보우")) {
      for (const [kr, en] of Object.entries(RBW_KEY)) {
        if (productTitle.includes(kr)) return { code: has(`STK-RBW-${en}3-CN02`) };
      }
    }
    if (productTitle.includes("(3P)")) return { code: has("STK-INC-003-CN06") };
    if (productTitle.includes("(10P)")) return { code: has("STK-INC-010-CN05") };
    if (productTitle.includes("(30P)")) return { code: has("STK-INC-030-CN05") };
    return { code: "", reason: "중문 스티커 ECOUNT 품번 확인 필요" };
  }

  if (matName === "인박스") return { code: has("IBX-WT-000-01") };
  if (matName === "인박스 라벨") return { code: has("RBL-WT-IBL-01") };
  if (matName === "아웃박스") return { code: has("OBX-WT-000-01") };
  if (matName === "출고 라벨") return { code: has("RBL-WT-OBL-01") };
  if (matName === "투명테이프") return { code: "", reason: "투명테이프 ECOUNT 품번 및 소요 길이(m) 확인 필요" };

  return { code: "", reason: `${stage} ${matName} ECOUNT 품번 확인 필요` };
}

async function main() {
  const catalog = await loadM7CatalogFromPrisma();
  const dbItems = await prisma.item.findMany({
    where: { isActive: true, ecountCode: { not: null } },
    select: { ecountCode: true },
  });
  const catalogCodes = new Set(dbItems.map((i) => i.ecountCode!));

  const sheetsData = JSON.parse(await readFile(INPUT_JSON, "utf8")) as Record<string, unknown[][]>;

  const bomRows: (string | number | null)[][] = [];
  const matMap = new Map<string, [string, string, string, string, string, string]>();
  const checkRows: [string, string, string, string, string, string, string][] = [];

  for (const sheetName of ["인클리어", "웨트러스트"]) {
    const grid = sheetsData[sheetName];
    if (!grid) continue;
    // 1-indexed row/col helper: B=1, C=2, E=4, F=5, G=6, H=7, I=8, J=9, O=14, P=15
    const at = (r1: number, c0: number) => grid[r1 - 1]?.[c0];

    let r = 1;
    while (r <= grid.length) {
      const bVal = cellText(at(r, 1));
      if (!bVal.startsWith("BOM (Bill of Materials)")) {
        r++;
        continue;
      }

      const productTitle = cellText(at(r + 1, 2));
      const sourceDoc = cellText(at(r + 1, 6)).replace(/^근거\s*/, "").trim();
      const rawFgCode = cellText(at(r + 2, 2));
      const baseQty = cellNum(at(r + 3, 8)); // I = col 8 (0-based)

      const mappedFg = FG_CODE_BY_TITLE[productTitle];
      const fgCode =
        mappedFg !== undefined
          ? mappedFg.code
          : rawFgCode && !rawFgCode.includes("확인")
            ? rawFgCode
            : "";

      if (mappedFg?.note) {
        checkRows.push([
          fgCode ? "완제품 확인" : "완제품 미확정",
          productTitle,
          "-",
          "완제품 품번",
          mappedFg.note,
          `${sheetName}!C${r + 2}`,
          fgCode || "품번 입력 필요",
        ]);
      }

      // Header row is r + 5, data starts at r + 6
      let currentStage = "";
      let rowIdx = r + 6;
      while (rowIdx <= grid.length) {
        const level = cellText(at(rowIdx, 1));
        if (!level || level.startsWith("BOM (Bill of Materials)")) break;

        const lineNo = cellText(at(rowIdx, 2));
        const rawStage = cellText(at(rowIdx, 4));
        const matName = cellText(at(rowIdx, 5));
        const matSpec = cellText(at(rowIdx, 6));
        const matDim = cellText(at(rowIdx, 7));
        const unit = cellText(at(rowIdx, 9));
        const note = cellText(at(rowIdx, 14));
        const qtyPerCarton = cellNum(at(rowIdx, 15));

        if (rawStage && rawStage !== "└") {
          currentStage = rawStage;
        }

        // Skip finished good header row (Level 88) and parent SET row (Level 20 공어플리케이터)
        if (level === "88" || (level === "20" && matName.includes("공어플리케이터"))) {
          rowIdx++;
          continue;
        }

        const resolved = resolveMaterialCode(productTitle, currentStage, matName, matDim || matSpec, catalogCodes);
        const srcRef = `${sheetName}!B${rowIdx}`;

        if (!resolved.code) {
          checkRows.push([
            "자재 품번 누락",
            productTitle,
            lineNo,
            matName,
            resolved.reason ?? "ECOUNT 자재 품번 매핑 필요",
            srcRef,
            `${matSpec} ${matDim}`.trim(),
          ]);
        }

        if (qtyPerCarton === null || qtyPerCarton <= 0) {
          checkRows.push([
            "소요량 공란",
            productTitle,
            lineNo,
            matName,
            "기준수량(카톤)당 소요량이 공란입니다",
            srcRef,
            note,
          ]);
        }

        const normalizedQty =
          qtyPerCarton !== null && qtyPerCarton > 0
            ? Number(qtyPerCarton.toFixed(6))
            : null;

        bomRows.push([
          fgCode,
          productTitle,
          baseQty ?? "",
          lineNo,
          currentStage,
          resolved.code,
          matName,
          matSpec,
          matDim,
          normalizedQty,
          unit || "EA",
          0,
          "",
          sourceDoc,
          note,
          srcRef,
        ]);

        if (resolved.code && !matMap.has(resolved.code)) {
          matMap.set(resolved.code, [
            resolved.code,
            currentStage,
            matName,
            matSpec,
            matDim,
            unit || "EA",
          ]);
        }

        rowIdx++;
      }

      r = rowIdx;
    }
  }

  // Build standardized output Excel
  const outWb = new ExcelJS.Workbook();
  const wsBom = outWb.addWorksheet(SHEET_BOM);
  wsBom.addRow([...BOM_HEADER]);
  wsBom.getRow(1).font = { bold: true };
  for (const row of bomRows) wsBom.addRow(row);

  const wsMat = outWb.addWorksheet(SHEET_MATERIALS);
  wsMat.addRow([...MATERIAL_HEADER_REQUIRED]);
  wsMat.getRow(1).font = { bold: true };
  for (const row of [...matMap.values()].sort((a, b) => a[0].localeCompare(b[0]))) {
    wsMat.addRow(row);
  }

  const wsCheck = outWb.addWorksheet(SHEET_CHECK);
  wsCheck.addRow(["구분", "완제품(규격)", "라인 No.", "항목", "사유", "원본 위치", "후보 품번/비고"]);
  wsCheck.getRow(1).font = { bold: true };
  for (const row of checkRows) wsCheck.addRow(row);

  const buf = new Uint8Array((await outWb.xlsx.writeBuffer()) as ArrayBuffer);
  await writeFile(OUTPUT_XLSX, buf);

  // Validate immediately with M7 validator!
  const sheets = await readWorkbook(buf);
  const val = validateUpload(sheets, catalog, new Date().toISOString().slice(0, 10));
  const summary = summarize(val);

  console.log("OUTPUT:", OUTPUT_XLSX);
  console.log("BOM_ROWS:", bomRows.length, "MATERIALS:", matMap.size, "CHECK_ROWS:", checkRows.length);
  console.log("M7_VALIDATION_SUMMARY:", JSON.stringify(summary, null, 2));
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
