export interface ProcurementVendor {
  id: string;
  code: string | null;
  ecountVendorCode?: string | null;
  name: string;
  legalName: string | null;
  businessRegNo: string;
  taxType: "TAXABLE" | "ZERO_RATED" | "EXEMPT";
}

export interface ProcurementMasterItem {
  id: string;
  ecountItemCode: string | null;
  name: string;
  spec: string | null;
  unit: string;
  defaultUnitPrice: string | number | null;
  paymentType: "PAID" | "FREE";
  vendorId: string | null;
}

export interface PurchaseOrderLineView {
  id: string;
  orderId: string;
  lineCode: string;
  itemId: string | null;
  itemName: string;
  spec: string | null;
  unit: string;
  orderQty: number;
  unitPrice: string | number;
  taxType: "TAXABLE" | "ZERO_RATED" | "EXEMPT";
  paymentType: "PAID" | "FREE";
  deliveryLocation: string;
  isConsigned: boolean;
  receivedNetQty: number;
  remainingQty: number;
  note: string | null;
}

export interface PurchaseOrderView {
  id: string;
  poNumber: string;
  vendorId: string;
  orderDate: string;
  requestedDeliveryDate: string | null;
  deliveryLocation: string | null;
  status: string;
  note: string | null;
  vendor: ProcurementVendor;
  lines: PurchaseOrderLineView[];
}

export interface ConfirmationReplyWarningView {
  code: "REPLY_EXCEEDS_PO_REMAINING" | "UNORDERED_ITEM_BILLED";
  severity: "WARNING";
  poLineId?: string | null;
  poNumber?: string | null;
  itemName: string;
  repliedQty: number;
  remainingQty?: number;
  message: string;
}

export interface ConfirmationLineView {
  id: string;
  poLineId: string | null;
  poNumber: string;
  receiptDate: string;
  type: "RECEIPT" | "RETURN";
  itemName: string;
  spec: string | null;
  unit: string;
  netQty: string | number;
  unitPrice: string | number;
  supplyAmount: number;
  vatAmount: number;
  totalAmount: number;
  isUnordered: boolean;
  returnReason: string | null;
}

export interface ConfirmationView {
  id: string;
  confirmationNo: string;
  baseNo: string;
  revision: number;
  yearMonth: string;
  vendorId: string;
  status: "DRAFT" | "SENT" | "REPLIED" | "SUPERSEDED";
  supplyAmount: number;
  vatAmount: number;
  totalAmount: number;
  lineCount: number;
  sentAt: string | null;
  repliedAt: string | null;
  replyWarnings: ConfirmationReplyWarningView[] | null;
  revisionReason: string | null;
  vendor: { id?: string; name: string; businessRegNo: string; taxType?: "TAXABLE" | "ZERO_RATED" | "EXEMPT" };
  lines?: ConfirmationLineView[];
}

export interface OverdueOrderView {
  poId: string;
  poNumber: string;
  poLineId: string;
  lineCode: string;
  vendorId: string;
  vendorName: string;
  itemName: string;
  spec: string | null;
  unit: string;
  deliveryLocation: string;
  isConsigned: boolean;
  orderDate: string;
  requestedDeliveryDate: string;
  orderQty: number;
  receivedNetQty: number;
  remainingQty: number;
  daysPastRequest: number;
  overdueDays: number;
  hasConfirmationReply: boolean;
}

export interface ExceptionReceiptView {
  id: string;
  receiptCode: string;
  receiptDate: string;
  source: "EXCEPTION_SHORTAGE" | "EXCEPTION_DEFECT" | "EXCEPTION_RETURN" | string;
  quantity: string | number;
  returnReason: string | null;
  evidenceRef: string | null;
  note: string | null;
  poLine: {
    lineCode: string;
    itemName: string;
    unit: string;
    deliveryLocation: string;
    isConsigned: boolean;
    order: {
      poNumber: string;
      vendor: { name: string };
    };
  };
}
