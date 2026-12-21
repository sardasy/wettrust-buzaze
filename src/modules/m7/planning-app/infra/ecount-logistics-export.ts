import {
  buildEcountSalesShipmentWorkbook,
  buildEcountWarehouseTransferWorkbook,
  computeSalesPackMetrics,
  type EcountSalesShipmentRow,
  type EcountTransferUploadRow,
} from "@/modules/ecount-adapter";

export { computeSalesPackMetrics };

export function exportWarehouseTransferExcel(rows: EcountTransferUploadRow[]): Promise<Uint8Array> {
  return buildEcountWarehouseTransferWorkbook(rows);
}

export function exportSalesShipmentExcel(rows: EcountSalesShipmentRow[]): Promise<Uint8Array> {
  return buildEcountSalesShipmentWorkbook(rows);
}
