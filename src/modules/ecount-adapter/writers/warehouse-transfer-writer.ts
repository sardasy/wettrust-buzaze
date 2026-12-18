import ExcelJS from "exceljs";

export interface EcountTransferUploadRow {
  transferDate: string; // YYYY-MM-DD -> YYYYMMDD
  seq: string; // 최대 4자
  picCode?: string; // 담당자 (선택)
  fromWarehouseCode: string; // 보내는창고 (최대 5자/50자)
  toWarehouseCode: string; // 받는창고 (최대 5자/50자)
  itemCode: string; // 품목코드 (최대 20자)
  itemName: string; // 품목명 (최대 100자)
  pcs?: number | null; // 추가수량 (PCS, 선택)
  qty: number; // 주 수량 (EA, 소수 최대 6자리)
  unit?: string;
  memo: string; // 적요 (최대 200자)
  manageItem?: string; // 관리항목 (선택)
  serialLot?: string; // 시리얼/로트 (최대 100자)
  createProdSlip?: "Y" | "N" | ""; // 생산전표생성 (Y/N)
}

/**
 * 실제 ECOUNT 웹자료올리기 '창고이동입력' 13열 표준 헤더 (2026-12-18 검증)
 */
export const ECOUNT_TRANSFER_HEADERS = [
  "일자",
  "순번",
  "담당자",
  "보내는창고",
  "받는창고",
  "품목코드",
  "품목명",
  "PCS",
  "EA",
  "적요",
  "관리항목",
  "시리얼",
  "생산전표생성",
] as const;

export async function buildEcountWarehouseTransferWorkbook(
  rows: EcountTransferUploadRow[]
): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("창고이동입력");
  ws.addRow([...ECOUNT_TRANSFER_HEADERS]);
  ws.getRow(1).font = { bold: true };

  for (const r of rows) {
    ws.addRow([
      r.transferDate.replace(/-/g, ""),
      r.seq.slice(0, 4),
      (r.picCode ?? "").slice(0, 30),
      r.fromWarehouseCode.slice(0, 50),
      r.toWarehouseCode.slice(0, 50),
      r.itemCode.slice(0, 20),
      r.itemName.slice(0, 100),
      r.pcs ?? "",
      Number(r.qty.toFixed(6)),
      r.memo.slice(0, 200),
      (r.manageItem ?? "").slice(0, 60),
      (r.serialLot ?? "").slice(0, 100),
      r.createProdSlip ?? "N",
    ]);
  }

  return new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}
