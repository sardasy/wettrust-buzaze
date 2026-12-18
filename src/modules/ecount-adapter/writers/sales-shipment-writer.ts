import ExcelJS from "exceljs";

export interface EcountSalesShipmentRow {
  shipDate: string; // YYYY-MM-DD
  seq: string;
  customerName: string;
  warehouseCode: string;
  itemCode: string;
  itemName: string;
  qty: number;
  unit: string;
  lotNo: string;
  memo: string;
}

export const ECOUNT_SALES_SHIPMENT_HEADERS = [
  "일자",
  "순번",
  "거래처명",
  "출하창고코드",
  "품목코드",
  "품목명",
  "수량",
  "단위",
  "LOT번호",
  "적요",
] as const;

export async function buildEcountSalesShipmentWorkbook(
  rows: EcountSalesShipmentRow[]
): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("판매출고입력");
  ws.addRow([...ECOUNT_SALES_SHIPMENT_HEADERS]);
  ws.getRow(1).font = { bold: true };

  for (const r of rows) {
    ws.addRow([
      r.shipDate.replace(/-/g, ""),
      r.seq.slice(0, 4),
      r.customerName,
      r.warehouseCode.slice(0, 5),
      r.itemCode,
      r.itemName,
      r.qty,
      r.unit || "EA",
      r.lotNo,
      r.memo.slice(0, 200),
    ]);
  }

  return new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}
