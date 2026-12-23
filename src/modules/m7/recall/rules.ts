import { normalizeLotNo } from "@/modules/m7/release";

/**
 * WP-09: 모의회수(MOCK) · 실제회수(ACTUAL) 순수 계산 규칙 (Prisma/pg import 금지)
 * - 단위(unit)별 총량·추적 완료율 산출 (EA + CT 혼산 금지)
 * - 회사 수(totalCustomerCount / contactableCustomerCount)는 확정 customerCode 기준 중복 제거
 * - 원출하 근거에 판정 출처(EXPORT_AT_SHIPMENT vs CURRENT_LOT_DECISION vs NONE)와 시점 구분
 * - 출하 0건 완료율 null, 미확정 1건 이상 시 내림 + 99.99% 상한
 */

export type RecallType = "MOCK" | "ACTUAL";

export type ReleaseDecisionSource =
  | "EXPORT_AT_SHIPMENT"
  | "CURRENT_LOT_DECISION"
  | "NONE";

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
  releaseDecisionSource: ReleaseDecisionSource;
  releaseDecisionDecidedAt: string | null;
  exportedAt: string | null;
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
  releaseDecisionSource: ReleaseDecisionSource;
  releaseDecisionDecidedAt: string | null;
  exportedAt: string | null;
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

export interface RecallUnitSummary {
  unit: string;
  totalShippedQty: number;
  confirmedShippedQty: number;
  traceCompletenessPct: number;
  unconfirmedLineCount: number;
}

export interface RecallComputationResult {
  /** 단일 단위일 때만 합산 총량, 다중 단위는 단위별 unitSummaries 참조 (하위 호환용 첫 단위 또는 0) */
  totalShippedQty: number;
  confirmedShippedQty: number;
  /** 출하 0건이면 null, 다중 단위면 단위별 완료율의 보수적 최솟값 */
  traceCompletenessPct: number | null;
  unitSummaries: RecallUnitSummary[];
  unconfirmedLineCount: number;
  /** 거래처코드 기준 중복 제거된 회사 수 + 미확정 개별 행 수 */
  totalCustomerCount: number;
  contactableCustomerCount: number;
  scopeLimitations: string[];
  targets: RecallTargetComputed[];
}

function calcUnitCompletenessPct(
  confirmedQty: number,
  totalQty: number,
  unconfirmedLines: number
): number {
  if (totalQty <= 0) return 0;
  if (unconfirmedLines > 0 || confirmedQty < totalQty) {
    const floored = Math.floor((confirmedQty / totalQty) * 10000) / 100;
    return Math.min(99.99, Math.max(0, floored));
  }
  return 100;
}

export function computeRecallTargets(params: {
  lotId: string;
  normalizedLotNo: string;
  shipments: RecallShipmentInput[];
  vendorsByEcountCode: Map<string, EcountVendorContact>;
}): RecallComputationResult {
  // Exact normalized LOT match (handles "A  B" vs "A B", rejects "A-10" for "A-1")
  const matched = params.shipments.filter((s) => {
    if (s.lotId === params.lotId) return true;
    if (!s.lotId && s.lotNo && normalizeLotNo(s.lotNo) === params.normalizedLotNo) {
      return true;
    }
    return false;
  });

  let unconfirmedLineCount = 0;

  const unitBuckets = new Map<
    string,
    { totalQty: number; confirmedQty: number; unconfirmedLines: number }
  >();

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

    const ub = unitBuckets.get(unit) ?? {
      totalQty: 0,
      confirmedQty: 0,
      unconfirmedLines: 0,
    };
    ub.totalQty += s.shippedQty;
    if (lineConfirmed) {
      ub.confirmedQty += s.shippedQty;
    } else {
      ub.unconfirmedLines += 1;
      unconfirmedLineCount += 1;
    }
    unitBuckets.set(unit, ub);

    // 거래처코드 확정 행만 (customerCode, unit) 합산; 미확정 행은 이름 합산 금지(원출하 행 단위 분리)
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
      releaseDecisionSource: s.releaseDecisionSource,
      releaseDecisionDecidedAt: s.releaseDecisionDecidedAt,
      exportedAt: s.exportedAt,
      confirmed: lineConfirmed,
      unconfirmedReason: reasons.length > 0 ? reasons.join(", ") : null,
    });
    buckets.set(key, cur);
  }

  const targets: RecallTargetComputed[] = [...buckets.values()].map((b) => {
    const vendor = b.customerCode
      ? params.vendorsByEcountCode.get(b.customerCode)
      : undefined;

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

  const unitSummaries: RecallUnitSummary[] = [...unitBuckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([unit, ub]) => ({
      unit,
      totalShippedQty: Number(ub.totalQty.toFixed(3)),
      confirmedShippedQty: Number(ub.confirmedQty.toFixed(3)),
      traceCompletenessPct: calcUnitCompletenessPct(
        ub.confirmedQty,
        ub.totalQty,
        ub.unconfirmedLines
      ),
      unconfirmedLineCount: ub.unconfirmedLines,
    }));

  // Top-level completeness: null if 0 shipments; single unit exact; multi-unit conservative min
  const traceCompletenessPct =
    unitSummaries.length === 0
      ? null
      : Math.min(...unitSummaries.map((u) => u.traceCompletenessPct));

  // Deduplicate companies by customerCode (so 100 EA + 2 CT for same customerCode = 1 company!)
  const distinctCompanyKeys = new Set<string>();
  const contactableCompanyKeys = new Set<string>();
  for (const t of targets) {
    const companyKey = t.customerCode
      ? `CODE:${t.customerCode}`
      : `UNCONFIRMED:${t.sourceLines[0]?.shipmentLineId ?? t.customerName}`;
    distinctCompanyKeys.add(companyKey);
    if (t.contactable) {
      contactableCompanyKeys.add(companyKey);
    }
  }

  // Only populate scalar totalShippedQty when single unit (or 0); if multi-unit, use unitSummaries
  const singleUnit = unitSummaries.length === 1 ? unitSummaries[0] : null;

  return {
    totalShippedQty: singleUnit ? singleUnit.totalShippedQty : 0,
    confirmedShippedQty: singleUnit ? singleUnit.confirmedShippedQty : 0,
    traceCompletenessPct,
    unitSummaries,
    unconfirmedLineCount,
    totalCustomerCount: distinctCompanyKeys.size,
    contactableCustomerCount: contactableCompanyKeys.size,
    scopeLimitations: [...RECALL_SCOPE_LIMITATIONS],
    targets,
  };
}

/**
 * 미리보기와 저장 시점의 원출하 근거가 100% 동일한지 판별하기 위한 정규화 직렬화 문자열
 */
export function buildRecallPreviewCanonicalString(
  computed: RecallComputationResult
): string {
  const allSources = computed.targets
    .flatMap((t) => t.sourceLines)
    .sort((a, b) => a.shipmentLineId.localeCompare(b.shipmentLineId));

  return allSources
    .map(
      (s) =>
        `${s.shipmentLineId}|${s.shipDate}|${s.qty}|${s.unit}|${s.customerCode ?? ""}|${s.lotId ?? ""}|${s.releaseDecisionId ?? ""}|${s.releaseDecisionSource}`
    )
    .join("\n");
}
