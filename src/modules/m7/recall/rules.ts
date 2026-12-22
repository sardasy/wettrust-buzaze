import { normalizeLotNo } from "@/modules/m7/release";

/**
 * WP-09: 모의회수(MOCK) · 실제회수(ACTUAL) 순수 계산 규칙 (Prisma/pg import 금지)
 */

export type RecallType = "MOCK" | "ACTUAL";

export const RECALL_SCOPE_LIMITATIONS = [
  "1차 거래처까지만 추적 (도매처 2차 유통 미포함)",
  "SCM 도입 이후 출하 기록만 포함",
  "반품 미반영(수기 대장 참조)",
] as const;

export interface RecallShipmentInput {
  shipmentLineId: string;
  lotId: string | null;
  lotNo: string | null;
  customerCode: string | null;
  customerName: string;
  shippedQty: number;
}

export interface EcountVendorContact {
  ecountVendorCode: string;
  name: string;
  contactPhone: string | null;
  contactEmail: string | null;
}

export interface RecallTargetComputed {
  customerCode: string | null;
  customerName: string;
  customerNameAliases: string[];
  shipmentLineCount: number;
  shippedQty: number;
  confirmed: boolean;
  contactable: boolean;
  contactSource: string;
  contactSummary: string;
}

export interface RecallComputationResult {
  totalShippedQty: number;
  confirmedShippedQty: number;
  traceCompletenessPct: number;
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
      shipmentLineCount: number;
      shippedQty: number;
      allConfirmed: boolean;
    }
  >();

  for (const s of matched) {
    const code = s.customerCode?.trim() || null;
    const lineConfirmed = s.lotId === params.lotId && Boolean(code);
    totalShippedQty += s.shippedQty;
    if (lineConfirmed) {
      confirmedShippedQty += s.shippedQty;
    } else {
      unconfirmedLineCount += 1;
    }

    const key = code
      ? `CODE:${code}`
      : `UNCONFIRMED:${s.customerName.replace(/㈜|\(주\)|주식회사|\s+/g, "").toLowerCase()}`;
    const cur = buckets.get(key) ?? {
      customerCode: code,
      customerNames: new Set<string>(),
      shipmentLineCount: 0,
      shippedQty: 0,
      allConfirmed: true,
    };
    cur.customerNames.add(s.customerName.trim());
    cur.shipmentLineCount += 1;
    cur.shippedQty += s.shippedQty;
    if (!lineConfirmed) cur.allConfirmed = false;
    buckets.set(key, cur);
  }

  const targets: RecallTargetComputed[] = [...buckets.values()].map((b) => {
    const vendor = b.customerCode
      ? params.vendorsByEcountCode.get(b.customerCode)
      : undefined;

    let contactable = false;
    let contactSource = "미등록/연락처 없음";
    let contactSummary = "ECOUNT 거래처코드 미확정 — 수동 확인 필요";

    if (vendor) {
      contactable = true;
      contactSource = "ECOUNT 거래처";
      const contactParts = [vendor.contactPhone, vendor.contactEmail].filter(Boolean);
      contactSummary =
        contactParts.length > 0
          ? `ECOUNT(${vendor.ecountVendorCode}) · ${contactParts.join(" / ")}`
          : `ECOUNT(${vendor.ecountVendorCode}) 등록 — 연락처는 ECOUNT 거래처 원본 참조`;
    } else if (b.customerCode) {
      contactable = false;
      contactSource = "ECOUNT 미매칭";
      contactSummary = `거래처코드(${b.customerCode})가 마스터에 없음`;
    }

    return {
      customerCode: b.customerCode,
      customerName: [...b.customerNames][0] ?? "",
      customerNameAliases: [...b.customerNames],
      shipmentLineCount: b.shipmentLineCount,
      shippedQty: Number(b.shippedQty.toFixed(3)),
      confirmed: b.allConfirmed,
      contactable,
      contactSource,
      contactSummary,
    };
  });

  targets.sort((a, b) => b.shippedQty - a.shippedQty);

  const traceCompletenessPct =
    totalShippedQty > 0
      ? Math.round((confirmedShippedQty / totalShippedQty) * 10000) / 100
      : 100;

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
