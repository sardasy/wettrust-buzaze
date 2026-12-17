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
import { ECOUNT_ITEM_HEADER } from "../src/modules/m7/item-master";
import { loadM7CatalogFromPrisma } from "../src/modules/m7/planning-app/infra/prisma";

const INPUT_JSON =
  "C:/Users/wettrust/.gemini/antigravity/brain/20e360b1-6173-4962-a770-7a9d674d748b/scratch/china_bom_eval.json";
const OUT_BOM_XLSX = join(process.cwd(), "fixtures", "m7", "WT_중국_BOM_업로드양식_v2.xlsx");
const OUT_NEW_ITEMS_XLSX = join(process.cwd(), "fixtures", "m7", "ECOUNT_신규품목등록_중국BOM.xlsx");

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

const FG_CODE_BY_TITLE: Record<string, string> = {
  "인클리어 일반 카토너용 (3P)": "GCNI000301C0",
  "인클리어 일반 (10P)": "GCNI001001C0",
  "인클리어 일반 (30P)": "GCNI003001C0",
  "인클리어 보세 (3P)": "GCNI000301CB",
  "인클리어 보세 (10P)": "GCNI001001CB",
  "인클리어 보세 (30P)": "GCNI003001CB",
  "인클리어 HA10 (10P)": "GCNIH001001C0",
  "인클리어 HA10 에디션 (10P)": "GCNIH001001CE", // 신규 등록(에디션 전용)
  "인클리어 LA5.6 (10P)": "GCNILA1001C0",
  "PRO (30P)": "GCNPR03001C0",
  "PRO (120P)": "GCNPR12001C0",
  "GOLD (10P)": "GCNG001001C0",
  "GOLD (30P)": "GCNG003001C0",
  "레인보우 23 뷰티 (3P)": "GCNRB00301C1",
  "레인보우 23 워밍 (3P)": "GCNRW00301C1",
  "레인보우 23 에이징 (3P)": "GCNRA00301C1",
  "레인보우 23 플레인 (3P)": "GCNRP00301C1",
  "레인보우 23 모이스처 (3P)": "GCNRM00301C1",
  "레인보우 23 리프레쉬 (3P)": "GCNRR00301C1",
  "레인보우 23 릴랙스 (3P)": "GCNRX00301C1",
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

interface NewItemDef {
  category: "제품" | "반제품" | "부재료";
  code: string;
  name: string;
  spec: string;
}

const NEW_ITEM_DEFS: NewItemDef[] = [
  { category: "제품", code: "GCNIH001001CE", name: "inclear HA10 에디션(중국)", spec: "10PCS" },
  { category: "반제품", code: "BLK-INC-HA10-01", name: "인클리어 HA10 젤 벌크", spec: "g" },
  { category: "반제품", code: "BLK-INC-LA5.6-01", name: "인클리어 LA5.6 젤 벌크", spec: "g" },
  { category: "부재료", code: "PKG-INC-000-CN01", name: "인클리어 개별포장지 종이필름(중국)-청주씨엠씨", spec: "EA" },
  { category: "부재료", code: "PKG-PRO-000-CN01", name: "웨트러스트 PRO 개별포장지 OPP필름(중국)-한진산업", spec: "EA" },
  { category: "부재료", code: "PKG-GLD-000-CN01", name: "웨트러스트 GOLD 개별포장지 OPP필름(중국)-한진산업", spec: "EA" },
  { category: "부재료", code: "PKG-RBW-BT-CN01", name: "레인보우23 뷰티 개별포장지(중국)-청주씨엠씨", spec: "EA" },
  { category: "부재료", code: "PKG-RBW-WM-CN01", name: "레인보우23 워밍 개별포장지(중국)-청주씨엠씨", spec: "EA" },
  { category: "부재료", code: "PKG-RBW-AG-CN01", name: "레인보우23 에이징 개별포장지(중국)-청주씨엠씨", spec: "EA" },
  { category: "부재료", code: "PKG-RBW-PL-CN01", name: "레인보우23 플레인 개별포장지(중국)-청주씨엠씨", spec: "EA" },
  { category: "부재료", code: "PKG-RBW-MT-CN01", name: "레인보우23 모이스처 개별포장지(중국)-청주씨엠씨", spec: "EA" },
  { category: "부재료", code: "PKG-RBW-RF-CN01", name: "레인보우23 리프레쉬 개별포장지(중국)-청주씨엠씨", spec: "EA" },
  { category: "부재료", code: "PKG-RBW-RX-CN01", name: "레인보우23 릴랙스 개별포장지(중국)-청주씨엠씨", spec: "EA" },
  { category: "부재료", code: "SBX-INC-HA10-CN01", name: "인클리어 HA10 10P 단상자(중국)", spec: "EA" },
  { category: "부재료", code: "SBX-INC-HA10ED-CN01", name: "인클리어 HA10 에디션 10P 단상자(중국)-사급", spec: "EA" },
  { category: "부재료", code: "SBX-GLD-010-CN01", name: "웨트러스트 GOLD 10P 단상자(중국)", spec: "EA" },
  { category: "부재료", code: "SBX-GLD-030-CN01", name: "웨트러스트 GOLD 30P 단상자(중국)", spec: "EA" },
  { category: "부재료", code: "SBX-RBW-WM3-CN01", name: "레인보우23 워밍 3P 단상자(중문)(카토너용)-사급", spec: "EA" },
  { category: "부재료", code: "STK-WT-2.8cm-ED01", name: "hanamisui 씰링 스티커 Ø28mm(HA10 에디션)-사급", spec: "EA" },
  { category: "부재료", code: "IND-INC-000-JP01", name: "인클리어 보세용 사용설명서(일본판 단면)", spec: "EA" },
];

function resolveMaterialCode(productTitle: string, matName: string, spec: string): string {
  if (matName.includes("젤 벌크")) {
    if (productTitle.startsWith("PRO")) return "BLK-PRO-000-01";
    if (productTitle.startsWith("GOLD")) return "BLK-GLD-000-01";
    if (productTitle.includes("HA10")) return "BLK-INC-HA10-01";
    if (productTitle.includes("LA5.6")) return "BLK-INC-LA5.6-01";
    if (productTitle.startsWith("레인보우")) {
      for (const [kr, en] of Object.entries(RBW_KEY)) {
        if (productTitle.includes(kr)) return `BLK-RBW-${en}-01`;
      }
    }
    return "BLK-INC-000-01";
  }

  if (matName.includes("외통")) return "WT0001";
  if (matName.includes("피스톤")) return "WT0002";

  if (matName === "개별포장지") {
    if (productTitle.includes("HA10")) return "PKG-INC-HA10-CN01";
    if (productTitle.includes("LA5.6")) return "PKG-INC-LA5.6-CN01";
    if (productTitle.startsWith("PRO")) return "PKG-PRO-000-CN01";
    if (productTitle.startsWith("GOLD")) return "PKG-GLD-000-CN01";
    if (productTitle.startsWith("레인보우")) {
      for (const [kr, en] of Object.entries(RBW_KEY)) {
        if (productTitle.includes(kr)) return `PKG-RBW-${en}-CN01`;
      }
    }
    return "PKG-INC-000-CN01";
  }

  if (matName === "단상자") {
    if (productTitle.includes("HA10 에디션")) return "SBX-INC-HA10ED-CN01";
    if (productTitle.includes("HA10")) return "SBX-INC-HA10-CN01";
    if (productTitle.includes("LA5.6")) return "SBX-INC-LA5.6-CN01";
    if (productTitle.startsWith("PRO (30P)")) return "SBX-PRO-030-CN01";
    if (productTitle.startsWith("PRO (120P)")) return "SBX-PRO-120-CN01";
    if (productTitle.startsWith("GOLD (10P)")) return "SBX-GLD-010-CN01";
    if (productTitle.startsWith("GOLD (30P)")) return "SBX-GLD-030-CN01";
    if (productTitle.startsWith("레인보우")) {
      for (const [kr, en] of Object.entries(RBW_KEY)) {
        if (productTitle.includes(kr)) return `SBX-RBW-${en}3-CN01`;
      }
    }
    if (productTitle.includes("(3P)")) return "SBX-INC-003-CN04";
    if (productTitle.includes("(10P)")) return "SBX-INC-010-CN03";
    if (productTitle.includes("(30P)")) return "SBX-INC-030-CN03";
  }

  if (matName === "씰링 스티커") {
    if (spec.includes("40")) return "STK-WT-4cm-01";
    if (spec.includes("28")) return "STK-WT-2.8cm-ED01";
    if (productTitle.startsWith("레인보우")) return "STK-WT-2.5cm-04";
    return "STK-WT-2.5cm-01";
  }

  if (matName === "사용설명서") {
    if (productTitle.includes("LA5.6")) return "IND-INC-LA5.6-01";
    if (productTitle.includes("보세")) return "IND-INC-000-JP01";
    return "IND-INC-000-CN04";
  }

  if (matName === "중문 스티커") {
    if (productTitle.includes("HA10")) return "STK-INC-HA10-CN01";
    if (productTitle.includes("LA5.6")) return "STK-INC-LA5.6-CN01";
    if (productTitle.startsWith("PRO (30P)")) return "STK-PRO-030-CN04";
    if (productTitle.startsWith("PRO (120P)")) return "STK-PRO-120-CN04";
    if (productTitle.startsWith("GOLD (10P)")) return "STK-GLD-010-CN03";
    if (productTitle.startsWith("GOLD (30P)")) return "STK-GLD-030-CN03";
    if (productTitle.startsWith("레인보우")) {
      for (const [kr, en] of Object.entries(RBW_KEY)) {
        if (productTitle.includes(kr)) return `STK-RBW-${en}3-CN02`;
      }
    }
    if (productTitle.includes("(3P)")) return "STK-INC-003-CN06";
    if (productTitle.includes("(10P)")) return "STK-INC-010-CN05";
    if (productTitle.includes("(30P)")) return "STK-INC-030-CN05";
  }

  if (matName === "인박스") return "IBX-WT-000-01";
  if (matName === "인박스 라벨") return "RBL-WT-IBL-01";
  if (matName === "아웃박스") return "OBX-WT-000-01";
  if (matName === "출고 라벨") return "RBL-WT-OBL-01";

  throw new Error(`Unmapped material: ${productTitle} / ${matName}`);
}

async function main() {
  // 1. Write ECOUNT_신규품목등록_중국BOM.xlsx
  const newWb = new ExcelJS.Workbook();
  const wsReg = newWb.addWorksheet("품목등록");
  wsReg.addRow([...ECOUNT_ITEM_HEADER]);
  wsReg.getRow(1).font = { bold: true };
  for (const it of NEW_ITEM_DEFS) {
    wsReg.addRow([it.category, it.code, it.name, it.spec, it.name, "", ""]);
  }
  await writeFile(OUT_NEW_ITEMS_XLSX, new Uint8Array((await newWb.xlsx.writeBuffer()) as ArrayBuffer));

  // Upsert new items into PostgreSQL immediately so catalog is ready
  for (const it of NEW_ITEM_DEFS) {
    const kind = it.category === "제품" ? "FINISHED" : "MATERIAL";
    const stockUnit = it.spec === "g" ? "g" : it.spec === "EA" ? "EA" : null;
    await prisma.item.upsert({
      where: { ecountCode: it.code },
      update: {
        ecountItemCode: it.code,
        kind,
        category: it.category,
        name: it.name,
        spec: it.spec,
        stockUnit,
        unit: stockUnit ?? "EA",
        inventoryTracked: true,
        isActive: true,
      },
      create: {
        ecountCode: it.code,
        ecountItemCode: it.code,
        kind,
        category: it.category,
        name: it.name,
        spec: it.spec,
        stockUnit,
        unit: stockUnit ?? "EA",
        inventoryTracked: true,
        isActive: true,
      },
    });
  }

  // Clear previously REJECTED empty batches
  const rejectedBatches = await prisma.bomUploadBatch.findMany({
    where: { status: "REJECTED" },
    include: { _count: { select: { versions: true } } },
  });
  const emptyRejectedIds = rejectedBatches.filter((b) => b._count.versions === 0).map((b) => b.id);
  if (emptyRejectedIds.length > 0) {
    await prisma.bomValidationIssue.deleteMany({ where: { batchId: { in: emptyRejectedIds } } });
    await prisma.bomStagingRow.deleteMany({ where: { batchId: { in: emptyRejectedIds } } });
    await prisma.bomUploadBatch.deleteMany({ where: { id: { in: emptyRejectedIds } } });
  }

  // 2. Build WT_중국_BOM_업로드양식_v2.xlsx
  const sheetsData = JSON.parse(await readFile(INPUT_JSON, "utf8")) as Record<string, unknown[][]>;
  const bomRows: (string | number | null)[][] = [];
  const matMap = new Map<string, [string, string, string, string, string, string]>();
  const checkRows: [string, string, string, string][] = [
    [
      "제외 사양",
      "인클리어 일반 기존포장 (3P)",
      "GCNI000301C0",
      "카토너용 3P(기준수량 240) 기준으로 단일화 (기존포장 288 제외)",
    ],
    ["소모품 제외", "전체 20종", "투명테이프", "소요 길이(m) 미기재 소모품 제외 (일본 BOM v2 동일 기준)"],
    ["수량 기준", "18종", "중문 스티커", "단상자당 1매(=카톤 기준수량) 적용"],
  ];

  for (const sheetName of ["인클리어", "웨트러스트"]) {
    const grid = sheetsData[sheetName];
    if (!grid) continue;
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
      const baseQty = cellNum(at(r + 3, 8));

      // Skip duplicate 기존포장 (3P) -> keep 카토너용 (3P)
      if (productTitle === "인클리어 일반 기존포장 (3P)") {
        r++;
        continue;
      }

      const fgCode = FG_CODE_BY_TITLE[productTitle];
      if (!fgCode || !baseQty) {
        throw new Error(`Missing FG mapping or baseQty for ${productTitle}`);
      }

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
        const unit = cellText(at(rowIdx, 9)) || "EA";
        const note = cellText(at(rowIdx, 14));
        let qtyPerCarton = cellNum(at(rowIdx, 15));

        if (rawStage && rawStage !== "└") {
          currentStage = rawStage;
        }

        // Skip FG row (88), parent SET row (20), and 투명테이프
        if (
          level === "88" ||
          (level === "20" && matName.includes("공어플리케이터")) ||
          matName === "투명테이프"
        ) {
          rowIdx++;
          continue;
        }

        // 중문 스티커: 1매 per unit box = baseQty per carton
        if (matName === "중문 스티커" && (qtyPerCarton === null || qtyPerCarton <= 0)) {
          qtyPerCarton = baseQty;
        }

        const matCode = resolveMaterialCode(productTitle, matName, matDim || matSpec);
        const srcRef = `${sheetName}!B${rowIdx}`;

        bomRows.push([
          fgCode,
          productTitle,
          baseQty,
          lineNo,
          currentStage,
          matCode,
          matName,
          matSpec,
          matDim,
          Number(qtyPerCarton!.toFixed(6)),
          unit,
          0,
          "",
          sourceDoc,
          note,
          srcRef,
        ]);

        if (!matMap.has(matCode)) {
          matMap.set(matCode, [matCode, currentStage, matName, matSpec, matDim, unit]);
        }

        rowIdx++;
      }

      r = rowIdx;
    }
  }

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
  wsCheck.addRow(["구분", "대상", "항목", "적용 기준"]);
  wsCheck.getRow(1).font = { bold: true };
  for (const row of checkRows) wsCheck.addRow(row);

  const buf = new Uint8Array((await outWb.xlsx.writeBuffer()) as ArrayBuffer);
  await writeFile(OUT_BOM_XLSX, buf);

  // 3. Validate against live PostgreSQL ECOUNT catalog!
  const catalog = await loadM7CatalogFromPrisma();
  const sheets = await readWorkbook(buf);
  const val = validateUpload(sheets, catalog, new Date().toISOString().slice(0, 10));
  const summary = summarize(val);

  console.log("OUT_NEW_ITEMS_XLSX:", OUT_NEW_ITEMS_XLSX, `(${NEW_ITEM_DEFS.length} items)`);
  console.log("OUT_BOM_XLSX:", OUT_BOM_XLSX, `(${bomRows.length} rows, ${matMap.size} materials)`);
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
