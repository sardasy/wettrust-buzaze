export interface MrpLineSourceView {
  finishedItemCode: string;
  finishedItemName: string | null;
  finishedItemSpec: string | null;
  orderNo: string;
  orderQty: number;
  grossQty: string;
  poLineStatus?: string;
}

export interface MrpLineView {
  id: string;
  materialItemCode: string;
  materialItemName: string | null;
  manufacturerId: string;
  grossOpen: string;
  projectedStock: string;
  openPurchase: string;
  netRequirement: string;
  sejongUsableQty?: string;
  transferSuggestedQty?: string;
  suggestedQty: string;
  excessQty?: string;
  excessPlanned?: boolean;
  needDate: string | null;
  orderByDate: string | null;
  urgent: boolean;
  /** 발주 단위와 품목 기본 단가. 단가가 null이면 발주 전에 입력해야 합니다. */
  purchaseUnit?: string | null;
  defaultUnitPrice?: number | null;
  vendorId: string | null;
  vendorName: string | null;
  adoptedPo: { id: string; poNumber: string } | null;
  sources: MrpLineSourceView[];
}

export interface MrpFilterState {
  search: string;
  manufacturerId: string; // "" = ALL
  vendorFilter: string; // "" = ALL, "__UNASSIGNED__" = no vendor, or vendorId
  adoptionFilter: "ALL" | "PENDING" | "ADOPTED" | "NO_SUGGESTION";
}

export type MrpUrgencyTier = "OVERDUE" | "DEADLINE_PASSED" | "IMMINENT" | "NORMAL" | "NONE";

export interface MrpUrgencyInfo {
  tier: MrpUrgencyTier;
  label: string;
  badgeClass: string;
  recommendedLeadDays: number;
}

export interface MrpOrderGroup {
  groupKey: string;
  orderNo: string;
  isShared: boolean;
  allCompleted: boolean;
  finishedSummary: string;
  lines: MrpLineView[];
  actionableCount: number;
  adoptedCount: number;
  pendingCount: number;
  transferCount: number;
  conversionPct: number;
  totalSuggestedQty: number;
}

export interface MrpGroupedResult {
  orderGroups: MrpOrderGroup[];
  unassignedVendorLines: MrpLineView[];
  bulkLines: MrpLineView[];
  totalActionable: number;
  totalAdopted: number;
  overallConversionPct: number;
}

export function isBulkContentMaterial(line: Pick<MrpLineView, "materialItemCode" | "materialItemName">): boolean {
  const code = line.materialItemCode.toUpperCase();
  const name = line.materialItemName ?? "";
  return code.startsWith("BLK-") || name.includes("내용물") || name.includes("벌크");
}

export function getRecommendedLeadTimeDays(materialItemCode: string): number {
  const c = materialItemCode.toUpperCase();
  if (c.startsWith("STK-") || c.startsWith("RBL-") || c.startsWith("LBL-") || c.startsWith("MAN-")) return 5;
  if (c.startsWith("SBX-") || c.startsWith("IBX-") || c.startsWith("OBX-")) return 7;
  if (c.startsWith("PKG-")) return 10;
  if (c.startsWith("APP-") || c === "WT0001" || c === "WT0002") return 14;
  return 10;
}

function diffIsoDays(targetIso: string, baseIso: string): number | null {
  const t = Date.parse(`${targetIso}T00:00:00Z`);
  const b = Date.parse(`${baseIso}T00:00:00Z`);
  if (Number.isNaN(t) || Number.isNaN(b)) return null;
  return Math.round((t - b) / (24 * 60 * 60 * 1000));
}

export function classifyMrpUrgency(
  line: Pick<MrpLineView, "materialItemCode" | "suggestedQty" | "transferSuggestedQty" | "needDate" | "orderByDate">,
  todayIso: string
): MrpUrgencyInfo {
  const recommendedLeadDays = getRecommendedLeadTimeDays(line.materialItemCode);
  const hasAction = Number(line.suggestedQty) > 0 || Number(line.transferSuggestedQty ?? 0) > 0;
  if (!hasAction || !line.needDate) {
    return { tier: "NONE", label: "", badgeClass: "", recommendedLeadDays };
  }

  const needDiff = diffIsoDays(line.needDate, todayIso);
  if (needDiff !== null && needDiff < 0) {
    return {
      tier: "OVERDUE",
      label: `납기경과 D+${Math.abs(needDiff)}`,
      badgeClass: "bg-rose-100 text-rose-700",
      recommendedLeadDays,
    };
  }

  // Compute effective deadline using realistic stage lead time (not hardcoded 14d)
  const needMs = Date.parse(`${line.needDate}T00:00:00Z`);
  const realisticDeadlineIso = Number.isNaN(needMs)
    ? line.orderByDate
    : new Date(needMs - recommendedLeadDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  const deadlineDiff = realisticDeadlineIso ? diffIsoDays(realisticDeadlineIso, todayIso) : null;
  if (deadlineDiff !== null && deadlineDiff < 0) {
    return {
      tier: "DEADLINE_PASSED",
      label: `발주지연 D+${Math.abs(deadlineDiff)}`,
      badgeClass: "bg-rose-100 text-rose-700",
      recommendedLeadDays,
    };
  }
  if (deadlineDiff !== null && deadlineDiff <= 3) {
    return {
      tier: "IMMINENT",
      label: deadlineDiff === 0 ? "오늘 마감" : `마감임박 D-${deadlineDiff}`,
      badgeClass: "bg-amber-100 text-amber-800",
      recommendedLeadDays,
    };
  }
  return {
    tier: "NORMAL",
    label: deadlineDiff !== null ? `여유 D-${deadlineDiff}` : "정상",
    badgeClass: "bg-emerald-50 text-emerald-700",
    recommendedLeadDays,
  };
}

export function filterMrpLines(
  lines: MrpLineView[],
  filters: MrpFilterState,
  vendorPick: Record<string, string>
): MrpLineView[] {
  const q = filters.search.trim().toLowerCase();
  return lines.filter((l) => {
    if (filters.manufacturerId && l.manufacturerId !== filters.manufacturerId) return false;

    const effectiveVendor = vendorPick[l.materialItemCode] ?? l.vendorId ?? "";
    if (filters.vendorFilter === "__UNASSIGNED__") {
      if (effectiveVendor) return false;
    } else if (filters.vendorFilter && effectiveVendor !== filters.vendorFilter) {
      return false;
    }

    const sug = Number(l.suggestedQty);
    if (filters.adoptionFilter === "PENDING" && !(sug > 0 && !l.adoptedPo)) return false;
    if (filters.adoptionFilter === "ADOPTED" && !l.adoptedPo) return false;
    if (filters.adoptionFilter === "NO_SUGGESTION" && sug > 0) return false;

    if (q) {
      const hay = [
        l.materialItemCode,
        l.materialItemName ?? "",
        l.vendorName ?? "",
        l.adoptedPo?.poNumber ?? "",
        ...l.sources.flatMap((s) => [s.orderNo, s.finishedItemCode, s.finishedItemName ?? ""]),
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function groupMrpLinesByOrder(
  lines: MrpLineView[],
  vendorPick: Record<string, string>
): MrpGroupedResult {
  const bulkLines: MrpLineView[] = [];
  const subMaterialLines: MrpLineView[] = [];

  for (const l of lines) {
    if (isBulkContentMaterial(l)) bulkLines.push(l);
    else subMaterialLines.push(l);
  }

  const unassignedVendorLines = subMaterialLines.filter(
    (l) => Number(l.suggestedQty) > 0 && !l.adoptedPo && !(vendorPick[l.materialItemCode] ?? l.vendorId)
  );

  const buckets = new Map<string, MrpLineView[]>();
  for (const l of subMaterialLines) {
    const distinctOrders = [...new Set(l.sources.map((s) => s.orderNo).filter(Boolean))];
    let key: string;
    if (distinctOrders.length === 1) {
      key = distinctOrders[0];
    } else if (distinctOrders.length > 1) {
      key = "__SHARED__";
    } else {
      key = "__UNLINKED__";
    }
    const arr = buckets.get(key) ?? [];
    arr.push(l);
    buckets.set(key, arr);
  }

  const orderGroups: MrpOrderGroup[] = [];
  for (const [key, groupLines] of buckets.entries()) {
    const isShared = key === "__SHARED__";
    const actionableCount = groupLines.filter((l) => Number(l.suggestedQty) > 0).length;
    const adoptedCount = groupLines.filter((l) => Boolean(l.adoptedPo)).length;
    const pendingCount = groupLines.filter((l) => Number(l.suggestedQty) > 0 && !l.adoptedPo).length;
    const transferCount = groupLines.filter((l) => Number(l.transferSuggestedQty ?? 0) > 0).length;
    const totalSuggestedQty = groupLines.reduce((s, l) => s + Number(l.suggestedQty), 0);
    const conversionPct =
      actionableCount > 0 ? Math.round((adoptedCount / actionableCount) * 100) : adoptedCount > 0 ? 100 : 0;

    const fgSet = new Set<string>();
    for (const l of groupLines) {
      for (const src of l.sources) {
        fgSet.add(src.finishedItemName ?? src.finishedItemCode);
      }
    }
    const fgArr = [...fgSet];
    const finishedSummary =
      fgArr.length === 0
        ? "-"
        : fgArr.length <= 2
          ? fgArr.join(" · ")
          : `${fgArr.slice(0, 2).join(" · ")} 외 ${fgArr.length - 2}종`;

    const allCompleted =
      groupLines.length > 0 &&
      groupLines.every(
        (l) => l.sources.length > 0 && l.sources.every((s) => s.poLineStatus === "COMPLETED")
      );

    orderGroups.push({
      groupKey: key,
      orderNo: isShared ? "공용 자재 (복수 생산발주 합산)" : key === "__UNLINKED__" ? "발주 미연결 자재" : key,
      isShared,
      allCompleted,
      finishedSummary,
      lines: groupLines,
      actionableCount,
      adoptedCount,
      pendingCount,
      transferCount,
      conversionPct,
      totalSuggestedQty,
    });
  }

  // Sort: individual production orders first (alphabetical), then __SHARED__, then __UNLINKED__
  orderGroups.sort((a, b) => {
    const rank = (k: string) => (k === "__SHARED__" ? 1 : k === "__UNLINKED__" ? 2 : 0);
    const rDiff = rank(a.groupKey) - rank(b.groupKey);
    if (rDiff !== 0) return rDiff;
    return a.orderNo.localeCompare(b.orderNo);
  });

  const totalActionable = subMaterialLines.filter((l) => Number(l.suggestedQty) > 0).length;
  const totalAdopted = subMaterialLines.filter((l) => Boolean(l.adoptedPo)).length;
  const overallConversionPct = totalActionable > 0 ? Math.round((totalAdopted / totalActionable) * 100) : 0;

  return {
    orderGroups,
    unassignedVendorLines,
    bulkLines,
    totalActionable,
    totalAdopted,
    overallConversionPct,
  };
}
