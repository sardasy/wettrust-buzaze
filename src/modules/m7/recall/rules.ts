import { normalizeLotNo } from "@/modules/m7/release";

/**
 * WP-09: 모의회수(MOCK) · 실제회수(ACTUAL) 순수 계산 규칙 (Prisma/pg import 금지)
 * - P1-2: 원출하 근거 행(shipmentLineId·shipDate·qty·unit·판정 근거) 보존
 * - P1-3: 거래처코드 없는 행 이름 합산 금지(개별 분리) + 단위(unit)별 분리 집계
 * - P2-4: 출하 0건 완료율 null, 미확정 존재 시 100% 반올림 금지(최대 99.99%), 전화/이메일 실제 보유 시에만 연락 가능
 */

export type RecallType = "MOCK" | "ACTUAL";

export const RECALL_SCOPE_LIMITATIONS = [
  "1차 거래처까지만 추적 (도매처 2차 유통 미포함)",
  "SCM 도입 이후 출하 기록만 포함",
  "반품 미반영(수기 대장 참조)",
] as const;

export interface RecallShipmentInput {
  shipmentLineId: string;
  batchId: string;
  shipDate: string; // YYYY-MM-DD
  lotId: string | null;
  lotNo: string | null;
  customerCode: string | null;
  customerName: string;
  shippedQty: number;
  unit: string;
  releaseDecisionId: string | null;
  releaseDecisionStatus: string | null;
}

export interface EcountVendorContact {
  ecountVendorCode: string;
  name: string;
  contactPhone: string | null;
  contactEmail: string | null;
}

export interface RecallSourceLineEvidence {
  shipmentLineId: string;
  batchId: string;
  shipDate: string;
  qty: number;
  unit: string;
  customerCode: string | null;
  customerName: string;
  lotId: string | null;
  lotNo: string | null;
  releaseDecisionId: string | null;
  releaseDecisionStatus: string | null;
  confirmed: boolean;
  unconfirmedReason: string | null;
}

export interface RecallTargetComputed {
  customerCode: string | null;
  customerName: string;
  customerNameAliases: string[];
  unit: string;
  shipmentLineCount: number;
  shippedQty: number;
  confirmed: boolean;
  contactable: boolean;
  contactSource: string;
  contactSummary: string;
  sourceLines: RecallSourceLineEvidence[];
}

export interface RecallComputationResult {
  totalShippedQty: number;
  confirmedShippedQty: number;
  /** 출하 0건이면 null (100% 과대표시 금지), 미확정 1건 이상이면 최대 99.99 */
  traceCompletenessPct: number | null;
  unconfirmedLineCount: number;
  totalCustomerCount: number;
  contactableCustomerCount: number;
  scopeLimitations: string[];
  targets: RecallTargetComputed[];
}

export function computeRecallTargets(params: {
  lotId: string;
  normalizedLotNo: string;
  shipments: RecallShipmentInput[];
  vendorsByEcountCode: Map<string, EcountVendorContact>;
}): RecallComputationResult {
  // Exact LOT filter only (prevents A-1 matching A-10)
  const matched = params.shipments.filter((s) => {
    if (s.lotId === params.lotId) return true;
    if (!s.lotId && s.lotNo && normalizeLotNo(s.lotNo) === params.normalizedLotNo) {
      return true;
    }
    return false;
  });

  let totalShippedQty = 0;
  let confirmedShippedQty = 0;
  let unconfirmedLineCount = 0;

  const buckets = new Map<
    string,
    {
      customerCode: string | null;
      customerNames: Set<string>;
      unit: string;
      shipmentLineCount: number;
      shippedQty: number;
      allConfirmed: boolean;
      sourceLines: RecallSourceLineEvidence[];
    }
  >();

  for (const s of matched) {
    const code = s.customerCode?.trim() || null;
    const unit = (s.unit || "EA").trim().toUpperCase();
    const lotConfirmed = s.lotId === params.lotId;
    const lineConfirmed = lotConfirmed && Boolean(code);

    const reasons: string[] = [];
    if (!lotConfirmed) reasons.push("LOT 미연결");
    if (!code) reasons.push("ECOUNT 거래처코드 미확정");

    totalShippedQty += s.shippedQty;
    if (lineConfirmed) {
      confirmedShippedQty += s.shippedQty;
    } else {
      unconfirmedLineCount += 1;
    }

    // P1-3: 거래처코드가 확정된 행만 (customerCode, unit)으로 합산.
    // 거래처코드가 없는 미확정 행은 이름으로 합치지 않고 원출하 행 단위로 개별 분리한다.
    const key = code
      ? `CODE:${code}|UNIT:${unit}`
      : `UNCONFIRMED:${s.shipmentLineId}`;

    const cur = buckets.get(key) ?? {
      customerCode: code,
      customerNames: new Set<string>(),
      unit,
      shipmentLineCount: 0,
      shippedQty: 0,
      allConfirmed: true,
      sourceLines: [],
    };
    cur.customerNames.add(s.customerName.trim());
    cur.shipmentLineCount += 1;
    cur.shippedQty += s.shippedQty;
    if (!lineConfirmed) cur.allConfirmed = false;
    cur.sourceLines.push({
      shipmentLineId: s.shipmentLineId,
      batchId: s.batchId,
      shipDate: s.shipDate,
      qty: s.shippedQty,
      unit,
      customerCode: code,
      customerName: s.customerName.trim(),
      lotId: s.lotId,
      lotNo: s.lotNo,
      releaseDecisionId: s.releaseDecisionId,
      releaseDecisionStatus: s.releaseDecisionStatus,
      confirmed: lineConfirmed,
      unconfirmedReason: reasons.length > 0 ? reasons.join(", ") : null,
    });
    buckets.set(key, cur);
  }

  const targets: RecallTargetComputed[] = [...buckets.values()].map((b) => {
    const vendor = b.customerCode
      ? params.vendorsByEcountCode.get(b.customerCode)
      : undefined;

    // P2-4: 전화번호 또는 이메일이 실제로 등록된 경우에만 연락 가능(contactable: true)
    const phone = vendor?.contactPhone?.trim() || null;
    const email = vendor?.contactEmail?.trim() || null;
    const hasDirectContact = Boolean(phone || email);

    let contactable = false;
    let contactSource = "미등록/연락처 없음";
    let contactSummary = "ECOUNT 거래처코드 미확정 — 수동 확인 필요";

    if (vendor && hasDirectContact) {
      contactable = true;
      contactSource = "ECOUNT 거래처";
      contactSummary = `ECOUNT(${vendor.ecountVendorCode}) · ${[phone, email].filter(Boolean).join(" / ")}`;
    } else if (vendor && !hasDirectContact) {
      contactable = false;
      contactSource = "연락처 미등록";
      contactSummary = `ECOUNT(${vendor.ecountVendorCode}) 등록됨 — 전화·이메일 미등록 (ECOUNT 원본 확인 필요)`;
    } else if (b.customerCode) {
      contactable = false;
      contactSource = "ECOUNT 미매칭";
      contactSummary = `거래처코드(${b.customerCode})가 마스터에 없음`;
    }

    return {
      customerCode: b.customerCode,
      customerName: [...b.customerNames][0] ?? "",
      customerNameAliases: [...b.customerNames],
      unit: b.unit,
      shipmentLineCount: b.shipmentLineCount,
      shippedQty: Number(b.shippedQty.toFixed(3)),
      confirmed: b.allConfirmed,
      contactable,
      contactSource,
      contactSummary,
      sourceLines: b.sourceLines,
    };
  });

  targets.sort((a, b) => b.shippedQty - a.shippedQty);

  // P2-4: 출하 0건은 null, 미확정이 1건이라도 있으면 내림 + 상한 99.99% (절대 100% 과대표시 금지)
  let traceCompletenessPct: number | null;
  if (totalShippedQty <= 0) {
    traceCompletenessPct = null;
  } else if (unconfirmedLineCount > 0 || confirmedShippedQty < totalShippedQty) {
    const floored = Math.floor((confirmedShippedQty / totalShippedQty) * 10000) / 100;
    traceCompletenessPct = Math.min(99.99, Math.max(0, floored));
  } else {
    traceCompletenessPct = 100;
  }

  return {
    totalShippedQty: Number(totalShippedQty.toFixed(3)),
    confirmedShippedQty: Number(confirmedShippedQty.toFixed(3)),
    traceCompletenessPct,
    unconfirmedLineCount,
    totalCustomerCount: targets.length,
    contactableCustomerCount: targets.filter((t) => t.contactable).length,
    scopeLimitations: [...RECALL_SCOPE_LIMITATIONS],
    targets,
  };
}
