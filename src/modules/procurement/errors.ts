export class OverReceiptError extends Error {
  public readonly code = "OVER_RECEIPT_ERROR" as const;
  public readonly orderQty: number;
  public readonly currentReceivedQty: number;
  public readonly attemptedQty: number;

  constructor(params: {
    lineCode: string;
    orderQty: number;
    currentReceivedQty: number;
    attemptedQty: number;
  }) {
    const remaining = Number((params.orderQty - params.currentReceivedQty).toFixed(3));
    super(
      `초과 입고 차단 [${params.lineCode}]: 발주수량 ${params.orderQty}, 기존 입고 ${params.currentReceivedQty}, 잔량 ${remaining} 대비 ${params.attemptedQty} 입고 불가`
    );
    this.name = "OverReceiptError";
    this.orderQty = params.orderQty;
    this.currentReceivedQty = params.currentReceivedQty;
    this.attemptedQty = params.attemptedQty;
  }
}

export class ReturnReasonRequiredError extends Error {
  public readonly code = "RETURN_REASON_REQUIRED" as const;

  constructor() {
    super("반품 등록 시 반품 사유(returnReason)는 필수입니다.");
    this.name = "ReturnReasonRequiredError";
  }
}

export class OverReturnError extends Error {
  public readonly code = "OVER_RETURN_ERROR" as const;

  constructor(params: {
    lineCode: string;
    currentReceivedQty: number;
    attemptedReturnQty: number;
  }) {
    super(
      `초과 반품 차단 [${params.lineCode}]: 현재 순입고 수량(${params.currentReceivedQty})보다 큰 수량(${params.attemptedReturnQty})은 반품할 수 없습니다.`
    );
    this.name = "OverReturnError";
  }
}

export class ConfirmationAlreadySentError extends Error {
  public readonly code = "CONFIRMATION_ALREADY_SENT" as const;

  constructor(confirmationNo: string) {
    super(
      `이미 발송된 마감확인서(${confirmationNo})는 직접 덮어쓸 수 없습니다. 수정본(-R1)을 생성해 주세요.`
    );
    this.name = "ConfirmationAlreadySentError";
  }
}

export class DeliveryLocationRequiredError extends Error {
  public readonly code = "DELIVERY_LOCATION_REQUIRED" as const;

  constructor(lineCode: string) {
    super(`발주 라인 [${lineCode}]의 납품처(deliveryLocation)는 필수입니다.`);
    this.name = "DeliveryLocationRequiredError";
  }
}

export class EvidenceRequiredError extends Error {
  public readonly code = "EVIDENCE_REQUIRED" as const;

  constructor() {
    super("예외 입고(부족·불량·반품) 등록 시 사유와 제조소 연락 근거(evidenceRef)는 필수입니다.");
    this.name = "EvidenceRequiredError";
  }
}

export interface ConfirmationReplyWarning {
  code: "REPLY_EXCEEDS_PO_REMAINING" | "UNORDERED_ITEM_BILLED";
  severity: "WARNING";
  poLineId?: string | null;
  poNumber?: string | null;
  itemName: string;
  repliedQty: number;
  remainingQty?: number;
  message: string;
}
