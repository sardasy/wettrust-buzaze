import ExcelJS from "exceljs";

export interface EcountTransferUploadRow {
  transferDate: string; // YYYY-MM-DD
  seq: string;
  fromWarehouseCode: string;
  toWarehouseCode: string;
  itemCode: string;
  itemName: string;
  qty: number;
  unit: string;
  memo: string;
}

export const ECOUNT_TRANSFER_HEADERS = [
  "일자",
  "순번",
  "출하창고코드",
  "입고창고코드",
  "품목코드",
  "품목명",
  "수량",
  "단위",
  "적요",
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
      r.fromWarehouseCode.slice(0, 5),
      r.toWarehouseCode.slice(0, 5),
      r.itemCode,
      r.itemName,
      r.qty,
      r.unit || "EA",
      r.memo.slice(0, 200),
    ]);
  }

  return new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}
