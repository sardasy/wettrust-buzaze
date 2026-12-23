import ExcelJS from "exceljs";
import type { DraftListLine, ReconciliationSummary } from "./types";

const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: "FFBFBFBF" } },
  left: { style: "thin", color: { argb: "FFBFBFBF" } },
  bottom: { style: "thin", color: { argb: "FFBFBFBF" } },
  right: { style: "thin", color: { argb: "FFBFBFBF" } },
};

const INT_FMT = "#,##0;-#,##0;\"-\"";
const DEC_FMT = "#,##0.0;-#,##0.0;\"-\"";

export async function buildDraftClosingWorkbook(params: {
  yearMonth: string;
  ecountAsOf?: Date | null;
  hometaxAsOf?: Date | null;
  lines: DraftListLine[];
  reconciliation?: ReconciliationSummary | null;
}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "WETTRUST 부자재 소싱 프로그램";
  wb.created = new Date();

  const [year, monthStr] = params.yearMonth.split("-");
  const monthNum = Number(monthStr);

  // Sheet 1: 기안용 매입 부자재 리스트 (matches 11월 세부_ layout)
  const ws = wb.addWorksheet(`${monthNum}월 세부`);
  ws.views = [{ state: "frozen", ySplit: 5 }];

  ws.columns = [
    { width: 3 },  // A
    { width: 20 }, // B: 업체명
    { width: 10 }, // C: 구분
    { width: 42 }, // D: 품명
    { width: 8 },  // E: 규격
    { width: 12 }, // F: 수량
    { width: 12 }, // G: 단가(원)
    { width: 16 }, // H: 공급가액(원)
    { width: 14 }, // I: 부가세(원)
    { width: 16 }, // J: 금액(원)
    { width: 22 }, // K: 비고
  ];

  const titleCell = ws.getCell("B3");
  titleCell.value = `■${year}년 ${monthNum}월 매입 부자재 리스트`;
  titleCell.font = { name: "맑은 고딕", size: 13, bold: true };

  const headers = [
    "업체명",
    "구분",
    "품명",
    "규격",
    "수량",
    "단가(원)",
    "공급가액(원)",
    "부가세(원)",
    "금액(원)",
    "비고",
  ];

  const headerRow = ws.getRow(5);
  headerRow.height = 24;
  headers.forEach((h, i) => {
    const cell = headerRow.getCell(i + 2);
    cell.value = h;
    cell.font = { name: "맑은 고딕", size: 10, bold: true };
    cell.alignment = { horizontal: "center", vertical: "middle" };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FFD9D9D9" },
    };
    cell.border = THIN_BORDER;
  });

  // Filter to PAID lines only for 기안용 매입 부자재 리스트 (excludes FREE items like 무상 동봉 패드)
  const paidLines = params.lines.filter((l) => (l.paymentType ?? "PAID") === "PAID");

  // Group lines by vendor preserving insertion order
  const groups: { vendorName: string; lines: DraftListLine[] }[] = [];
  const groupIndex = new Map<string, number>();

  for (const line of paidLines) {
    let idx = groupIndex.get(line.vendorName);
    if (idx === undefined) {
      idx = groups.length;
      groupIndex.set(line.vendorName, idx);
      groups.push({ vendorName: line.vendorName, lines: [] });
    }
    groups[idx].lines.push(line);
  }

  let currentRow = 6;
  const subtotalRows: number[] = [];

  for (const group of groups) {
    const startRow = currentRow;
    const isZeroRatedVendor = group.lines.every(
      (l) => l.taxType === "ZERO_RATED" || l.taxType === "EXEMPT"
    );

    for (const line of group.lines) {
      const r = ws.getRow(currentRow);
      r.height = 20;

      r.getCell(2).value = line.vendorName;
      r.getCell(3).value = line.category;
      r.getCell(4).value = line.itemName;
      r.getCell(5).value = line.spec || "ea";
      r.getCell(6).value = line.quantity;
      r.getCell(7).value = line.unitPrice;
      r.getCell(8).value = {
        formula: `F${currentRow}*G${currentRow}`,
        result: Number(line.supplyAmount),
      };
      r.getCell(9).value =
        line.taxType === "ZERO_RATED" || line.taxType === "EXEMPT"
          ? 0
          : {
              formula: `ROUND(H${currentRow}*0.1,0)`,
              result: Number(line.vatAmount),
            };
      r.getCell(10).value = {
        formula: `H${currentRow}+I${currentRow}`,
        result: Number(line.totalAmount),
      };
      r.getCell(11).value = line.note || "";

      for (let col = 2; col <= 11; col++) {
        const c = r.getCell(col);
        c.font = { name: "맑은 고딕", size: 9.5 };
        c.border = THIN_BORDER;
        c.alignment = {
          vertical: "middle",
          horizontal:
            col === 2 || col === 3 || col === 5
              ? "center"
              : col >= 6 && col <= 10
              ? "right"
              : "left",
        };
      }

      r.getCell(6).numFmt = Number.isInteger(line.quantity) ? INT_FMT : DEC_FMT;
      r.getCell(7).numFmt = Number.isInteger(line.unitPrice) ? INT_FMT : DEC_FMT;
      r.getCell(8).numFmt = INT_FMT;
      r.getCell(9).numFmt = INT_FMT;
      r.getCell(10).numFmt = INT_FMT;

      currentRow++;
    }

    const endRow = currentRow - 1;
    if (endRow > startRow) {
      ws.mergeCells(`B${startRow}:B${endRow}`);
      const allSameCategory = group.lines.every(
        (l) => l.category === group.lines[0].category
      );
      if (allSameCategory) {
        ws.mergeCells(`C${startRow}:C${endRow}`);
      }
    }

    // Vendor subtotal row
    const subRow = ws.getRow(currentRow);
    subRow.height = 22;
    ws.mergeCells(`B${currentRow}:D${currentRow}`);
    subRow.getCell(2).value = `${group.vendorName} 소계`;

    const qtySum = group.lines.reduce((acc, l) => acc + l.quantity, 0);
    const supplySum = group.lines.reduce((acc, l) => acc + l.supplyAmount, 0n);
    const vatSum = group.lines.reduce((acc, l) => acc + l.vatAmount, 0n);
    const totalSum = group.lines.reduce((acc, l) => acc + l.totalAmount, 0n);

    subRow.getCell(6).value = {
      formula: `SUM(F${startRow}:F${endRow})`,
      result: qtySum,
    };
    subRow.getCell(8).value = {
      formula: `SUM(H${startRow}:H${endRow})`,
      result: Number(supplySum),
    };
    subRow.getCell(9).value = isZeroRatedVendor
      ? 0
      : {
          formula: `SUM(I${startRow}:I${endRow})`,
          result: Number(vatSum),
        };
    subRow.getCell(10).value = {
      formula: `H${currentRow}+I${currentRow}`,
      result: Number(totalSum),
    };

    for (let col = 2; col <= 11; col++) {
      const c = subRow.getCell(col);
      c.font = { name: "맑은 고딕", size: 9.5, bold: true };
      c.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FFF2F2F2" },
      };
      c.border = THIN_BORDER;
      c.alignment = {
        vertical: "middle",
        horizontal: col >= 6 && col <= 10 ? "right" : "center",
      };
    }
    subRow.getCell(6).numFmt = Number.isInteger(qtySum) ? INT_FMT : DEC_FMT;
    subRow.getCell(8).numFmt = INT_FMT;
    subRow.getCell(9).numFmt = INT_FMT;
    subRow.getCell(10).numFmt = INT_FMT;

    subtotalRows.push(currentRow);
    currentRow++;
  }

  // Grand Total row
  const grandRow = ws.getRow(currentRow);
  grandRow.height = 26;
  ws.mergeCells(`B${currentRow}:D${currentRow}`);
  grandRow.getCell(2).value = "금액 합계";

  const grandSupply = paidLines.reduce((acc, l) => acc + l.supplyAmount, 0n);
  const grandVat = paidLines.reduce((acc, l) => acc + l.vatAmount, 0n);
  const grandTotal = paidLines.reduce((acc, l) => acc + l.totalAmount, 0n);

  const sumFormula = (colLetter: string) =>
    subtotalRows.length > 0
      ? subtotalRows.map((r) => `${colLetter}${r}`).join("+")
      : "0";

  grandRow.getCell(8).value = {
    formula: sumFormula("H"),
    result: Number(grandSupply),
  };
  grandRow.getCell(9).value = {
    formula: sumFormula("I"),
    result: Number(grandVat),
  };
  grandRow.getCell(10).value = {
    formula: sumFormula("J"),
    result: Number(grandTotal),
  };

  for (let col = 2; col <= 11; col++) {
    const c = grandRow.getCell(col);
    c.font = { name: "맑은 고딕", size: 10, bold: true };
    c.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FFB3A2C7" },
    };
    c.border = THIN_BORDER;
    c.alignment = {
      vertical: "middle",
      horizontal: col >= 8 && col <= 10 ? "right" : "center",
    };
  }
  grandRow.getCell(8).numFmt = INT_FMT;
  grandRow.getCell(9).numFmt = INT_FMT;
  grandRow.getCell(10).numFmt = INT_FMT;

  // Sheet 2: 대사 요약 (2자/3자)
  if (params.reconciliation) {
    const isTwoWay = params.reconciliation.mode === "TWO_WAY";
    const summaryWs = wb.addWorksheet(isTwoWay ? "2자 대사 요약" : "3자 대사 요약");
    summaryWs.columns = [
      { width: 22 },
      { width: 16 },
      { width: 10 },
      { width: 16 },
      { width: 16 },
      { width: 16 },
      { width: 14 },
      { width: 12 },
    ];

    summaryWs.getCell("A1").value = isTwoWay
      ? `■${year}년 ${monthNum}월 업체별 2자 대사 요약 (내부·홈택스 / ECOUNT 구매 미연동)`
      : `■${year}년 ${monthNum}월 업체별 3자 대사 요약`;
    summaryWs.getCell("A1").font = { name: "맑은 고딕", size: 12, bold: true };
    summaryWs.getCell("A2").value = isTwoWay
      ? `대사 기준: 2자 대사 (내부 명세 vs 홈택스) | 홈택스 기준일시: ${
          params.hometaxAsOf ? params.hometaxAsOf.toISOString().replace("T", " ").slice(0, 19) : "-"
        }`
      : `ECOUNT 기준일시: ${
          params.ecountAsOf ? params.ecountAsOf.toISOString().replace("T", " ").slice(0, 19) : "-"
        } | 홈택스 기준일시: ${
          params.hometaxAsOf ? params.hometaxAsOf.toISOString().replace("T", " ").slice(0, 19) : "-"
        }`;

    const sHeaders = [
      "업체명",
      "사업자번호",
      "과세구분",
      "내부명세 합계",
      isTwoWay ? "ECOUNT 합계 (미연동)" : "ECOUNT 합계",
      "홈택스 합계",
      isTwoWay ? "내부-홈택스" : "ECOUNT-홈택스",
      "대사상태",
    ];
    const shRow = summaryWs.getRow(4);
    sHeaders.forEach((h, i) => {
      const c = shRow.getCell(i + 1);
      c.value = h;
      c.font = { name: "맑은 고딕", size: 10, bold: true };
      c.alignment = { horizontal: "center", vertical: "middle" };
      c.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FFD9D9D9" },
      };
      c.border = THIN_BORDER;
    });

    let sr = 5;
    for (const v of params.reconciliation.vendors) {
      const r = summaryWs.getRow(sr);
      r.getCell(1).value = v.vendorName;
      r.getCell(2).value = v.businessRegNo ?? "-";
      r.getCell(3).value = v.taxType === "ZERO_RATED" ? "영세율" : "과세";
      r.getCell(4).value = Number(v.internalTotal);
      r.getCell(5).value = Number(v.ecountTotal);
      r.getCell(6).value = Number(v.hometaxTotal);
      r.getCell(7).value = Number(isTwoWay ? v.diffInternalVsHometax : v.diffEcountVsHometax);
      r.getCell(8).value = v.status === "MATCHED" ? "일치" : "예외";

      for (let col = 1; col <= 8; col++) {
        const c = r.getCell(col);
        c.font = { name: "맑은 고딕", size: 9.5 };
        c.border = THIN_BORDER;
        if (col >= 4 && col <= 7) {
          c.numFmt = INT_FMT;
          c.alignment = { horizontal: "right", vertical: "middle" };
        } else {
          c.alignment = { horizontal: "center", vertical: "middle" };
        }
      }
      sr++;
    }

    const totalRow = summaryWs.getRow(sr);
    totalRow.getCell(1).value = "합계";
    totalRow.getCell(4).value = Number(params.reconciliation.internalGrandTotal);
    totalRow.getCell(5).value = Number(params.reconciliation.ecountGrandTotal);
    totalRow.getCell(6).value = Number(params.reconciliation.hometaxGrandTotal);
    totalRow.getCell(7).value = Number(
      isTwoWay
        ? params.reconciliation.internalGrandTotal - params.reconciliation.hometaxGrandTotal
        : params.reconciliation.ecountGrandTotal - params.reconciliation.hometaxGrandTotal
    );
    totalRow.getCell(8).value =
      params.reconciliation.exceptionVendorCount === 0
        ? "전체 일치"
        : `예외 ${params.reconciliation.exceptionVendorCount}건`;

    for (let col = 1; col <= 8; col++) {
      const c = totalRow.getCell(col);
      c.font = { name: "맑은 고딕", size: 10, bold: true };
      c.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FFB3A2C7" },
      };
      c.border = THIN_BORDER;
      if (col >= 4 && col <= 7) {
        c.numFmt = INT_FMT;
        c.alignment = { horizontal: "right", vertical: "middle" };
      } else {
        c.alignment = { horizontal: "center", vertical: "middle" };
      }
    }
  }

  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out);
}
