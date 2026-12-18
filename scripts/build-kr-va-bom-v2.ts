import { writeFile } from "node:fs/promises";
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
import { getM7 } from "../src/modules/m7/planning-app/infra/runtime";

const OUT_BOM_XLSX = join(process.cwd(), "fixtures", "m7", "WT_국내_BOM_업로드양식_v2.xlsx");
const OUT_NEW_ITEMS_XLSX = join(process.cwd(), "fixtures", "m7", "ECOUNT_신규품목등록_국내BOM.xlsx");

const SOURCE_DOC = "23_0320 인클리어 VA 제품공급기준서 (Rev.3)";

interface NewItemDef {
  category: "제품" | "반제품" | "부재료";
  code: string;
  name: string;
  spec: string;
}

const NEW_ITEM_DEFS: NewItemDef[] = [
  {
    category: "부재료",
    code: "PKG-MKRIA-000-01",
    name: "인클리어 VA 개별포장지(국내)",
    spec: "EA",
  },
  {
    category: "부재료",
    code: "SBX-MKRIA006-01",
    name: "인클리어 VA 6P 단상자(국내)",
    spec: "EA",
  },
  {
    category: "부재료",
    code: "SBX-MKRIA012-01",
    name: "인클리어 VA 12P 단상자(국내)",
    spec: "EA",
  },
  {
    category: "부재료",
    code: "STK-MKRIA-UDI-01",
    name: "인클리어 VA 국내 의료기기 UDI 스티커",
    spec: "EA",
  },
];

interface BomSpecLine {
  lineNo: string;
  stage: string;
  matCode: string;
  matName: string;
  matSpec: string;
  matDim: string;
  qtyPerCarton: number;
  unit: string;
  note: string;
  srcRef: string;
}

interface ProductSpec {
  fgCode: string;
  fgName: string;
  baseQty: number;
  lines: BomSpecLine[];
}

const PRODUCTS: ProductSpec[] = [
  {
    fgCode: "MKRIA00601A0",
    fgName: "INCLEAR VA",
    baseQty: 96,
    lines: [
      {
        lineNo: "3.1",
        stage: "1차 용기",
        matCode: "WT0001",
        matName: "외통(실린지)",
        matSpec: "LDPE S-4136S 투명",
        matDim: "90.7×18.4mm",
        qtyPerCarton: 576,
        unit: "EA",
        note: "공어플리케이터(충진 없음), 6pcs × 96단상자",
        srcRef: "제품사양서(6P)!3.1",
      },
      {
        lineNo: "3.2",
        stage: "1차 용기",
        matCode: "WT0002",
        matName: "피스톤(밀대)",
        matSpec: "HDPE S-4136S 투명",
        matDim: "105.1mm",
        qtyPerCarton: 576,
        unit: "EA",
        note: "공어플리케이터(충진 없음), 6pcs × 96단상자",
        srcRef: "제품사양서(6P)!3.2",
      },
      {
        lineNo: "4",
        stage: "2차 개별포장지",
        matCode: "PKG-MKRIA-000-01",
        matName: "개별포장지",
        matSpec: "종이/LLDPE 1도+별1도",
        matDim: "80×182mm",
        qtyPerCarton: 576,
        unit: "EA",
        note: "6pcs × 96단상자",
        srcRef: "제품사양서(6P)!4",
      },
      {
        lineNo: "5",
        stage: "3차 단상자",
        matCode: "SBX-MKRIA006-01",
        matName: "단상자 (6P)",
        matSpec: "한창 BV 350g 3도+별1도 무광",
        matDim: "78×38×170mm",
        qtyPerCarton: 96,
        unit: "EA",
        note: "인박스당 6단상자 × 16인박스",
        srcRef: "제품사양서(6P)!5",
      },
      {
        lineNo: "5.1",
        stage: "3차 단상자",
        matCode: "STK-WT-2.5cm-04",
        matName: "씰링 스티커",
        matSpec: "상단 원형 무지",
        matDim: "Ø25mm",
        qtyPerCarton: 96,
        unit: "EA",
        note: "단상자당 1매",
        srcRef: "제품사양서(6P)!5.1",
      },
      {
        lineNo: "5.2",
        stage: "3차 단상자",
        matCode: "STK-MKRIA-UDI-01",
        matName: "UDI 코드 스티커",
        matSpec: "국내 의료기기 UDI 바코드",
        matDim: "기준서 마킹위치 참조",
        qtyPerCarton: 96,
        unit: "EA",
        note: "단상자당 1매 (UDI 마킹 위치 제품공급기준서 참조)",
        srcRef: "제품사양서(6P)!5.2",
      },
      {
        lineNo: "6",
        stage: "4차 인박스",
        matCode: "IBX-WT-000-N01",
        matName: "인박스",
        matSpec: "SC 450g 무지",
        matDim: "162×120×180mm",
        qtyPerCarton: 16,
        unit: "EA",
        note: "카톤당 16인박스",
        srcRef: "제품사양서(6P)!6",
      },
      {
        lineNo: "6.1",
        stage: "4차 인박스",
        matCode: "RBL-WT-IBL-01",
        matName: "인박스 라벨",
        matSpec: "뚜껑 우측 상단 부착",
        matDim: "표준 라벨",
        qtyPerCarton: 16,
        unit: "EA",
        note: "인박스당 1매",
        srcRef: "제품사양서(6P)!6.1",
      },
      {
        lineNo: "7",
        stage: "5차 아웃박스",
        matCode: "OBX-WT-000-N01",
        matName: "아웃박스",
        matSpec: "KLB.4K.BB골 무지",
        matDim: "520×340×390mm",
        qtyPerCarton: 1,
        unit: "EA",
        note: "카톤당 1EA",
        srcRef: "제품사양서(6P)!7",
      },
      {
        lineNo: "7.1",
        stage: "5차 아웃박스",
        matCode: "RBL-WT-OBL-01",
        matName: "아웃박스 출고라벨",
        matSpec: "바코드 없는 라벨 2면 부착",
        matDim: "표준 라벨",
        qtyPerCarton: 2,
        unit: "EA",
        note: "아웃박스 2면 부착",
        srcRef: "제품사양서(6P)!7.1",
      },
    ],
  },
  {
    fgCode: "MKRIA01201A0",
    fgName: "INCLEAR VA",
    baseQty: 48,
    lines: [
      {
        lineNo: "3.1",
        stage: "1차 용기",
        matCode: "WT0001",
        matName: "외통(실린지)",
        matSpec: "LDPE S-4136S 투명",
        matDim: "90.7×18.4mm",
        qtyPerCarton: 576,
        unit: "EA",
        note: "공어플리케이터(충진 없음), 12pcs × 48단상자",
        srcRef: "제품사양서(12P)!3.1",
      },
      {
        lineNo: "3.2",
        stage: "1차 용기",
        matCode: "WT0002",
        matName: "피스톤(밀대)",
        matSpec: "HDPE S-4136S 투명",
        matDim: "105.1mm",
        qtyPerCarton: 576,
        unit: "EA",
        note: "공어플리케이터(충진 없음), 12pcs × 48단상자",
        srcRef: "제품사양서(12P)!3.2",
      },
      {
        lineNo: "4",
        stage: "2차 개별포장지",
        matCode: "PKG-MKRIA-000-01",
        matName: "개별포장지",
        matSpec: "종이/LLDPE 1도+별1도",
        matDim: "80×182mm",
        qtyPerCarton: 576,
        unit: "EA",
        note: "12pcs × 48단상자",
        srcRef: "제품사양서(12P)!4",
      },
      {
        lineNo: "5",
        stage: "3차 단상자",
        matCode: "SBX-MKRIA012-01",
        matName: "단상자 (12P)",
        matSpec: "한창 BV 350g 3도+별1도 무광",
        matDim: "78×78×170mm",
        qtyPerCarton: 48,
        unit: "EA",
        note: "인박스 없음(X), 카톤당 48단상자 직입",
        srcRef: "제품사양서(12P)!5",
      },
      {
        lineNo: "5.1",
        stage: "3차 단상자",
        matCode: "STK-WT-2.5cm-04",
        matName: "씰링 스티커",
        matSpec: "상단 원형 무지",
        matDim: "Ø25mm",
        qtyPerCarton: 48,
        unit: "EA",
        note: "단상자당 1매",
        srcRef: "제품사양서(12P)!5.1",
      },
      {
        lineNo: "5.2",
        stage: "3차 단상자",
        matCode: "STK-MKRIA-UDI-01",
        matName: "UDI 코드 스티커",
        matSpec: "국내 의료기기 UDI 바코드",
        matDim: "기준서 마킹위치 참조",
        qtyPerCarton: 48,
        unit: "EA",
        note: "단상자당 1매 (UDI 마킹 위치 제품공급기준서 참조)",
        srcRef: "제품사양서(12P)!5.2",
      },
      {
        lineNo: "7",
        stage: "5차 아웃박스",
        matCode: "OBX-WT-000-N01",
        matName: "아웃박스",
        matSpec: "KLB.4K.BB골 무지",
        matDim: "520×340×390mm",
        qtyPerCarton: 1,
        unit: "EA",
        note: "카톤당 1EA (인박스 미사용)",
        srcRef: "제품사양서(12P)!7",
      },
      {
        lineNo: "7.1",
        stage: "5차 아웃박스",
        matCode: "RBL-WT-OBL-01",
        matName: "아웃박스 출고라벨",
        matSpec: "바코드 없는 라벨 2면 부착",
        matDim: "표준 라벨",
        qtyPerCarton: 2,
        unit: "EA",
        note: "아웃박스 2면 부착",
        srcRef: "제품사양서(12P)!7.1",
      },
    ],
  },
];

async function main() {
  // 1. Write ECOUNT_신규품목등록_국내BOM.xlsx
  const newWb = new ExcelJS.Workbook();
  const wsReg = newWb.addWorksheet("품목등록");
  wsReg.addRow([...ECOUNT_ITEM_HEADER]);
  wsReg.getRow(1).font = { bold: true };
  for (const it of NEW_ITEM_DEFS) {
    wsReg.addRow([it.category, it.code, it.name, it.spec, it.name, "", ""]);
  }

  const wsCh = newWb.addWorksheet("구분변경");
  wsCh.addRow(["품목코드", "품목명", "기존구분", "변경구분", "사유"]);
  wsCh.getRow(1).font = { bold: true };
  wsCh.addRow([
    "MKRIA01201A0",
    "INCLEAR VA (12PCS)",
    "상품",
    "제품",
    "국내 인클리어 VA 12P BOM 완제품 등록 (제품공급기준서 Rev.3)",
  ]);

  await writeFile(
    OUT_NEW_ITEMS_XLSX,
    new Uint8Array((await newWb.xlsx.writeBuffer()) as ArrayBuffer)
  );

  // Upsert new items and promote MKRIA01201A0 to FINISHED in PostgreSQL
  for (const it of NEW_ITEM_DEFS) {
    await prisma.item.upsert({
      where: { ecountCode: it.code },
      update: {
        ecountItemCode: it.code,
        kind: "MATERIAL",
        category: it.category,
        name: it.name,
        spec: it.spec,
        stockUnit: "EA",
        unit: "EA",
        inventoryTracked: true,
        isActive: true,
      },
      create: {
        ecountCode: it.code,
        ecountItemCode: it.code,
        kind: "MATERIAL",
        category: it.category,
        name: it.name,
        spec: it.spec,
        stockUnit: "EA",
        unit: "EA",
        inventoryTracked: true,
        isActive: true,
      },
    });
  }

  await prisma.item.upsert({
    where: { ecountCode: "MKRIA01201A0" },
    update: {
      kind: "FINISHED",
      category: "제품",
      isActive: true,
    },
    create: {
      ecountCode: "MKRIA01201A0",
      ecountItemCode: "MKRIA01201A0",
      kind: "FINISHED",
      category: "제품",
      name: "INCLEAR VA",
      spec: "12PCS",
      stockUnit: "EA",
      unit: "EA",
      inventoryTracked: true,
      isActive: true,
    },
  });

  // 2. Build WT_국내_BOM_업로드양식_v2.xlsx
  const bomRows: (string | number | null)[][] = [];
  const matMap = new Map<string, [string, string, string, string, string, string]>();

  for (const p of PRODUCTS) {
    for (const l of p.lines) {
      bomRows.push([
        p.fgCode,
        p.fgName,
        p.baseQty,
        l.lineNo,
        l.stage,
        l.matCode,
        l.matName,
        l.matSpec,
        l.matDim,
        l.qtyPerCarton,
        l.unit,
        0,
        "",
        SOURCE_DOC,
        l.note,
        l.srcRef,
      ]);

      if (!matMap.has(l.matCode)) {
        matMap.set(l.matCode, [l.matCode, l.stage, l.matName, l.matSpec, l.matDim, l.unit]);
      }
    }
  }

  const checkRows: [string, string, string, string][] = [
    ["제품 특성", "MKRIA00601A0 / MKRIA01201A0", "충진/벌크 없음", "빈 공어플리케이터(VA) 국내 의료기기 — 젤 벌크 및 사용설명서 없음"],
    ["포장 구조", "MKRIA01201A0 (12P)", "인박스 없음", "12P는 인박스 없이 단상자 48EA 아웃박스 직입"],
    ["ECOUNT 구분변경", "MKRIA01201A0", "상품 → 제품", "ECOUNT 마스터상 [상품] 등록되어 있어 [제품]으로 구분 변경 적용"],
    ["UDI 표기", "전체 2종", "STK-MKRIA-UDI-01", "국내 의료기기 UDI 스티커 단상자당 1매 적용 (마킹 위치 제품공급기준서 참조)"],
  ];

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

  // 3. Validate against live PostgreSQL ECOUNT catalog
  const catalog = await loadM7CatalogFromPrisma();
  const sheets = await readWorkbook(buf);
  const val = validateUpload(sheets, catalog, new Date().toISOString().slice(0, 10));
  const summary = summarize(val);

  console.log("OUT_NEW_ITEMS_XLSX:", OUT_NEW_ITEMS_XLSX, `(${NEW_ITEM_DEFS.length} new items + 1 category change)`);
  console.log("OUT_BOM_XLSX:", OUT_BOM_XLSX, `(${bomRows.length} rows, ${matMap.size} materials)`);
  console.log("M7_VALIDATION_SUMMARY:", JSON.stringify(summary, null, 2));

  if (summary.fgBlocked > 0 || summary.fileRejected) {
    console.error("Validation issues:", JSON.stringify({ fileIssues: val.fileIssues, fgs: val.fgs }, null, 2));
    process.exit(1);
  }

  // 4. Upload into M7 DB
  const m7 = await getM7();
  const uploaded = await m7.bom.upload({
    fileName: "WT_국내_BOM_업로드양식_v2.xlsx",
    file: buf,
    uploadedBy: "scm-staff",
  });
  console.log("UPLOAD_RESULT:", JSON.stringify(uploaded, null, 2));
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
