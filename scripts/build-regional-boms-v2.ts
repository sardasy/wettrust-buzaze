import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { prisma } from "../src/lib/prisma";
import {
  ALLOWED_UNITS,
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
import { getM7 } from "../src/modules/m7/planning-app/infra/runtime";

const INPUT_JSON =
  "C:/Users/wettrust/.gemini/antigravity/brain/20e360b1-6173-4962-a770-7a9d674d748b/scratch/regional_boms_eval.json";
const FIXTURES_DIR = join(process.cwd(), "fixtures", "m7");
const OUT_NEW_ITEMS_XLSX = join(FIXTURES_DIR, "ECOUNT_신규품목등록_해외BOM.xlsx");

const REGION_CONFIG: Record<string, { outFile: string; tag: string }> = {
  "대만 제품 BOM 검토본": { outFile: "WT_대만_BOM_업로드양식_v2.xlsx", tag: "TW" },
  "글로벌 제품 BOM 검토본": { outFile: "WT_글로벌_BOM_업로드양식_v2.xlsx", tag: "GLB" },
  "베트남 제품 BOM 검토본": { outFile: "WT_베트남_BOM_업로드양식_v2.xlsx", tag: "VN" },
  "인도네시아 제품 BOM 검토본": { outFile: "WT_인도네시아_BOM_업로드양식_v2.xlsx", tag: "ID" },
  "홍콩 제품 BOM 검토본": { outFile: "WT_홍콩_BOM_업로드양식_v2.xlsx", tag: "HK" },
};

const FG_FALLBACK_BY_TITLE: Record<string, { code: string; name: string; spec: string }> = {
  // 대만
  "웨트러스트 VA (6P)": { code: "GTWVA00601C0", name: "웨트러스트 VA(대만)", spec: "6PCS" },
  "레인보우 23 뷰티 (3P)": { code: "GTWRB00301C1", name: "RAINBOW 23 BEAUTY(대만)", spec: "3PCS" },
  "레인보우 23 워밍 (3P)": { code: "GTWRW00301C1", name: "RAINBOW 23 WARMING(대만)", spec: "3PCS" },
  "레인보우 23 에이징 (3P)": { code: "GTWRA00301C1", name: "RAINBOW 23 AGING(대만)", spec: "3PCS" },
  "레인보우 23 플레인 (3P)": { code: "GTWRP00301C1", name: "RAINBOW 23 PLAIN(대만)", spec: "3PCS" },
  "레인보우 23 모이스처 (3P)": { code: "GTWRM00301C1", name: "RAINBOW 23 MOISTURE(대만)", spec: "3PCS" },
  "레인보우 23 리프레쉬 (3P)": { code: "GTWRR00301C1", name: "RAINBOW 23 REFRESH(대만)", spec: "3PCS" },
  "레인보우 23 릴랙스 (3P)": { code: "GTWRX00301C1", name: "RAINBOW 23 RELAX(대만)", spec: "3PCS" },
  "M.D. 모이스처 리치 (5P)": { code: "GTWMDM0501C0", name: "M.D. 모이스처 리치(대만)", spec: "5PCS" },
  "M.D. 클린 리치 (5P)": { code: "GTWMDC0501C0", name: "M.D. 클린 리치(대만)", spec: "5PCS" },
  "산리오 아웃클리어 페미닌 티슈 (5P)": { code: "GTWWP00501B0", name: "산리오 아웃클리어 페미닌 티슈(대만)", spec: "5PCS" },
  // 글로벌 (몽골 레인보우 6종 + 티슈 2종)
  "몽골 레인보우 23 뷰티 (3P)": { code: "CMNRB00301C1", name: "RAINBOW 23 BEAUTY(몽골)", spec: "3PCS" },
  "몽골 레인보우 23 에이징 (3P)": { code: "CMNRA00301C1", name: "RAINBOW 23 AGING(몽골)", spec: "3PCS" },
  "몽골 레인보우 23 플레인 (3P)": { code: "CMNRP00301C1", name: "RAINBOW 23 PLAIN(몽골)", spec: "3PCS" },
  "몽골 레인보우 23 모이스처 (3P)": { code: "CMNRM00301C1", name: "RAINBOW 23 MOISTURE(몽골)", spec: "3PCS" },
  "몽골 레인보우 23 리프레쉬 (3P)": { code: "CMNRR00301C1", name: "RAINBOW 23 REFRESH(몽골)", spec: "3PCS" },
  "몽골 레인보우 23 릴랙스 (3P)": { code: "CMNRX00301C1", name: "RAINBOW 23 RELAX(몽골)", spec: "3PCS" },
  "티트리 여성청결 티슈 (25P)": { code: "CENCT02501A0", name: "티트리 여성청결 티슈", spec: "25PCS" },
  "싱가포르 TWOLIPS WIPEOUT 티슈 (160P)": { code: "CSGWP16001B0", name: "TWOLIPS WIPEOUT 티슈(싱가포르)", spec: "160PCS" },
  // 홍콩 4종
  "이너감 로즈 이엑스 (6P)": { code: "CHKIR00601C0", name: "이너감 로즈 이엑스(홍콩)", spec: "6PCS" },
  "이너감 실버 이엑스 (6P)": { code: "CHKIS00601C0", name: "이너감 실버 이엑스(홍콩)", spec: "6PCS" },
  "이너감 페미닌 클렌징 젤 (20P)": { code: "CHKIC02001C0", name: "이너감 페미닌 클렌징 젤(홍콩)", spec: "20PCS" },
  "이너감 허브 이엑스 (6P)": { code: "CHKIH00601C0", name: "이너감 허브 이엑스(홍콩)", spec: "6PCS" },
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

const ALLOWED_SET = new Set<string>(ALLOWED_UNITS);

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

function normalizeUnit(raw: string): string {
  const u = raw.trim();
  if (ALLOWED_SET.has(u)) return u;
  if (u === "장") return "매";
  if (u.toUpperCase() === "ML") return "mL";
  if (u.toUpperCase() === "G") return "g";
  return "EA";
}

interface NewItemDef {
  category: "제품" | "반제품" | "부재료";
  code: string;
  name: string;
  spec: string;
}

async function main() {
  const dbItems = await prisma.item.findMany({
    where: { isActive: true, ecountCode: { not: null } },
    select: { ecountCode: true, kind: true, category: true, name: true },
  });
  const existingByCode = new Map(dbItems.map((i) => [i.ecountCode!, i]));
  const existingCodes = new Set(existingByCode.keys());
  const newItems = new Map<string, NewItemDef>();
  const categoryChanges = new Map<string, { code: string; name: string; from: string; to: string }>();

  const ensureItem = (def: NewItemDef) => {
    const existing = existingByCode.get(def.code);
    if (!existing && !newItems.has(def.code)) {
      newItems.set(def.code, def);
    } else if (existing && def.category === "제품" && existing.kind !== "FINISHED") {
      categoryChanges.set(def.code, {
        code: def.code,
        name: existing.name,
        from: existing.category,
        to: "제품",
      });
    }
    return def.code;
  };

  function resolveMaterial(
    fgCode: string,
    productTitle: string,
    matName: string,
    matSpec: string,
    matDim: string,
    unit: string,
    lineNo: string
  ): string {
    const specAll = `${matSpec} ${matDim}`.trim();

    // 1. Bulk / Contents
    if (matName.includes("젤 벌크")) {
      if (productTitle.includes("레인보우")) {
        for (const [kr, en] of Object.entries(RBW_KEY)) {
          if (productTitle.includes(kr)) return `BLK-RBW-${en}-01`;
        }
      }
      if (productTitle.includes("인클리어")) return "BLK-INC-000-01";
      return ensureItem({
        category: "반제품",
        code: `BLK-${fgCode}`,
        name: `${productTitle} 젤 벌크`,
        spec: unit === "mL" ? "mL" : "g",
      });
    }
    if (matName.includes("미스트 벌크") || matName.includes("폼워시 벌크") || matName.includes("티슈")) {
      return ensureItem({
        category: "반제품",
        code: `BLK-${fgCode}`,
        name: `${productTitle} ${matName}`,
        spec: unit === "mL" ? "mL" : unit === "매" ? "EA" : "g",
      });
    }

    // 2. Primary container / applicator
    if (matName.includes("외통")) return "WT0001";
    if (matName.includes("피스톤")) return "WT0002";
    if (matName === "용기") {
      return ensureItem({
        category: "부재료",
        code: `BOT-${fgCode}`,
        name: `${productTitle} 1차 용기`,
        spec: "EA",
      });
    }

    // 3. Common packaging boxes & labels
    if (matName === "인박스") {
      if (matDim.includes("162×120×180")) {
        return matSpec.includes("무지") ? "IBX-WT-000-N01" : "IBX-WT-000-01";
      }
      return ensureItem({
        category: "부재료",
        code: `IBX-${fgCode}`,
        name: `${productTitle} 인박스(${matDim || "전용"})`,
        spec: "EA",
      });
    }
    if (matName === "인박스 라벨") return "RBL-WT-IBL-01";

    if (matName === "아웃박스") {
      if (matDim.includes("520×340×390")) {
        return matSpec.includes("무지") ? "OBX-WT-000-N01" : "OBX-WT-000-01";
      }
      if (matDim.includes("485×310×210") || matDim.includes("485×315×210")) {
        return "OBX-WT-160-N01";
      }
      return ensureItem({
        category: "부재료",
        code: `OBX-${fgCode}`,
        name: `${productTitle} 아웃박스(${matDim || "전용"})`,
        spec: "EA",
      });
    }
    if (matName.includes("출고라벨") || matName.includes("출고 라벨")) return "RBL-WT-OBL-01";
    if (matName.includes("판지") || matName.includes("패드")) {
      return ensureItem({
        category: "부재료",
        code: "PAD-WT-OBX-01",
        name: "아웃박스 판지(패드) 공용",
        spec: "EA",
      });
    }

    // 4. Sealing stickers (differentiate 5.1 vs 5.4 so no duplicate material code per FG)
    if (matName === "씰링 스티커") {
      if (lineNo === "5.4") {
        if (specAll.includes("타원")) return "STK-WT-000-01";
        return ensureItem({
          category: "부재료",
          code: "STK-WT-2.5cm-OPN",
          name: "전면 투명 OPEN 씰링 스티커 Ø25mm",
          spec: "EA",
        });
      }
      if (specAll.includes("40")) return "STK-WT-4cm-01";
      if (specAll.includes("Alpha")) return "STK-WT-2.5cm-03";
      if (specAll.includes("무지")) return "STK-WT-2.5cm-04";
      return "STK-WT-2.5cm-01";
    }

    // 5. Pouch, Unit box, Leaflet
    if (matName === "개별포장지") {
      return ensureItem({
        category: "부재료",
        code: `PKG-${fgCode}`,
        name: `${productTitle} 개별포장지`,
        spec: "EA",
      });
    }
    if (matName === "단상자") {
      return ensureItem({
        category: "부재료",
        code: `SBX-${fgCode}`,
        name: `${productTitle} 단상자`,
        spec: "EA",
      });
    }
    if (matName.includes("설명서")) {
      return ensureItem({
        category: "부재료",
        code: `IND-${fgCode}`,
        name: `${productTitle} 취급설명서`,
        spec: "EA",
      });
    }

    return ensureItem({
      category: "부재료",
      code: `MAT-${fgCode}-${lineNo.replace(/[^0-9A-Za-z]/g, "")}`,
      name: `${productTitle} ${matName}`,
      spec: "EA",
    });
  }

  const allData = JSON.parse(await readFile(INPUT_JSON, "utf8")) as Record<
    string,
    { file: string; sheets: Record<string, unknown[][]> }
  >;

  const generatedWorkbooks: { title: string; outPath: string; buf: Uint8Array; fgCount: number; rowCount: number }[] = [];

  for (const [regionTitle, payload] of Object.entries(allData)) {
    const cfg = REGION_CONFIG[regionTitle];
    if (!cfg) continue;

    const bomRows: (string | number | null)[][] = [];
    const matMap = new Map<string, [string, string, string, string, string, string]>();
    const checkRows: [string, string, string, string][] = [
      ["소모품 제외", regionTitle, "투명테이프·팔레트 라벨", "소요량 미기재 소모품 제외 (일본·중국 v2 동일 기준)"],
    ];
    let fgCount = 0;

    for (const [sheetName, grid] of Object.entries(payload.sheets)) {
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
        const baseQty = cellNum(at(r + 3, 8));

        const fb = FG_FALLBACK_BY_TITLE[productTitle];
        const fgCode =
          rawFgCode && !rawFgCode.includes("확인")
            ? rawFgCode
            : fb
              ? fb.code
              : "";

        if (!fgCode || !baseQty) {
          throw new Error(`Missing FG code or baseQty for ${regionTitle} / ${productTitle}`);
        }

        // Ensure FG exists in ECOUNT catalog
        ensureItem({
          category: "제품",
          code: fgCode,
          name: fb?.name ?? productTitle,
          spec: fb?.spec ?? "EA",
        });

        fgCount++;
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
          const unit = normalizeUnit(cellText(at(rowIdx, 9)) || "EA");
          const note = cellText(at(rowIdx, 14));
          let qtyPerCarton = cellNum(at(rowIdx, 15));

          if (rawStage && rawStage !== "└") {
            currentStage = rawStage;
          }

          if (
            level === "88" ||
            (level === "20" && matName.includes("공어플리케이터")) ||
            matName === "투명테이프" ||
            matName === "팔레트 라벨"
          ) {
            rowIdx++;
            continue;
          }

          // Fill known missing review quantities cleanly
          if ((qtyPerCarton === null || qtyPerCarton <= 0) && matName === "씰링 스티커") {
            const perBox = productTitle.includes("(3P)") ? 2 : 1;
            qtyPerCarton = baseQty * perBox;
            checkRows.push([
              "수량 보완",
              productTitle,
              "씰링 스티커",
              `기준서 수량 미기재 → 단상자당 ${perBox}매(카톤당 ${qtyPerCarton}매) 적용`,
            ]);
          }
          if ((qtyPerCarton === null || qtyPerCarton <= 0) && matName === "인박스 라벨") {
            const inboxes = cellNum(at(r + 2, 15)) ?? 8;
            qtyPerCarton = inboxes;
            checkRows.push([
              "수량 보완",
              productTitle,
              "인박스 라벨",
              `인박스당 1매(카톤당 ${qtyPerCarton}매) 적용`,
            ]);
          }

          if (qtyPerCarton === null || qtyPerCarton <= 0) {
            throw new Error(`Missing qty for ${regionTitle} / ${productTitle} / ${matName}`);
          }

          const matCode = resolveMaterial(fgCode, productTitle, matName, matSpec, matDim, unit, lineNo);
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
            Number(qtyPerCarton.toFixed(6)),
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

    const outPath = join(FIXTURES_DIR, cfg.outFile);
    const buf = new Uint8Array((await outWb.xlsx.writeBuffer()) as ArrayBuffer);
    await writeFile(outPath, buf);
    generatedWorkbooks.push({ title: regionTitle, outPath, buf, fgCount, rowCount: bomRows.length });
  }

  // Write ECOUNT_신규품목등록_해외BOM.xlsx (품목등록 + 구분변경)
  const newWb = new ExcelJS.Workbook();
  const wsReg = newWb.addWorksheet("품목등록");
  wsReg.addRow([...ECOUNT_ITEM_HEADER]);
  wsReg.getRow(1).font = { bold: true };
  for (const it of [...newItems.values()].sort((a, b) => a.code.localeCompare(b.code))) {
    wsReg.addRow([it.category, it.code, it.name, it.spec, it.name, "", ""]);
  }
  if (categoryChanges.size > 0) {
    const wsCh = newWb.addWorksheet("구분변경");
    wsCh.addRow(["품목코드", "품목명", "기존 구분", "변경 구분"]);
    wsCh.getRow(1).font = { bold: true };
    for (const ch of categoryChanges.values()) {
      wsCh.addRow([ch.code, ch.name, ch.from, ch.to]);
      await prisma.item.update({
        where: { ecountCode: ch.code },
        data: { kind: "FINISHED", category: "제품" },
      });
    }
  }
  await writeFile(OUT_NEW_ITEMS_XLSX, new Uint8Array((await newWb.xlsx.writeBuffer()) as ArrayBuffer));

  // Upsert all new items into PostgreSQL
  for (const it of newItems.values()) {
    const kind = it.category === "제품" ? "FINISHED" : "MATERIAL";
    const stockUnit = it.spec === "g" || it.spec === "mL" || it.spec === "EA" ? it.spec : null;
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

  // Validate and upload all 5 workbooks into M7 DB
  const catalog = await loadM7CatalogFromPrisma();
  const m7 = getM7();
  console.log(`NEW_ITEMS_REGISTERED: ${newItems.size} -> ${OUT_NEW_ITEMS_XLSX}`);

  for (const wb of generatedWorkbooks) {
    const sheets = await readWorkbook(wb.buf);
    const val = validateUpload(sheets, catalog, new Date().toISOString().slice(0, 10));
    const sum = summarize(val);
    if (sum.fileRejected || sum.fgBlocked > 0) {
      console.error(`VALIDATION FAILED for ${wb.title}:`, JSON.stringify(sum, null, 2));
      process.exit(1);
    }
    const uploaded = await m7.bom.upload({
      file: wb.buf,
      fileName: wb.outPath.split(/[\\/]/).pop()!,
      uploadedBy: "scm-staff",
    });
    console.log(
      `PASS & UPLOADED: ${wb.title} -> ${wb.outPath.split(/[\\/]/).pop()} | FGs=${sum.fgPass}/${sum.fgTotal} | rows=${wb.rowCount} | status=${uploaded.status} | created=${uploaded.createdVersionIds.length}`
    );
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
