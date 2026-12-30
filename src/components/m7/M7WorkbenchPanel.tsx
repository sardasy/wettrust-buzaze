"use client";

import React, { useCallback, useEffect, useState } from "react";
import { NoMaterialStockConfirm } from "./NoMaterialStockConfirm";
import { MrpResultPanel } from "./MrpResultPanel";
import { SejongStockRemapPanel } from "./SejongStockRemapPanel";
import { ProductionLineTraceModal } from "./ProductionLineTraceModal";
import {
  AlertTriangle,
  Boxes,
  CheckCircle2,
  Database,
  Download,
  FileSpreadsheet,
  FileText,
  ListChecks,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShoppingCart,
  Trash2,
  Upload,
  Warehouse,
  X,
} from "lucide-react";
import { addDays, kstDate, kstDateTime } from "@/modules/m7/shared/time";

interface RequirementPreviewProduct {
  finishedItemCode: string;
  finishedItemName: string | null;
  finishedItemSpec: string | null;
  orderQty: number;
  exact: boolean;
  baseQty: number | null;
  errors: { code: string; materialItemCode: string; message: string }[];
  warnings: string[];
  lines: {
    bomLineNo: string;
    materialItemCode: string;
    materialItemName: string | null;
    materialItemSpec: string | null;
    stage: string;
    procurementType: string | null;
    qty: string;
    unit: string;
    tracked: boolean;
  }[];
}

interface RequirementPreview {
  title: string;
  manufacturerName: string | null;
  products: RequirementPreviewProduct[];
  materials: {
    materialItemCode: string;
    materialItemName: string | null;
    materialItemSpec: string | null;
    unit: string;
    qty: number;
    sources: { finishedItemCode: string; qty: number }[];
  }[];
}

interface ParsedPoDraftLine {
  lineNo: number;
  rawName: string;
  spec: string;
  pcs: number | null;
  ea: number | null;
  orderQty: number;
  ct: number | null;
  needsQtyReview: boolean;
  qtyWarning: string | null;
  finishedItemCode: string;
  finishedItemName: string;
  finishedItemSpec: string;
  matched: boolean;
  matchReason: string;
  bomStatus: "EFFECTIVE" | "PENDING" | "NONE";
  hasBom: boolean;
}

interface ParsedPoDraft {
  fileName: string;
  orderNo: string;
  customerName: string;
  businessNo: string;
  orderDate: string;
  dueDate: string;
  deliveryLocation: string;
  note: string;
  warnings: string[];
  partialParseBlocked?: boolean;
  lines: ParsedPoDraftLine[];
}

interface BomApplicationPreview {
  token: string;
  targets: Array<{
    id: string;
    finishedItemCode: string;
    finishedItemName: string;
    versionNo: number;
    currentVersionNo: number | null;
    status: string;
    eligible: boolean;
    issues: Array<{ ruleCode: string; severity: string; message: string; rowNumber?: number }>;
  }>;
}

interface M7Overview {
  manufacturers: {
    id: string;
    code: string;
    name: string;
    kind: string;
    ecountWarehouseCode: string;
    ruleSets: { id: string; versionNo: number; defaultType: string | null; _count: { rules: number } }[];
  }[];
  approverAssignment: {
    scope: string;
    approverId: string;
    deputyId: string | null;
    reviewerId: string | null;
  } | null;
  catalogSummary: {
    finishedCount: number;
    materialCount: number;
  };
  finishedItems: { id: string; ecountCode: string | null; name: string; spec: string | null }[];
  vendors: { id: string; name: string }[];
  latestStock: { id: string; asOf: string; rowCount: number; importedBy: string; warehouses: { name: string; asOf: string | null }[] } | null;
  bomVersions: {
    id: string;
    finishedItemCode: string;
    finishedItemName: string | null;
    finishedItemSpec: string | null;
    versionNo: number;
    status: string;
    baseQty: number;
    effectiveFrom: string | null;
    sourceDoc: string;
    createdBy: string;
    createdAt: string;
    decidedAt: string | null;
    appliedBy: string | null;
    effectiveAt: string | null;
    lineCount: number;
    lines: {
      lineNo: string;
      stage: string;
      materialItemCode: string;
      materialItemName: string | null;
      materialItemSpec: string | null;
      qtyPerBase: string;
      unit: string;
      lossRatePct: string;
    }[];
  }[];
  uploadBatches: {
    id: string;
    fileName: string;
    status: string;
    uploadedBy: string;
    uploadedAt: string;
    rowCount: number;
    issueCount: number;
    versionCount: number;
  }[];
  productionOrders: {
    id: string;
    orderNo: string;
    orderedOn: string;
    createdBy: string;
    manufacturer: { id: string; code: string; name: string; ecountWarehouseCode: string };
    customerOrder?: { id: string; orderNo: string; customerName: string } | null;
    lines: {
      id: string;
      lineNo: number;
      finishedItemCode: string;
      finishedItemName: string | null;
      finishedItemSpec: string | null;
      orderQty: number;
      completedQty: number;
      dueDate: string;
      status: string;
      confirmedAt: string | null;
      confirmedBy: string | null;
      activeSnapshotId: string | null;
      activeSnapshotLineCount: number;
      completions: {
        id: string;
        seq: number;
        qty: number;
        cumulativeQty: number;
        completedOn: string;
        sourceKey: string;
        lotNo: string | null;
        reversalOfId?: string | null;
        enteredBy: string;
      }[];
    }[];
  }[];
  latestMrpRun: {
    id: string;
    runAt: string;
    runBy: string;
    inputHash: string;
    resultHash: string;
    lines: {
      id: string;
      materialItemCode: string;
      materialItemName: string | null;
      materialItemSpec: string | null;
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
      purchaseUnit?: string | null;
      defaultUnitPrice?: number | null;
      vendorId: string | null;
      vendorName: string | null;
      adoptedPo: { id: string; poNumber: string } | null;
      sources: {
        finishedItemCode: string;
        finishedItemName: string | null;
        finishedItemSpec: string | null;
        orderNo: string;
        orderQty: number;
        grossQty: string;
      }[];
    }[];
  } | null;
  openPurchases: {
    materialItemCode: string;
    manufacturerId: string;
    openQty: string;
    expectedDate: string;
  }[];
  postings: {
    id: string;
    completionId: string;
    materialItemCode: string;
    materialItemName: string | null;
    warehouseCode: string;
    qty: string;
    unit: string;
    postingDate: string;
    status: string;
    exportBatchId: string | null;
  }[];
  pendingPostingCount: number;
  interruptedExportCount: number;
  exportBatches: {
    id: string;
    fileSha256: string;
    downloadAvailable: boolean;
    rowCount: number;
    createdBy: string;
    createdAt: string;
    confirmedAt: string | null;
    confirmedBy: string | null;
  }[];
  issues: {
    id: string;
    kind: string;
    materialItemCode: string;
    materialItemName: string | null;
    warehouseCode: string;
    expectedQty: string | null;
    actualQty: string | null;
    diffQty: string | null;
    status: string;
    openedAt: string;
  }[];
}

type SubTab = "bom" | "mrp" | "deductions";

const STATUS_BADGE: Record<string, string> = {
  DRAFT: "bg-slate-100 text-slate-700",
  APPROVED: "bg-sky-100 text-sky-800",
  EFFECTIVE: "bg-emerald-100 text-emerald-800",
  SUPERSEDED: "bg-slate-100 text-slate-500",
  REJECTED: "bg-rose-100 text-rose-800",
  DISCARDED: "bg-slate-100 text-slate-400",
  CONFIRMED: "bg-indigo-100 text-indigo-800",
  IN_PRODUCTION: "bg-amber-100 text-amber-800",
  COMPLETED: "bg-emerald-100 text-emerald-800",
  PENDING_EXPORT: "bg-amber-100 text-amber-800",
  EXPORTED: "bg-sky-100 text-sky-800",
  CONFIRMED_IN_ECOUNT: "bg-emerald-100 text-emerald-800",
  OPEN: "bg-rose-100 text-rose-800",
  RESOLVED: "bg-emerald-100 text-emerald-800",
};

const STATUS_LABEL: Record<string, string> = {
  DRAFT: "초안",
  APPROVED: "승인됨",
  EFFECTIVE: "적용중",
  SUPERSEDED: "대체됨",
  REJECTED: "반려",
  DISCARDED: "폐기",
  CONFIRMED: "확정",
  IN_PRODUCTION: "생산중",
  COMPLETED: "완료",
  PENDING_EXPORT: "차감 대기",
  EXPORTED: "엑셀 내보냄",
  CONFIRMED_IN_ECOUNT: "반영 완료",
  OPEN: "미해결",
  RESOLVED: "해결됨",
};

const STAGE_LABEL: Record<string, string> = {
  CONTENT: "내용물",
  PRIMARY: "1차 용기",
  POUCH: "2차 개별포장지",
  UNIT_BOX: "3차 단상자",
  INNER_BOX: "4차 인박스",
  OUTER_BOX: "5차 아웃박스",
  SHIPPING_UNIT: "출고 단위포장",
};

type CountryKey = "ALL" | "JP" | "CN" | "TW" | "VN" | "ID" | "HK" | "GLB" | "KR";
type BrandKey = "ALL" | "INCLEAR" | "RAINBOW" | "PRO" | "GOLD" | "INNERGARM" | "OTHER";

const COUNTRY_LABEL: Record<CountryKey, string> = {
  ALL: "전체",
  JP: "일본",
  CN: "중국",
  TW: "대만",
  VN: "베트남",
  ID: "인도네시아",
  HK: "홍콩",
  GLB: "글로벌",
  KR: "국내",
};

const BRAND_LABEL: Record<BrandKey, string> = {
  ALL: "전체 브랜드",
  INCLEAR: "인클리어",
  RAINBOW: "레인보우23",
  PRO: "PRO",
  GOLD: "GOLD",
  INNERGARM: "이너감·아웃클리어",
  OTHER: "기타",
};

function inferCountry(code: string, name?: string | null, sourceDoc?: string | null): Exclude<CountryKey, "ALL"> {
  const c = (code || "").toUpperCase();
  const text = `${name ?? ""} ${sourceDoc ?? ""}`;
  if (/^[MGC]JP/.test(c) || /일본|알프레샤/i.test(text)) return "JP";
  if (/^[MGC]CN/.test(c) || /중국|쯔텅-?중국|보세/i.test(text)) return "CN";
  if (/^[MGC]TW/.test(c) || /대만/i.test(text)) return "TW";
  if (/^[MGC]VN/.test(c) || /베트남/i.test(text)) return "VN";
  if (/^[MGC]IN/.test(c) || /인도네시아/i.test(text)) return "ID";
  if (/^[MGC]HK/.test(c) || /홍콩|_HK\b/i.test(text)) return "HK";
  if (/^[MGC]KR/.test(c) || /국내|WTK/i.test(text)) return "KR";
  return "GLB";
}

function inferBrand(code: string, name?: string | null): Exclude<BrandKey, "ALL"> {
  const c = (code || "").toUpperCase();
  const n = (name ?? "").toUpperCase();
  if (n.includes("INCLEAR") || n.includes("인클리어") || /^[MGC](JP|CN|TW|VN|IN|US)I(?!E|F|M|R|C)/.test(c)) return "INCLEAR";
  if (n.includes("RAINBOW") || n.includes("레인보우") || /^[MGC](JP|CN|TW|MN)R/.test(c)) return "RAINBOW";
  if (/\bPRO\b|PRO-H|프로/.test(n) || /^[MGC](JP|CN|TW)P/.test(c) || /^CKRPH/.test(c)) return "PRO";
  if (/\bGOLD\b|골드/.test(n) || /^[MGC](JP|CN|TW)G/.test(c) || /^CKRG/.test(c)) return "GOLD";
  if (/INNER|OUT CLEAR|OUTCLEAR|아웃클리어|이너감|꽃샘|KKOTSAEM|PHEMME|M\.D\.|티트리|미스트|폼워시|티슈/.test(n) || /^GJPNA/.test(c)) return "INNERGARM";
  return "OTHER";
}

interface Props {
  onNotify: (msg: { type: "ok" | "err"; text: string } | null) => void;
  defaultSubTab?: SubTab;
  visibleSubTabs?: SubTab[];
}

export function M7WorkbenchPanel({ onNotify, defaultSubTab = "bom", visibleSubTabs }: Props) {
  const [data, setData] = useState<M7Overview | null>(null);
  const [loading, setLoading] = useState(false);
  const [traceLineId, setTraceLineId] = useState<string | null>(null);
  const [subTab, setSubTab] = useState<SubTab>(defaultSubTab);
  const [actorId, setActorId] = useState<string | null>(null);
  const [bomApplication, setBomApplication] = useState<BomApplicationPreview | null>(null);
  const [bomUploadResult, setBomUploadResult] = useState<{ batchId: string; issueCount: number } | null>(null);
  const [expandedBomId, setExpandedBomId] = useState<string | null>(null);

  useEffect(() => {
    setSubTab(defaultSubTab);
  }, [defaultSubTab]);

  // Country / Brand / Status filters & Search
  const [countryFilter, setCountryFilter] = useState<CountryKey>("ALL");
  const [brandFilter, setBrandFilter] = useState<BrandKey>("ALL");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [searchQuery, setSearchQuery] = useState<string>("");

  // New production order form
  const [poNo, setPoNo] = useState(`PROD-${kstDate(new Date()).replace(/-/g, "")}-01`);
  const [mfrId, setMfrId] = useState("");
  const [fgCode, setFgCode] = useState("");
  const [orderQty, setOrderQty] = useState("1000");
  const [orderedOn, setOrderedOn] = useState(() => kstDate(new Date()));
  const [dueDate, setDueDate] = useState(() => {
    return addDays(kstDate(new Date()), 21);
  });
  const [pdfDraft, setPdfDraft] = useState<ParsedPoDraft | null>(null);

  // Inline completion inputs by lineId
  const kstTodayIso = () => kstDate(new Date());

  const getCorrectableCompletions = (
    completions: NonNullable<M7Overview["productionOrders"][number]["lines"][number]["completions"]>
  ) => {
    const reversedIds = new Set(
      completions.map((c) => c.reversalOfId).filter((x): x is string => Boolean(x))
    );
    return completions.filter(
      (c) => c.qty > 0 && !c.reversalOfId && !reversedIds.has(c.id)
    );
  };

  const [compQtyMap, setCompQtyMap] = useState<Record<string, string>>({});
  const [compLotMap, setCompLotMap] = useState<Record<string, string>>({});
  const [corrTarget, setCorrTarget] = useState<{
    lineId: string;
    completionId: string;
    origQty: number;
    lotNo: string | null;
    qty: string;
    date: string;
    error: string | null;
    candidates: { id: string; seq: number; qty: number; completedOn: string; lotNo: string | null }[];
  } | null>(null);

  // BOM 소요량 미리보기 / 현재고 업로드 / MRP → 부자재 발주 전환
  const [preview, setPreview] = useState<RequirementPreview | null>(null);
  const [stockWarehouse, setStockWarehouse] = useState("");
  const [stockUploadReport, setStockUploadReport] = useState<{
    fileName: string;
    duplicate: boolean;
    importedRows: number;
    olderWarehouses: string[];
    pendingDeductionCount: number;
    carriedRows: number;
    warehouses: string[];
    unmappedWarehouseColumns: string[];
    omittedCount: number;
    omittedRows: { rowNumber: number; itemCode: string; reason: string }[];
  } | null>(null);
  // 부자재가 없는 재고 파일은 사용자가 확인해야 반영합니다(ADR-006).
  const [stockConfirm, setStockConfirm] = useState<{ file: File; warehouseCode: string; message: string } | null>(null);
  const [pendingCompletionWarn, setPendingCompletionWarn] = useState<{
    lineId: string;
    manufacturerName: string;
    qty: number;
    lotNo: string;
    unreceivedItems: { materialItemId: string; openPurchase: number }[];
  } | null>(null);
  const [mrpSelected, setMrpSelected] = useState<Set<string>>(() => new Set());
  const [mrpNotice, setMrpNotice] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [vendorPick, setVendorPick] = useState<Record<string, string>>({});
  // 기본 단가가 없는 자재의 단가(자재 코드별)와 업체에 요청할 납기
  const [pricePick, setPricePick] = useState<Record<string, string>>({});
  const [deliveryDate, setDeliveryDate] = useState("");
  const [pendingBomTransition, setPendingBomTransition] = useState<{
    file: File;
    impacts: {
      finishedItemCode: string;
      materialItemCode: string;
      remainingQty: number;
      byWarehouse: { warehouseCode: string; qty: number }[];
    }[];
    mode: "EXHAUST_OLD_FIRST" | "IMMEDIATE_SWITCH" | "DISPOSE_OLD";
  } | null>(null);

  const loadOverview = useCallback(async () => {
    const res = await fetch("/api/m7/overview", { cache: "no-store" });
    if (!res.ok) return;
    const json = (await res.json()) as M7Overview;
    setData(json);
    setMfrId((current) => current || json.manufacturers[0]?.id || "");
    const effectiveFg = json.bomVersions.find((v) => v.status === "EFFECTIVE")?.finishedItemCode;
    setFgCode((current) => current || effectiveFg || json.finishedItems[0]?.ecountCode || "");
  }, []);

  useEffect(() => {
    let active = true;
    async function loadSession() {
      const response = await fetch("/api/m7/auth/session", { cache: "no-store" });
      if (!response.ok || !active) return;
      const session = await response.json();
      if (session.authenticated) {
        if (active) setActorId(session.userId);
      } else if (session.demoLoginEnabled && active) {
        const demo = await fetch("/api/m7/auth/session", { method: "POST" });
        if (demo.ok) {
          const login = await demo.json();
          if (active) setActorId(login.userId);
        }
      }
    }
    void loadSession().catch(() => {});
    return () => { active = false; };
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const m7Headers = (extra?: Record<string, string>) => ({
    ...(extra ?? {}),
  });

  const handleBootstrap = async () => {
    setLoading(true);
    onNotify(null);
    try {
      const res = await fetch("/api/m7/master/bootstrap", {
        method: "POST",
        headers: m7Headers(),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "초기화 실패");
      onNotify({
        type: "ok",
        text: `M7 기준정보 초기화 완료 — 제조소 ${json.summary.manufacturersUpserted}곳, ECOUNT 품목 ${json.summary.itemsUpserted}건 반영`,
      });
      await loadOverview();
    } catch (e) {
      onNotify({ type: "err", text: e instanceof Error ? e.message : "초기화 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handleBomUpload = async (
    file: File | undefined,
    transitionMode?: "EXHAUST_OLD_FIRST" | "IMMEDIATE_SWITCH" | "DISPOSE_OLD"
  ) => {
    if (!file) return;
    setLoading(true);
    onNotify(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      if (transitionMode) fd.append("transitionMode", transitionMode);
      const res = await fetch("/api/m7/bom/upload", {
        method: "POST",
        headers: m7Headers(),
        body: fd,
      });
      const json = await res.json();
      if (res.status === 409 && json.code === "BOM_TRANSITION_REQUIRED") {
        setPendingBomTransition({
          file,
          impacts: json.impacts ?? [],
          mode: "EXHAUST_OLD_FIRST",
        });
        onNotify({
          type: "err",
          text: json.message || "구자재 잔량이 남아 있어 전환 방식을 선택해야 BOM을 적용할 수 있습니다.",
        });
        return;
      }
      if (!res.ok) throw new Error(json.message || "BOM 업로드 실패");
      setPendingBomTransition(null);
      setBomUploadResult(json);
      setBomApplication(null);
      onNotify({
        type: json.status === "REJECTED" ? "err" : "ok",
        text: json.status === "REJECTED"
          ? "BOM 검증을 통과하지 못해 적용이 중단되었습니다."
          : json.reused ? "이미 처리한 BOM 파일입니다."
          : `BOM 업로드 완료 · 즉시 적용 ${json.appliedVersionIds?.length ?? 0}건`,
      });
      await loadOverview();
    } catch (e) {
      onNotify({ type: "err", text: e instanceof Error ? e.message : "BOM 업로드 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handleReviewBoms = async () => {
    setLoading(true);
    onNotify(null);
    try {
      const res = await fetch("/api/m7/bom/activate", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "BOM 검증 결과를 불러올 수 없습니다.");
      setBomApplication(json);
    } catch (e) {
      onNotify({ type: "err", text: e instanceof Error ? e.message : "BOM 미리보기 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handleApplyReviewedBoms = async () => {
    if (!bomApplication?.targets.some((target) => target.eligible)) return;
    setLoading(true);
    onNotify(null);
    try {
      const res = await fetch("/api/m7/bom/activate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: bomApplication.token }),
      });
      const json = await res.json();
      if (!res.ok) {
        if (res.status === 409) setBomApplication(null);
        throw new Error(json.message || "BOM 일괄 적용에 실패했습니다.");
      }
      setBomApplication(null);
      onNotify({ type: "ok", text: `기존 BOM ${json.activatedCount}건을 적용했습니다.` });
      await loadOverview();
    } catch (e) {
      onNotify({ type: "err", text: e instanceof Error ? e.message : "BOM 일괄 적용 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handleParsePoPdf = async (file: File | undefined) => {
    if (!file) return;
    setLoading(true);
    onNotify(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/m7/production-orders/parse-pdf", {
        method: "POST",
        headers: m7Headers(),
        body: fd,
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "발주요청서 PDF 파싱 실패");

      // P-3: Also register the uploaded PDF into the unified intake queue so it never bypasses document storage or duplicate tracking
      const qFd = new FormData();
      qFd.append("file", file);
      qFd.append("sourceType", "DIRECT_UPLOAD");
      void fetch("/api/m7/intake-queue", { method: "POST", headers: m7Headers(), body: qFd }).catch(() => {});

      const parsed = json as ParsedPoDraft;
      if (parsed.orderNo) setPoNo(parsed.orderNo);
      if (parsed.orderDate) setOrderedOn(parsed.orderDate);
      if (parsed.dueDate) setDueDate(parsed.dueDate);

      if (parsed.lines.length === 0) {
        setPdfDraft(null);
        onNotify({
          type: "err",
          text:
            parsed.warnings?.[0] ||
            `발주요청서 PDF(${file.name})에서 품목 행을 찾지 못했습니다. 스캔 이미지 PDF이거나 지원되지 않는 표 형식입니다.`,
        });
        return;
      }

      setPdfDraft(parsed);
      if (parsed.lines[0].finishedItemCode) setFgCode(parsed.lines[0].finishedItemCode);
      if (parsed.lines[0].orderQty > 0) setOrderQty(String(parsed.lines[0].orderQty));

      const matchedCount = parsed.lines.filter((l) => l.matched).length;
      const qtyReviewCount = parsed.lines.filter((l) => l.needsQtyReview || l.orderQty <= 0).length;
      onNotify({
        type: qtyReviewCount > 0 ? "err" : "ok",
        text:
          qtyReviewCount > 0
            ? `발주요청서 PDF 추출 완료 (${parsed.orderNo || file.name}) — ${qtyReviewCount}건의 EA 수량 확인이 필요합니다(PCS 자동 대입 안 함). 확인 후 등록하세요.`
            : `발주요청서 PDF 자동 추출 완료 (${parsed.orderNo || file.name}) — ${parsed.lines.length}개 품목 중 ${matchedCount}건 품번 자동 매칭됨. 확인 후 일괄 등록하세요.`,
      });
    } catch (err) {
      onNotify({ type: "err", text: err instanceof Error ? err.message : "PDF 파싱 오류" });
    } finally {
      setLoading(false);
    }
  };

  const pdfCannotSubmit = Boolean(pdfDraft && (
    pdfDraft.partialParseBlocked || pdfDraft.lines.length === 0 ||
    pdfDraft.lines.some((line) => !line.finishedItemCode.trim() || !Number.isInteger(line.orderQty) ||
      line.orderQty <= 0 || line.needsQtyReview)
  ));

  const handleCreateProdOrder = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pdfCannotSubmit || loading) return;
    const mode = ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value === "DRAFT" ? "DRAFT" : "CONFIRM";
    setLoading(true);
    onNotify(null);
    try {
      const payload =
        pdfDraft && pdfDraft.lines.length > 0
          ? {
              orderNo: poNo,
              manufacturerId: mfrId,
              orderedOn,
              dueDate,
              lines: pdfDraft.lines.map((l) => ({
                finishedItemCode: l.finishedItemCode,
                orderQty: Number(l.orderQty),
                dueDate,
              })),
            }
          : {
              orderNo: poNo,
              manufacturerId: mfrId,
              orderedOn,
              finishedItemCode: fgCode,
              orderQty: Number(orderQty),
              dueDate,
            };

      const res = await fetch("/api/m7/production-orders", {
        method: "POST",
        headers: m7Headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({ ...payload, mode }),
      });
      const json = await res.json();
      if (!res.ok) {
        const details = Array.isArray(json.details) ? json.details.map((detail: { message: string }) => detail.message).join(" · ") : "";
        throw new Error([json.message || "생산발주 등록 실패", details].filter(Boolean).join(" · "));
      }
      const lineCnt = Array.isArray(json.lines) ? json.lines.length : 1;
      onNotify({
        type: "ok",
        text: mode === "DRAFT" ? `생산발주 ${poNo} 초안 저장 · ${lineCnt}개 라인` : `생산발주 ${poNo} 확정 · ${lineCnt}개 라인 스냅숏 고정 및 MRP 계산 완료`,
      });
      setPdfDraft(null);
      setPoNo(`PROD-${kstDate(new Date()).replace(/-/g, "")}-${Math.floor(10 + Math.random() * 89)}`);
      await loadOverview();
    } catch (err) {
      onNotify({ type: "err", text: err instanceof Error ? err.message : "생산발주 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmLine = async (lineId: string) => {
    setLoading(true);
    onNotify(null);
    try {
      const res = await fetch(`/api/m7/production-lines/${lineId}/confirm`, {
        method: "POST",
        headers: m7Headers(),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "라인 확정 실패");
      onNotify({
        type: "ok",
        text: `라인 확정 및 MRP 계산 완료 · 소요 스냅숏 ${json.lines?.length ?? 0}행 고정`,
      });
      await loadOverview();
    } catch (e) {
      onNotify({ type: "err", text: e instanceof Error ? e.message : "라인 확정 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handleRegisterCompletion = async (lineId: string, force = false) => {
    const qty = Number(compQtyMap[lineId] || "0");
    if (!Number.isInteger(qty) || qty === 0) {
      onNotify({ type: "err", text: "완료 수량(0이 아닌 정수)을 입력하세요." });
      return;
    }
    const lotNo =
      compLotMap[lineId]?.trim() ||
      `LOT-${kstDate(new Date()).replace(/-/g, "")}`;

    // 미입고 사급 자재가 남아 있는 상태에서 생산완료 등록 시 1회 경고 확인
    if (!force && qty > 0) {
      const parentOrder = (data?.productionOrders ?? []).find((o) =>
        o.lines.some((ln) => ln.id === lineId)
      );
      const mfrIdForLine = parentOrder?.manufacturer.id;
      const unreceivedItems = (data?.latestMrpRun?.lines ?? [])
        .filter(
          (ml) =>
            (!mfrIdForLine || ml.manufacturerId === mfrIdForLine) &&
            Number(ml.openPurchase) > 0
        )
        .map((ml) => ({
          materialItemId: ml.materialItemCode,
          openPurchase: Number(ml.openPurchase),
        }));
      if (unreceivedItems.length > 0) {
        const mfrName =
          (data?.manufacturers ?? []).find((m) => m.id === mfrIdForLine)?.name ??
          "해당 제조소";
        setPendingCompletionWarn({
          lineId,
          manufacturerName: mfrName,
          qty,
          lotNo,
          unreceivedItems,
        });
        return;
      }
    }

    setPendingCompletionWarn(null);
    setLoading(true);
    onNotify(null);
    try {
      const res = await fetch(`/api/m7/production-lines/${lineId}/completions`, {
        method: "POST",
        headers: m7Headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          qty,
          completedOn: kstTodayIso(),
          sourceKey: `UI-${lineId.slice(-6)}-${Date.now()}`,
          lotNo,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "생산완료 등록 실패");
      onNotify({
        type: "ok",
        text: `생산완료 ${qty.toLocaleString("ko-KR")}EA 등록 — 사급 차감 전기 ${json.postings?.length ?? 0}건 생성`,
      });
      setCompQtyMap((prev) => ({ ...prev, [lineId]: "" }));
      setCompLotMap((prev) => ({ ...prev, [lineId]: "" }));
      await loadOverview();
    } catch (e) {
      onNotify({ type: "err", text: e instanceof Error ? e.message : "생산완료 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handleCorrectCompletion = async () => {
    if (!corrTarget) return;
    const replacementQty = Number(corrTarget.qty);
    if (!Number.isInteger(replacementQty) || replacementQty <= 0) {
      setCorrTarget((prev) => (prev ? { ...prev, error: "정정 수량(양의 정수)을 입력하세요." } : null));
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(corrTarget.date)) {
      setCorrTarget((prev) => (prev ? { ...prev, error: "정정일(YYYY-MM-DD)을 입력하세요." } : null));
      return;
    }
    setLoading(true);
    setCorrTarget((prev) => (prev ? { ...prev, error: null } : null));
    try {
      const res = await fetch(`/api/m7/production-lines/${corrTarget.lineId}/completions`, {
        method: "POST",
        headers: m7Headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          reversalOfId: corrTarget.completionId,
          replacementQty,
          completedOn: corrTarget.date,
          sourceKey: `UI-CORR-${corrTarget.completionId.slice(-6)}-${Date.now()}`,
          ...(corrTarget.lotNo ? { lotNo: corrTarget.lotNo } : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setCorrTarget((prev) => (prev ? { ...prev, error: json.message || "수량 정정 실패" } : null));
        return;
      }
      onNotify({
        type: "ok",
        text: `생산완료 수량 정정 완료 (${corrTarget.origQty.toLocaleString("ko-KR")} → ${replacementQty.toLocaleString("ko-KR")} EA)`,
      });
      setCorrTarget(null);
      await loadOverview();
    } catch (e) {
      setCorrTarget((prev) =>
        prev ? { ...prev, error: e instanceof Error ? e.message : "수량 정정 오류" } : null
      );
    } finally {
      setLoading(false);
    }
  };

  const handleRunMrp = async () => {
    setLoading(true);
    onNotify(null);
    try {
      const res = await fetch("/api/m7/mrp/run", {
        method: "POST",
        headers: m7Headers(),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "MRP 실행 실패");
      onNotify({
        type: "ok",
        text: `MRP 네팅 실행 완료 — 산출 자재 ${json.lines?.length ?? 0}건 (해시: ${String(json.resultHash || "").slice(0, 10)})`,
      });
      await loadOverview();
    } catch (e) {
      onNotify({ type: "err", text: e instanceof Error ? e.message : "MRP 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteDraftLine = async (lineId: string, label: string) => {
    if (!window.confirm(`초안 생산발주 라인 ${label}을(를) 삭제할까요? 되돌릴 수 없습니다.`)) return;
    setLoading(true);
    onNotify(null);
    try {
      const res = await fetch(`/api/m7/production-lines/${lineId}`, {
        method: "DELETE",
        headers: m7Headers(),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "초안 삭제 실패");
      onNotify({
        type: "ok",
        text: `초안 라인 ${label} 삭제 완료${json.orderDeleted ? ` (남은 라인이 없어 발주 ${json.orderNo}도 삭제)` : ""}`,
      });
      await loadOverview();
    } catch (e) {
      onNotify({ type: "err", text: e instanceof Error ? e.message : "초안 삭제 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handlePreviewRequirements = async (
    title: string,
    lines: { finishedItemCode: string; orderQty: number }[],
    manufacturerId: string
  ) => {
    const valid = lines.filter((l) => l.finishedItemCode.trim() && Number.isInteger(l.orderQty) && l.orderQty > 0);
    if (valid.length === 0) {
      onNotify({ type: "err", text: "미리볼 완제품 품번과 발주수량(양의 정수)을 입력하세요." });
      return;
    }
    setLoading(true);
    onNotify(null);
    try {
      const res = await fetch("/api/m7/production-orders/preview", {
        method: "POST",
        headers: m7Headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({ manufacturerId, lines: valid }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "소요량 미리보기 실패");
      const mfr = data?.manufacturers.find((m) => m.id === manufacturerId);
      setPreview({
        title,
        manufacturerName: mfr ? `${mfr.name} (${mfr.code})` : null,
        products: json.products,
        materials: json.materials,
      });
    } catch (e) {
      onNotify({ type: "err", text: e instanceof Error ? e.message : "소요량 미리보기 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handleStockUpload = async (file: File | undefined, confirmed?: { warehouseCode: string }) => {
    if (!file) return;
    setLoading(true);
    onNotify(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const warehouseCode = confirmed?.warehouseCode ?? stockWarehouse;
      if (warehouseCode) fd.append("warehouseCode", warehouseCode);
      if (confirmed) fd.append("confirmNoMaterials", "true");
      setStockConfirm(null);
      setStockUploadReport(null);
      const res = await fetch("/api/m7/stock/import", {
        method: "POST",
        headers: m7Headers(),
        body: fd,
      });
      const json = await res.json();
      if (json.code === "NO_MATERIAL_STOCK") {
        setStockConfirm({ file, warehouseCode, message: json.message });
        return;
      }
      if (!res.ok) throw new Error(json.message || "현재고 업로드 실패");
      setStockUploadReport({
        fileName: file.name,
        duplicate: Boolean(json.duplicate),
        importedRows: Number(json.importedRows ?? 0),
        olderWarehouses: Array.isArray(json.olderWarehouses) ? json.olderWarehouses : [],
        pendingDeductionCount: Number(json.pendingDeductionCount ?? 0),
        carriedRows: Number(json.carriedRows ?? 0),
        warehouses: Array.isArray(json.warehouses) ? json.warehouses : [],
        unmappedWarehouseColumns: Array.isArray(json.unmappedWarehouseColumns)
          ? json.unmappedWarehouseColumns
          : [],
        omittedCount: Number(json.omittedCount ?? 0),
        omittedRows: Array.isArray(json.omittedRows) ? json.omittedRows : [],
      });
      onNotify({
        type: json.skippedCount > 0 || json.olderWarehouses?.length > 0 ? "err" : "ok",
        text: json.olderWarehouses?.length > 0
          ? `${json.olderWarehouses.join(", ")}은(는) 더 새로운 재고가 있어 현재고에 반영하지 않았습니다. 업로드 결과를 확인하세요.`
          : json.duplicate
          ? `이미 반영된 재고 파일입니다 (${file.name}). 새 파일을 올리거나 바로 MRP를 실행하세요.`
          : `ECOUNT 현재고 반영 완료 — ${json.importedRows}행 (창고 ${json.warehouses.join(", ")})` +
            (json.carriedRows > 0 ? `, 다른 창고 ${json.carriedRows}행은 직전 값 유지` : "") +
            (json.omittedCount > 0 ? ` · 창고 미매핑/수량없음 제외 ${json.omittedCount}행` : "") +
            (json.skippedCount > 0 ? ` · 오류 제외 ${json.skippedCount}행(${json.skipped[0]?.reason ?? ""})` : "") +
            ". 이제 MRP를 다시 실행하세요.",
      });
      await loadOverview();
    } catch (e) {
      onNotify({ type: "err", text: e instanceof Error ? e.message : "현재고 업로드 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handleAdoptMrp = async () => {
    const lines = (data?.latestMrpRun?.lines ?? []).filter((l) => mrpSelected.has(l.id) && !l.adoptedPo);
    if (lines.length === 0) {
      onNotify({ type: "err", text: "부자재 발주로 전환할 MRP 권고 행을 체크하세요." });
      return;
    }
    const vendorByMaterial: Record<string, string> = {};
    for (const l of lines) {
      const v = vendorPick[l.materialItemCode] || l.vendorId || "";
      if (!v) {
        onNotify({ type: "err", text: `${l.materialItemName ?? l.materialItemCode}의 발주 업체를 선택하세요.` });
        return;
      }
      vendorByMaterial[l.materialItemCode] = v;
    }
    const unitPriceByMaterial: Record<string, number> = {};
    for (const l of lines) {
      if (l.defaultUnitPrice != null) continue;
      const raw = (pricePick[l.materialItemCode] ?? "").trim();
      const price = Number(raw);
      if (!raw || !Number.isFinite(price) || price < 0) {
        setMrpNotice({ type: "err", text: `${l.materialItemName ?? l.materialItemCode}의 단가를 입력하세요. 무상이면 0을 입력합니다.` });
        return;
      }
      unitPriceByMaterial[l.materialItemCode] = price;
    }
    setLoading(true);
    onNotify(null);
    try {
      const res = await fetch("/api/m7/mrp/adopt", {
        method: "POST",
        headers: m7Headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          mrpRunLineIds: lines.map((l) => l.id),
          vendorByMaterial,
          unitPriceByMaterial,
          deliveryDate: deliveryDate || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "부자재 발주 전환 실패");
      const orders = json.orders as { id: string; poNumber: string; vendorName: string; lineCount: number }[];

      // 만든 발주서만 ECOUNT 발주서(23열)로 바로 내려받기
      const exp = await fetch("/api/procurement/ecount-export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          docType: "PURCHASE_ORDER",
          yearMonth: String(json.orderDate).slice(0, 7),
          poIds: orders.map((o) => o.id),
        }),
      }).catch(() => null);
      let downloaded = false;
      let exportErrorReason = "";
      if (exp?.ok) {
        const blob = await exp.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `ECOUNT_발주서입력_MRP_${String(json.orderDate).replace(/-/g, "")}.xlsx`;
        a.click();
        URL.revokeObjectURL(url);
        downloaded = true;
      } else if (exp) {
        const errBody = await exp.json().catch(() => null);
        exportErrorReason = errBody?.error ? ` (${errBody.error})` : "";
      }

      const msg = {
        type: (downloaded ? "ok" : "err") as "ok" | "err",
        text:
          `부자재 발주 ${orders.length}건 생성 (${orders.map((o) => `${o.poNumber}·${o.vendorName} ${o.lineCount}행`).join(", ")})` +
          (downloaded
            ? " — ECOUNT 발주서(23열) 다운로드 완료. 구매관리 > 부자재 발주에서 확인하세요."
            : ` — 발주는 생성됐지만 ECOUNT 엑셀 다운로드는 실패했습니다${exportErrorReason}. 구매관리 > 부자재 발주에서 다시 내려받으세요.`),
      };
      setMrpNotice(msg);
      onNotify(msg);
      setMrpSelected(new Set());
      setVendorPick({});
      setPricePick({});
      setDeliveryDate("");
      await loadOverview();
    } catch (e) {
      const errMsg = { type: "err" as const, text: e instanceof Error ? e.message : "부자재 발주 전환 오류" };
      setMrpNotice(errMsg);
      onNotify(errMsg);
    } finally {
      setLoading(false);
    }
  };

  const handleExportDeductions = async (existingBatchId?: string) => {
    setLoading(true);
    onNotify(null);
    try {
      const urlPath = existingBatchId
        ? `/api/m7/deductions/export?batchId=${encodeURIComponent(existingBatchId)}`
        : "/api/m7/deductions/export";
      const res = await fetch(urlPath, { method: existingBatchId ? "GET" : "POST", headers: m7Headers() });
      if (res.status === 204) {
        onNotify({ type: "ok", text: "새로 내보낼 차감 전기가 없습니다." });
        await loadOverview();
        return;
      }
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.message || "차감 엑셀 생성 실패");
      }
      const blob = await res.blob();
      const batchId = res.headers.get("x-m7-export-batch") || "deductions";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `ecount-deduction-${batchId}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
      onNotify({ type: "ok", text: `ECOUNT 사급재고 차감 엑셀 다운로드 완료 (${batchId})` });
      await loadOverview();
    } catch (e) {
      onNotify({ type: "err", text: e instanceof Error ? e.message : "차감 엑셀 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmExport = async (batchId: string) => {
    setLoading(true);
    onNotify(null);
    try {
      const res = await fetch(`/api/m7/deductions/${batchId}/confirm`, {
        method: "POST",
        headers: m7Headers(),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || "반영 확인 실패");
      onNotify({ type: "ok", text: `ECOUNT 반영 완료 확인 처리됨 (${batchId})` });
      await loadOverview();
    } catch (e) {
      onNotify({ type: "err", text: e instanceof Error ? e.message : "반영 확인 오류" });
    } finally {
      setLoading(false);
    }
  };

  const mfrNameById = new Map((data?.manufacturers ?? []).map((m) => [m.id, `${m.name} (${m.code})`]));
  const effectiveBomCount = (data?.bomVersions ?? []).filter((v) => v.status === "EFFECTIVE").length;
  const pendingPostingCount = data?.pendingPostingCount ?? 0;
  const interruptedExportCount = data?.interruptedExportCount ?? 0;

  // 실무 진행 순서(스텝 바)
  const allProdLines = (data?.productionOrders ?? []).flatMap((po) => po.lines);
  const draftLineCount = allProdLines.filter((l) => l.status === "DRAFT").length;
  const fixedLineCount = allProdLines.filter((l) => l.activeSnapshotId).length;
  const mrpRunLines = data?.latestMrpRun?.lines ?? [];
  const openSuggestionCount = mrpRunLines.filter((l) => Number(l.suggestedQty) > 0 && !l.adoptedPo).length;
  const adoptedCount = mrpRunLines.filter((l) => l.adoptedPo).length;
  const completionCount = allProdLines.reduce((n, l) => n + l.completions.length, 0);
  const flowSteps: { key: string; label: string; done: boolean; detail: string }[] = [
    { key: "bom", label: "BOM 적용", done: effectiveBomCount > 0, detail: `적용중 ${effectiveBomCount}건` },
    {
      key: "order",
      label: "생산발주 확정 · MRP 계산",
      done: fixedLineCount > 0 && !!data?.latestMrpRun,
      detail: `확정 ${fixedLineCount}건 · 초안 ${draftLineCount}건`,
    },
    {
      key: "purchase",
      label: "부자재 발주 전환",
      done: !!data?.latestMrpRun && openSuggestionCount === 0,
      detail: `권고 ${openSuggestionCount}건 대기 · 전환 ${adoptedCount}건`,
    },
    {
      key: "complete",
      label: "생산완료·사급 차감",
      done: completionCount > 0 && pendingPostingCount === 0 && interruptedExportCount === 0,
      detail: `완료 ${completionCount}건 · 차감 대기 ${pendingPostingCount}건`,
    },
  ];
  const currentStepIdx = flowSteps.findIndex((s) => !s.done);

  const q = searchQuery.trim().toLowerCase();

  const filteredBomVersions = (data?.bomVersions ?? []).filter((v) => {
    const country = inferCountry(v.finishedItemCode, v.finishedItemName, v.sourceDoc);
    const brand = inferBrand(v.finishedItemCode, v.finishedItemName);
    if (countryFilter !== "ALL" && country !== countryFilter) return false;
    if (brandFilter !== "ALL" && brand !== brandFilter) return false;
    if (statusFilter !== "ALL" && v.status !== statusFilter) return false;
    if (q) {
      const hay = [
        v.finishedItemCode,
        v.finishedItemName ?? "",
        v.finishedItemSpec ?? "",
        v.sourceDoc ?? "",
        ...v.lines.flatMap((l) => [l.materialItemCode, l.materialItemName ?? ""]),
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const filteredProdOrders = (data?.productionOrders ?? [])
    .map((po) => ({
      ...po,
      lines: po.lines.filter((l) => {
        const country = inferCountry(l.finishedItemCode, l.finishedItemName, null);
        const brand = inferBrand(l.finishedItemCode, l.finishedItemName);
        if (countryFilter !== "ALL" && country !== countryFilter) return false;
        if (brandFilter !== "ALL" && brand !== brandFilter) return false;
        if (q) {
          const hay = [
            po.orderNo,
            po.manufacturer.name,
            l.finishedItemCode,
            l.finishedItemName ?? "",
            l.finishedItemSpec ?? "",
          ]
            .join(" ")
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      }),
    }))
    .filter((po) => po.lines.length > 0);

  const filteredMrpLines = (data?.latestMrpRun?.lines ?? []).filter((l) => {
    if (!q) return true;
    const hay = [
      l.materialItemCode,
      l.materialItemName ?? "",
      mfrNameById.get(l.manufacturerId) ?? "",
    ]
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });

  const filteredPostings = (data?.postings ?? []).filter((p) => {
    if (!q) return true;
    const hay = [p.materialItemCode, p.materialItemName ?? "", p.warehouseCode, p.postingDate]
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });

  const hasActiveFilter =
    countryFilter !== "ALL" || brandFilter !== "ALL" || statusFilter !== "ALL" || q.length > 0;

  return (
    <div className="space-y-4">
      {/* M7 Header Control Strip */}
      <div className="rounded-xl border border-violet-200 bg-white p-4 shadow-xs">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <span className="rounded bg-violet-100 px-2 py-0.5 text-[11px] font-bold text-violet-800">
                M7-1 · M7-2
              </span>
              <h2 className="text-base font-bold text-slate-900">
                BOM 적용 · MRP 소요량 네팅 · WT 사급재고 차감
              </h2>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              사급 미입고 잔량은 명세서 배분(Allocation)이 아닌 <strong>세종 입고 확인(Receipt) 수량</strong> 기준으로만 차감됩니다.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-slate-600">{actorId ? `작업자 ${actorId}` : "M7 세션 없음"}</span>

            <button
              type="button"
              disabled={loading}
              onClick={handleBootstrap}
              className="inline-flex items-center gap-1.5 rounded-lg border border-violet-300 bg-violet-50 px-3 py-1.5 text-xs font-semibold text-violet-800 hover:bg-violet-100 disabled:opacity-50"
            >
              <Database className="h-3.5 w-3.5" />
              M7 기준정보 초기화(실데이터)
            </button>

            <button
              type="button"
              disabled={loading}
              onClick={loadOverview}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              새로고침
            </button>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-100 pt-3 sm:grid-cols-5">
          <div>
            <p className="text-[11px] text-slate-500">제조소 / 품목(완·자)</p>
            <p className="text-sm font-bold text-slate-900">
              {data?.manufacturers.length ?? 0}곳 · {data?.catalogSummary.finishedCount ?? 0}/
              {data?.catalogSummary.materialCount ?? 0}
            </p>
          </div>
          <div>
            <p className="text-[11px] text-slate-500">BOM 버전 (적용중/전체)</p>
            <p className="text-sm font-bold text-emerald-700">
              {effectiveBomCount} / {data?.bomVersions.length ?? 0}건
            </p>
          </div>
          <div>
            <p className="text-[11px] text-slate-500">생산발주</p>
            <p className="text-sm font-bold text-slate-900">{data?.productionOrders.length ?? 0}건</p>
          </div>
          <div>
            <p className="text-[11px] text-slate-500">미입고 사급발주 (입고 기준)</p>
            <p className="text-sm font-bold text-indigo-700">{data?.openPurchases.length ?? 0}건</p>
          </div>
          <div>
            <p className="text-[11px] text-slate-500">차감 대기 / 오픈 예외</p>
            <p className="text-sm font-bold">
              <span className="text-amber-700">{pendingPostingCount}건</span>
              <span className="mx-1 text-slate-300">/</span>
              <span className="text-rose-600">
                {(data?.issues ?? []).filter((i) => i.status === "OPEN").length}건
              </span>
            </p>
          </div>
        </div>
      </div>

      {/* Sub-tab Switcher */}
      {(!visibleSubTabs || visibleSubTabs.length > 1) && (
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              ["bom", `1. BOM 업로드·적용 (${data?.bomVersions.length ?? 0})`],
              ["mrp", `2. 생산발주·MRP 네팅 (${data?.productionOrders.length ?? 0})`],
              ["deductions", `3. 사급재고 차감·예외 (${data?.postings.length ?? 0})`],
            ] as [SubTab, string][]
          )
            .filter(([key]) => !visibleSubTabs || visibleSubTabs.includes(key))
            .map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setSubTab(key)}
                className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
                  subTab === key
                    ? "bg-violet-600 text-white shadow-xs"
                    : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                }`}
              >
                {label}
              </button>
            ))}
        </div>
      )}

      {/* Country / Brand / Status Filter & Search Bar */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-3 shadow-xs">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="품명, 품번, 규격, 자재명 검색..."
            className="w-full rounded-lg border border-slate-300 py-1.5 pl-8 pr-7 text-xs text-slate-800 focus:border-violet-500 focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              aria-label="검색어 지우기"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* Country Pills */}
        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
          {(["ALL", "JP", "CN", "TW", "VN", "ID", "HK", "GLB", "KR"] as CountryKey[]).map((ck) => (
            <button
              key={ck}
              type="button"
              onClick={() => setCountryFilter(ck)}
              className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors ${
                countryFilter === ck
                  ? "bg-white text-violet-700 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              {COUNTRY_LABEL[ck]}
            </button>
          ))}
        </div>

        {/* Brand Dropdown */}
        <select
          value={brandFilter}
          onChange={(e) => setBrandFilter(e.target.value as BrandKey)}
          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700"
        >
          {(["ALL", "INCLEAR", "RAINBOW", "PRO", "GOLD", "INNERGARM", "OTHER"] as BrandKey[]).map(
            (bk) => (
              <option key={bk} value={bk}>
                {BRAND_LABEL[bk]}
              </option>
            )
          )}
        </select>

        {/* BOM Status Dropdown (only on BOM tab) */}
        {subTab === "bom" && (
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700"
          >
            <option value="ALL">전체 상태</option>
            <option value="DRAFT">초안</option>
            <option value="APPROVED">승인됨</option>
            <option value="EFFECTIVE">적용중</option>
            <option value="REJECTED">반려</option>
          </select>
        )}

        {hasActiveFilter && (
          <button
            type="button"
            onClick={() => {
              setCountryFilter("ALL");
              setBrandFilter("ALL");
              setStatusFilter("ALL");
              setSearchQuery("");
            }}
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-100"
          >
            필터 초기화
          </button>
        )}
      </div>

      {/* SUB-TAB 1: BOM UPLOAD & APPROVAL */}
      {subTab === "bom" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
            <div>
              <h3 className="text-sm font-bold text-slate-900">BOM 양식 업로드 (.xlsx)</h3>
              <p className="text-xs text-slate-500">
                파일과 품목 검증을 통과하면 즉시 적용하고, 기존 버전은 이력으로 보관합니다.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-violet-700">
                <Upload className="h-3.5 w-3.5" />
                <span>BOM 엑셀 업로드</span>
                <input
                  type="file"
                  accept=".xlsx"
                  className="hidden"
                  disabled={loading}
                  onChange={(e) => {
                    handleBomUpload(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
              </label>

              <button
                type="button"
                disabled={loading}
                onClick={handleReviewBoms}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                기존 BOM 일괄 적용 미리보기
              </button>
            </div>
          </div>

          {bomUploadResult && bomUploadResult.issueCount > 0 && (
            <a className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-indigo-700"
              href={`/api/m7/bom/upload?batchId=${encodeURIComponent(bomUploadResult.batchId)}`}>
              <Download className="h-3.5 w-3.5" />
              업로드 검증 보고서 다운로드 ({bomUploadResult.issueCount}건)
            </a>
          )}

          {pendingBomTransition && (
            <section className="rounded-xl border border-amber-300 bg-amber-50 p-4 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="flex items-center gap-1.5 text-sm font-bold text-amber-950">
                    <AlertTriangle className="h-4 w-4 text-amber-600" />
                    BOM 전환 확인 — 구자재 잔량 감지 ({pendingBomTransition.impacts.length}건)
                  </h4>
                  <p className="mt-0.5 text-xs text-amber-900">
                    새 BOM에서 제외되는 구자재에 남은 재고가 있습니다. 전환 방식을 선택한 뒤 적용하세요.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setPendingBomTransition(null)}
                  className="rounded border border-amber-300 bg-white px-2.5 py-1 text-xs text-amber-900 hover:bg-amber-100"
                >
                  취소
                </button>
              </div>
              <div className="mt-3 overflow-x-auto rounded-lg border border-amber-200 bg-white">
                <table className="w-full text-left text-xs">
                  <thead className="bg-amber-50/70 text-[11px] font-semibold text-amber-900">
                    <tr>
                      <th className="px-3 py-1.5">완제품</th>
                      <th className="px-3 py-1.5">제외되는 구자재</th>
                      <th className="px-3 py-1.5 text-right">총 잔량</th>
                      <th className="px-3 py-1.5">창고별 잔량</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-amber-100">
                    {pendingBomTransition.impacts.map((imp) => (
                      <tr key={`${imp.finishedItemCode}-${imp.materialItemCode}`}>
                        <td className="px-3 py-1.5 font-mono">{imp.finishedItemCode}</td>
                        <td className="px-3 py-1.5 font-mono font-semibold text-rose-700">{imp.materialItemCode}</td>
                        <td className="px-3 py-1.5 text-right font-mono font-bold">
                          {imp.remainingQty.toLocaleString("ko-KR")}
                        </td>
                        <td className="px-3 py-1.5 text-[11px] text-slate-600">
                          {imp.byWarehouse.map((w) => `${w.warehouseCode}: ${w.qty.toLocaleString("ko-KR")}`).join(" · ")}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3 text-xs text-amber-950">
                  {(
                    [
                      ["EXHAUST_OLD_FIRST", "구자재 소진 후 전환"],
                      ["IMMEDIATE_SWITCH", "즉시 전환 (구자재 보류·이동 제외)"],
                      ["DISPOSE_OLD", "즉시 전환 (구자재 폐기·이동 제외)"],
                    ] as const
                  ).map(([val, label]) => (
                    <label key={val} className="inline-flex cursor-pointer items-center gap-1.5 font-medium">
                      <input
                        type="radio"
                        name="bom-transition-mode"
                        checked={pendingBomTransition.mode === val}
                        onChange={() =>
                          setPendingBomTransition((prev) => (prev ? { ...prev, mode: val } : prev))
                        }
                      />
                      {label}
                    </label>
                  ))}
                </div>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void handleBomUpload(pendingBomTransition.file, pendingBomTransition.mode)}
                  className="rounded-lg bg-amber-700 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-amber-800 disabled:opacity-50"
                >
                  선택한 방식으로 BOM 적용
                </button>
              </div>
            </section>
          )}

          {bomApplication && (
            <section aria-label="기존 BOM 적용 미리보기" className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h4 className="text-sm font-bold text-slate-900">기존 BOM 적용 미리보기</h4>
                  <p className="mt-1 text-xs text-slate-600">
                    대상 {bomApplication.targets.length}건 · 적용 가능 {bomApplication.targets.filter((target) => target.eligible).length}건
                  </p>
                </div>
                <div className="flex gap-2">
                  <button type="button" disabled={loading} onClick={() => setBomApplication(null)} className="rounded border border-slate-300 px-3 py-1.5 text-xs">
                    닫기
                  </button>
                  <button type="button" disabled={loading || !bomApplication.targets.some((target) => target.eligible)}
                    onClick={handleApplyReviewedBoms} className="rounded bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">
                    검증 통과 BOM 일괄 적용
                  </button>
                </div>
              </div>
              {bomApplication.targets.length > 0 && (
                <div className="mt-3 max-h-96 overflow-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-slate-50 text-slate-700">
                      <tr><th className="p-2">완제품</th><th className="p-2">버전</th><th className="p-2">검증 결과</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {bomApplication.targets.map((target) => (
                        <tr key={target.id}>
                          <td className="p-2">{target.finishedItemName} ({target.finishedItemCode})</td>
                          <td className="p-2">{target.currentVersionNo === null ? "신규" : `v${target.currentVersionNo}`} → v{target.versionNo} ({STATUS_LABEL[target.status] ?? target.status})</td>
                          <td className="p-2">
                            <strong className={target.eligible ? "text-emerald-800" : "text-rose-800"}>{target.eligible ? "적용 가능" : "적용 제외"}</strong>
                            {target.issues.length > 0 && (
                              <details className="mt-1">
                                <summary className="cursor-pointer text-slate-600">검증 메시지 {target.issues.length}건</summary>
                                <ul className="space-y-1 pt-1">
                                  {target.issues.map((issue, index) => (
                                    <li key={index} className={issue.severity === "ERROR" ? "text-rose-800" : "text-slate-700"}>
                                      {issue.ruleCode} · {issue.message}
                                    </li>
                                  ))}
                                </ul>
                              </details>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
            <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
              <h4 className="text-xs font-bold text-slate-700">
                BOM 버전 목록 ({filteredBomVersions.length} / {data?.bomVersions.length ?? 0}건)
              </h4>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600 whitespace-nowrap">
                  <tr>
                    <th className="px-3 py-2">국가 · 브랜드</th>
                    <th className="px-3 py-2">완제품명 (규격 · 품번)</th>
                    <th className="px-3 py-2">버전</th>
                    <th className="px-3 py-2">상태</th>
                    <th className="px-3 py-2 text-right">기준수량(카톤)</th>
                    <th className="px-3 py-2 text-right">자재 구성</th>
                    <th className="px-3 py-2">적용 시작일</th>
                    <th className="px-3 py-2">작성자</th>
                    <th className="px-3 py-2">승인 액션</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredBomVersions.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="px-4 py-8 text-center text-slate-400">
                        {hasActiveFilter
                          ? "필터·검색 조건에 맞는 BOM 버전이 없습니다."
                          : '등록된 BOM 버전이 없습니다. 먼저 "M7 기준정보 초기화" 후 BOM 엑셀을 업로드하세요.'}
                      </td>
                    </tr>
                  ) : (
                    filteredBomVersions.map((v) => {
                      const isOpen = expandedBomId === v.id;
                      const country = inferCountry(v.finishedItemCode, v.finishedItemName, v.sourceDoc);
                      const brand = inferBrand(v.finishedItemCode, v.finishedItemName);
                      return (
                        <React.Fragment key={v.id}>
                          <tr className="hover:bg-slate-50/60">
                            <td className="px-3 py-2 whitespace-nowrap">
                              <span
                                className={`mr-1 rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                  country === "JP"
                                    ? "bg-sky-50 text-sky-700"
                                    : country === "CN"
                                      ? "bg-rose-50 text-rose-700"
                                      : country === "KR"
                                        ? "bg-emerald-50 text-emerald-700"
                                        : "bg-slate-100 text-slate-600"
                                }`}
                              >
                                {COUNTRY_LABEL[country]}
                              </span>
                              <span className="rounded bg-violet-50 px-1.5 py-0.5 text-[10px] font-semibold text-violet-700">
                                {BRAND_LABEL[brand]}
                              </span>
                            </td>
                            <td className="px-3 py-2">
                              <div className="font-semibold text-slate-900">
                                {v.finishedItemName ?? v.finishedItemCode}
                                {v.finishedItemSpec && (
                                  <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                                    {v.finishedItemSpec}
                                  </span>
                                )}
                              </div>
                              <div className="font-mono text-[11px] text-slate-500">
                                {v.finishedItemCode}
                                {v.sourceDoc ? ` · ${v.sourceDoc}` : ""}
                              </div>
                            </td>
                            <td className="px-3 py-2">v{v.versionNo}</td>
                            <td className="px-3 py-2">
                              <span
                                className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                                  STATUS_BADGE[v.status] ?? "bg-slate-100 text-slate-700"
                                }`}
                              >
                                {STATUS_LABEL[v.status] ?? v.status}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-right">{v.baseQty.toLocaleString("ko-KR")}</td>
                            <td className="px-3 py-2 text-right">
                              <button
                                type="button"
                                onClick={() => setExpandedBomId(isOpen ? null : v.id)}
                                className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-50"
                              >
                                {v.lineCount}행 {isOpen ? "▲" : "▼"}
                              </button>
                            </td>
                            <td className="px-3 py-2">{v.effectiveFrom ?? "즉시 적용형"}</td>
                            <td className="px-3 py-2 text-slate-600">{v.createdBy}</td>
                            <td className="px-3 py-2">
                              {v.effectiveAt ? (
                                <span className="text-[11px] text-slate-600">
                                  {kstDate(new Date(v.effectiveAt))} {v.appliedBy && `· ${v.appliedBy}`}
                                </span>
                              ) : (
                                <span className="text-[11px] text-slate-500">미적용</span>
                              )}
                            </td>
                          </tr>
                          {isOpen && (
                            <tr className="bg-slate-50/80">
                              <td colSpan={9} className="px-4 py-3">
                                <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
                                  <table className="w-full text-left text-[11px]">
                                    <thead className="bg-slate-100 text-slate-600">
                                      <tr>
                                        <th className="px-2.5 py-1.5">라인</th>
                                        <th className="px-2.5 py-1.5">포장 단계</th>
                                        <th className="px-2.5 py-1.5">자재명 (품번)</th>
                                        <th className="px-2.5 py-1.5 text-right">카톤당 소요량</th>
                                        <th className="px-2.5 py-1.5">단위</th>
                                        <th className="px-2.5 py-1.5 text-right">손실률(%)</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100">
                                      {v.lines.map((bl) => (
                                        <tr key={`${v.id}-${bl.lineNo}-${bl.materialItemCode}`}>
                                          <td className="px-2.5 py-1.5 font-mono text-slate-500">{bl.lineNo}</td>
                                          <td className="px-2.5 py-1.5">{STAGE_LABEL[bl.stage] ?? bl.stage}</td>
                                          <td className="px-2.5 py-1.5">
                                            <span className="font-semibold text-slate-800">
                                              {bl.materialItemName ?? bl.materialItemCode}
                                            </span>
                                            <span className="ml-1.5 font-mono text-[10px] text-slate-500">
                                              ({bl.materialItemCode})
                                            </span>
                                          </td>
                                          <td className="px-2.5 py-1.5 text-right font-semibold">
                                            {Number(bl.qtyPerBase).toLocaleString("ko-KR")}
                                          </td>
                                          <td className="px-2.5 py-1.5">{bl.unit}</td>
                                          <td className="px-2.5 py-1.5 text-right">{bl.lossRatePct}%</td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SUB-TAB 2: PRODUCTION ORDERS & MRP */}
      {subTab === "mrp" && (
        <div className="space-y-4">
          {/* Workflow step bar */}
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
            <div className="mb-3 flex items-center gap-1.5">
              <ListChecks className="h-4 w-4 text-violet-600" />
              <h3 className="text-sm font-bold text-slate-900">진행 순서</h3>
              <span className="text-[11px] text-slate-500">위에서 아래로, 왼쪽부터 순서대로 진행하세요.</span>
            </div>
            <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {flowSteps.map((s, i) => {
                const isCurrent = i === currentStepIdx;
                return (
                  <li
                    key={s.key}
                    className={`rounded-lg border px-2.5 py-2 ${
                      s.done
                        ? "border-emerald-200 bg-emerald-50"
                        : isCurrent
                          ? "border-violet-400 bg-violet-50 ring-1 ring-violet-300"
                          : "border-slate-200 bg-white"
                    }`}
                  >
                    <div className="flex items-center gap-1.5 text-[11px] font-bold">
                      <span
                        className={`inline-flex h-4 w-4 items-center justify-center rounded-full text-[10px] ${
                          s.done ? "bg-emerald-600 text-white" : isCurrent ? "bg-violet-600 text-white" : "bg-slate-200 text-slate-600"
                        }`}
                      >
                        {s.done ? "✓" : i + 1}
                      </span>
                      <span className={s.done ? "text-emerald-800" : isCurrent ? "text-violet-800" : "text-slate-700"}>
                        {s.label}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate text-[10px] text-slate-500" title={s.detail}>
                      {s.detail}
                    </div>
                  </li>
                );
              })}
            </ol>

            {/* 현재 단계에서 바로 누를 수 있는 동작 */}
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 text-xs">
              <div className="inline-flex flex-wrap items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5">
                <Warehouse className="h-3.5 w-3.5 text-slate-600" />
                <span className="font-semibold text-slate-700">ECOUNT 현재고</span>
                <select
                  value={stockWarehouse}
                  onChange={(e) => setStockWarehouse(e.target.value)}
                  className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[11px]"
                  title="엑셀에 창고 열이 없을 때 반영할 제조소 창고"
                >
                  <option value="">파일의 창고 열 사용</option>
                  {(data?.manufacturers ?? []).map((m) => (
                    <option key={m.id} value={m.ecountWarehouseCode}>
                      {m.name} 창고({m.ecountWarehouseCode})
                    </option>
                  ))}
                </select>
                <label className="inline-flex cursor-pointer items-center gap-1 rounded bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-slate-900">
                  <Upload className="h-3 w-3" />
                  재고현황 업로드 (.xlsx)
                  <input
                    type="file"
                    accept=".xlsx"
                    className="hidden"
                    disabled={loading}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.currentTarget.value = "";
                      void handleStockUpload(f);
                    }}
                  />
                </label>
                <span className="text-[10px] text-slate-500">
                  {!data
                    ? "현재고 불러오는 중..."
                    : data.latestStock && data.latestStock.rowCount > 0
                      ? `재고 기준일: ${data.latestStock.warehouses.map((w) => `${w.name} ${w.asOf ?? "자료 없음"}`).join(" · ")} (총 ${data.latestStock.rowCount}행)`
                      : "아직 없음 — 예상 재고가 0에서 시작해 음수로 보입니다"}
                </span>
              </div>

              {stockConfirm && (
                <NoMaterialStockConfirm
                  fileName={stockConfirm.file.name}
                  message={stockConfirm.message}
                  disabled={loading}
                  onCancel={() => setStockConfirm(null)}
                  onConfirm={() => void handleStockUpload(stockConfirm.file, { warehouseCode: stockConfirm.warehouseCode })}
                />
              )}

              {stockUploadReport && (
                <div className="w-full rounded-lg border border-sky-200 bg-sky-50/70 px-3 py-2 text-[11px] text-sky-950">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold">
                      {stockUploadReport.duplicate
                        ? `기존 반영 재고 파일 확인: ${stockUploadReport.fileName}`
                        : `현재고 반영 결과 (${stockUploadReport.fileName}): ${stockUploadReport.importedRows}행 반영 (창고 ${stockUploadReport.warehouses.join(", ") || "-"})`}
                      {stockUploadReport.omittedCount > 0
                        ? ` · 제외 ${stockUploadReport.omittedCount}행`
                        : ""}
                    </span>
                    <button
                      type="button"
                      onClick={() => setStockUploadReport(null)}
                      className="text-[10px] text-sky-700 underline hover:text-sky-900"
                    >
                      닫기
                    </button>
                  </div>
                  {stockUploadReport.olderWarehouses.length > 0 && (
                    <p className="mt-1 text-[10px] font-semibold text-amber-900">
                      {stockUploadReport.olderWarehouses.join(", ")}은(는) 더 새로운 재고가 이미 있어 현재고에 반영하지 않고, 월말 재고대조용 이력으로만 보관했습니다.
                    </p>
                  )}
                  {stockUploadReport.pendingDeductionCount > 0 && (
                    <p className="mt-1 text-[10px] font-semibold text-amber-900">
                      아직 ECOUNT로 내보내지 않은 차감 {stockUploadReport.pendingDeductionCount}건은 이 재고에서 계속 뺍니다. 차감 엑셀을 내보내 ECOUNT에 반영한 뒤 새 재고 파일을 올리면 정리됩니다.
                    </p>
                  )}
                  {stockUploadReport.unmappedWarehouseColumns.length > 0 && (
                    <p className="mt-1 text-[10px] text-sky-800">
                      미매핑 창고 열(SCM 3창고 외): {stockUploadReport.unmappedWarehouseColumns.join(", ")}
                    </p>
                  )}
                  {stockUploadReport.omittedRows.length > 0 && (
                    <p className="mt-1 text-[10px] text-amber-900">
                      제외 사유 예시:{" "}
                      {stockUploadReport.omittedRows
                        .slice(0, 5)
                        .map((r) => `${r.itemCode}(${r.reason})`)
                        .join(" / ")}
                      {stockUploadReport.omittedCount > 5
                        ? ` 외 ${stockUploadReport.omittedCount - 5}행`
                        : ""}
                    </p>
                  )}
                </div>
              )}

              <SejongStockRemapPanel
                refreshKey={data?.latestStock?.id ?? stockUploadReport?.fileName ?? "none"}
                onRemapped={() => void loadOverview()}
              />

              <button
                type="button"
                disabled={loading}
                onClick={handleRunMrp}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" />
                MRP 실행
              </button>

              {(!visibleSubTabs || visibleSubTabs.includes("deductions")) && (
                <button
                  type="button"
                  onClick={() => setSubTab("deductions")}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50"
                >
                  사급 차감 화면으로 →
                </button>
              )}
            </div>
          </div>

          {/* Create Production Order Form */}
          <form
            onSubmit={handleCreateProdOrder}
            className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs"
          >
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                <Plus className="h-4 w-4 text-violet-600" />
                신규 생산발주 등록 (DRAFT)
              </h3>
              <div className="flex items-center gap-2">
                {pdfDraft && (
                  <button
                    type="button"
                    onClick={() => setPdfDraft(null)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                  >
                    <X className="h-3.5 w-3.5" />
                    PDF 초안 닫기
                  </button>
                )}
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100">
                  <FileText className="h-3.5 w-3.5" />
                  발주요청서 PDF 자동 입력 (.pdf)
                  <input
                    type="file"
                    accept=".pdf,application/pdf"
                    className="hidden"
                    disabled={loading}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.currentTarget.value = "";
                      handleParsePoPdf(f);
                    }}
                  />
                </label>
              </div>
            </div>

            {pdfDraft ? (
              <div className="space-y-3 rounded-lg border border-indigo-200 bg-indigo-50/40 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-100 pb-2.5">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="rounded bg-indigo-600 px-2 py-0.5 text-[11px] font-bold text-white">
                      PDF 자동 추출
                    </span>
                    <span className="font-semibold text-slate-900">{pdfDraft.fileName}</span>
                    {pdfDraft.customerName && (
                      <span className="rounded bg-white px-2 py-0.5 text-[11px] text-slate-700 ring-1 ring-slate-200">
                        발주처: {pdfDraft.customerName}
                        {pdfDraft.businessNo ? ` (${pdfDraft.businessNo})` : ""}
                      </span>
                    )}
                    {pdfDraft.deliveryLocation && (
                      <span className="rounded bg-white px-2 py-0.5 text-[11px] text-slate-700 ring-1 ring-slate-200">
                        납품처: {pdfDraft.deliveryLocation}
                      </span>
                    )}
                  </div>
                </div>

                {pdfDraft.warnings && pdfDraft.warnings.length > 0 && (
                  <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600" />
                    <div className="space-y-0.5">
                      {pdfDraft.warnings.map((w, wi) => (
                        <div key={wi}>{w}</div>
                      ))}
                    </div>
                  </div>
                )}

                {pdfDraft.note && (
                  <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                    <div>
                      <span className="font-bold">특이사항(비고): </span>
                      {pdfDraft.note}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600">생산발주번호</label>
                    <input
                      type="text"
                      value={poNo}
                      onChange={(e) => setPoNo(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600">제조소</label>
                    <select
                      value={mfrId}
                      onChange={(e) => setMfrId(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                      required
                    >
                      <option value="">선택...</option>
                      {(data?.manufacturers ?? []).map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name} ({m.code})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600">발주일(발행일)</label>
                    <input
                      type="date"
                      value={orderedOn}
                      onChange={(e) => setOrderedOn(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600">납기요청일</label>
                    <input
                      type="date"
                      value={dueDate}
                      onChange={(e) => setDueDate(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                      required
                    />
                  </div>
                </div>

                <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
                      <tr>
                        <th className="px-2.5 py-2">순번</th>
                        <th className="px-2.5 py-2">PDF 원품명 / 규격</th>
                        <th className="px-2.5 py-2">매칭 완제품 품번</th>
                        <th className="px-2.5 py-2 text-right">발주수량 (EA)</th>
                        <th className="px-2.5 py-2 text-right">PCS / CT</th>
                        <th className="px-2.5 py-2">상태</th>
                        <th className="px-2.5 py-2">삭제</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {pdfDraft.lines.map((line, idx) => {
                        const codeTrim = line.finishedItemCode.trim();
                        const liveBomStatus: "EFFECTIVE" | "PENDING" | "NONE" = !codeTrim
                          ? "NONE"
                          : (data?.bomVersions ?? []).some(
                                (v) => v.finishedItemCode === codeTrim && v.status === "EFFECTIVE"
                              )
                            ? "EFFECTIVE"
                            : (data?.bomVersions ?? []).some(
                                  (v) =>
                                    v.finishedItemCode === codeTrim &&
                                    (v.status === "DRAFT" || v.status === "APPROVED")
                                )
                              ? "PENDING"
                              : line.bomStatus ?? "NONE";
                        const invalidQty = !Number.isInteger(line.orderQty) || line.orderQty <= 0;

                        return (
                          <tr
                            key={`${line.lineNo}-${idx}`}
                            className={invalidQty || line.needsQtyReview ? "bg-amber-50/50" : undefined}
                          >
                            <td className="px-2.5 py-2 font-mono text-slate-500">{idx + 1}</td>
                            <td className="px-2.5 py-2">
                              <div className="font-semibold text-slate-900">{line.rawName}</div>
                              <div className="text-[11px] text-slate-500">{line.spec || "-"}</div>
                            </td>
                            <td className="px-2.5 py-2">
                              <input
                                type="text"
                                list="m7-finished-items"
                                value={line.finishedItemCode}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setPdfDraft((prev) =>
                                    prev
                                      ? {
                                          ...prev,
                                          lines: prev.lines.map((l, i) =>
                                            i === idx
                                              ? {
                                                  ...l,
                                                  finishedItemCode: val,
                                                  matched: Boolean(val.trim()),
                                                  matchReason: val.trim() ? "수동 입력" : "품번 미입력",
                                                }
                                              : l
                                          ),
                                        }
                                      : prev
                                  );
                                }}
                                placeholder="품번 입력/선택"
                                className="w-40 rounded border border-slate-300 px-2 py-1 font-mono text-xs"
                                required
                              />
                              <div className="mt-0.5 text-[10px] text-slate-500">{line.matchReason}</div>
                            </td>
                            <td className="px-2.5 py-2 text-right">
                              <input
                                type="number"
                                min={1}
                                step={1}
                                value={line.orderQty > 0 ? line.orderQty : ""}
                                placeholder="EA 입력"
                                onChange={(e) => {
                                  const parsedNum = Number(e.target.value);
                                  const nextQty = Number.isInteger(parsedNum) && parsedNum > 0 ? parsedNum : 0;
                                  setPdfDraft((prev) =>
                                    prev
                                      ? {
                                          ...prev,
                                          lines: prev.lines.map((l, i) =>
                                            i === idx
                                              ? {
                                                  ...l,
                                                  orderQty: nextQty,
                                                  needsQtyReview: nextQty <= 0,
                                                  qtyWarning: nextQty > 0 ? null : l.qtyWarning,
                                                }
                                              : l
                                          ),
                                        }
                                      : prev
                                  );
                                }}
                                className={`w-24 rounded border px-2 py-1 text-right text-xs font-semibold ${
                                  invalidQty
                                    ? "border-rose-400 bg-rose-50 text-rose-900"
                                    : "border-slate-300 bg-white"
                                }`}
                                required
                              />
                              {line.qtyWarning && (
                                <div className="mt-0.5 max-w-[210px] space-y-1 text-left text-[10px] font-medium text-amber-800">
                                  <div>{line.qtyWarning}</div>
                                  {line.needsQtyReview && line.orderQty > 0 && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setPdfDraft((prev) =>
                                          prev
                                            ? {
                                                ...prev,
                                                lines: prev.lines.map((l, i) =>
                                                  i === idx
                                                    ? { ...l, needsQtyReview: false, qtyWarning: null }
                                                    : l
                                                ),
                                              }
                                            : prev
                                        )
                                      }
                                      className="rounded bg-amber-600 px-1.5 py-0.5 text-[10px] font-semibold text-white hover:bg-amber-700"
                                    >
                                      수량 확인 완료
                                    </button>
                                  )}
                                </div>
                              )}
                            </td>
                            <td className="px-2.5 py-2 text-right text-[11px] text-slate-600">
                              {line.pcs ? `${line.pcs.toLocaleString("ko-KR")} pcs` : "-"}
                              {line.ct ? ` / ${line.ct} CT` : ""}
                            </td>
                            <td className="px-2.5 py-2">
                              {liveBomStatus === "EFFECTIVE" ? (
                                <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                                  적용중 BOM
                                </span>
                              ) : liveBomStatus === "PENDING" ? (
                                <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                                  미승인 BOM
                                </span>
                              ) : (
                                <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-semibold text-rose-800">
                                  BOM 미등록
                                </span>
                              )}
                            </td>
                            <td className="px-2.5 py-2">
                              <button
                                type="button"
                                onClick={() =>
                                  setPdfDraft((prev) =>
                                    prev
                                      ? { ...prev, lines: prev.lines.filter((_, i) => i !== idx) }
                                      : prev
                                  )
                                }
                                className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                                title="라인 삭제"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="flex items-center justify-end gap-2">
                  {pdfDraft.partialParseBlocked && (
                    <span className="text-[11px] font-semibold text-rose-700">
                      PDF 일부만 읽혔을 수 있어 일괄 등록이 차단되었습니다. 원본 확인 후 수동 등록하세요.
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={loading || pdfDraft.lines.length === 0}
                    onClick={() =>
                      handlePreviewRequirements(
                        `PDF 초안 ${poNo}`,
                        pdfDraft.lines.map((l) => ({ finishedItemCode: l.finishedItemCode, orderQty: Number(l.orderQty) })),
                        mfrId
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-300 bg-white px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-50 disabled:opacity-50"
                  >
                    <Boxes className="h-3.5 w-3.5" />
                    BOM 소요량 미리보기
                  </button>
                  <button
                    type="submit"
                    value="CONFIRM"
                    disabled={loading || pdfCannotSubmit}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-4 py-2 text-xs font-bold text-white hover:bg-violet-700 disabled:opacity-50"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    생산발주 확정 &amp; MRP 계산
                  </button>
                  <button type="submit" value="DRAFT" disabled={loading || pdfCannotSubmit}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 disabled:opacity-50">
                    임시 저장(초안)
                  </button>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-6">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600">생산발주번호</label>
                  <input
                    type="text"
                    value={poNo}
                    onChange={(e) => setPoNo(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                    required
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600">제조소</label>
                  <select
                    value={mfrId}
                    onChange={(e) => setMfrId(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                    required
                  >
                    <option value="">선택...</option>
                    {(data?.manufacturers ?? []).map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} ({m.code})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-semibold text-slate-600">완제품 품번</label>
                  <input
                    type="text"
                    list="m7-finished-items"
                    value={fgCode}
                    onChange={(e) => setFgCode(e.target.value)}
                    placeholder="예: MJPI000301C1"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
                    required
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600">발주수량 (EA)</label>
                  <input
                    type="number"
                    min={1}
                    value={orderQty}
                    onChange={(e) => setOrderQty(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                    required
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600">납기일</label>
                  <div className="mt-1 flex gap-1.5">
                    <input
                      type="date"
                      value={dueDate}
                      onChange={(e) => setDueDate(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs"
                      required
                    />
                  </div>
                </div>
                <div className="flex flex-wrap justify-end gap-2 sm:col-span-6">
                  <button type="submit" value="CONFIRM" disabled={loading}
                    className="rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-50">
                    생산발주 확정 &amp; MRP 계산
                  </button>
                  <button type="submit" value="DRAFT" disabled={loading}
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 disabled:opacity-50">
                    임시 저장(초안)
                  </button>
                </div>
                <div className="flex justify-end sm:col-span-6">
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() =>
                      handlePreviewRequirements(
                        `${fgCode || "완제품"} ${Number(orderQty).toLocaleString("ko-KR")}EA (등록 전)`,
                        [{ finishedItemCode: fgCode, orderQty: Number(orderQty) }],
                        mfrId
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-300 bg-white px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-50 disabled:opacity-50"
                  >
                    <Boxes className="h-3.5 w-3.5" />
                    등록 전 BOM 소요량 미리보기
                  </button>
                </div>
              </div>
            )}

            <datalist id="m7-finished-items">
              {(data?.finishedItems ?? []).map((it) => (
                <option key={it.id} value={it.ecountCode ?? ""}>
                  {it.name}
                </option>
              ))}
            </datalist>
          </form>

          {/* BOM requirement preview */}
          {preview && (
            <div className="rounded-xl border border-indigo-200 bg-white p-4 shadow-xs">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Boxes className="h-4 w-4 text-indigo-600" />
                  <h4 className="text-sm font-bold text-slate-900">BOM 소요량 미리보기</h4>
                  <span className="text-xs text-slate-600">{preview.title}</span>
                  {preview.manufacturerName && (
                    <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-700">
                      제조소: {preview.manufacturerName}
                    </span>
                  )}
                  <span className="text-[11px] text-slate-500">저장되지 않는 계산입니다. MRP에는 라인 확정 후 반영됩니다.</span>
                </div>
                <button
                  type="button"
                  onClick={() => setPreview(null)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-50"
                >
                  <X className="h-3.5 w-3.5" />
                  닫기
                </button>
              </div>

              <div className="mb-3 flex flex-wrap gap-2">
                {preview.products.map((p, i) => (
                  <div
                    key={`${p.finishedItemCode}-${i}`}
                    className={`rounded-lg border px-2.5 py-1.5 text-[11px] ${
                      p.lines.length === 0
                        ? "border-rose-200 bg-rose-50 text-rose-800"
                        : p.exact
                          ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                          : "border-amber-200 bg-amber-50 text-amber-900"
                    }`}
                  >
                    <div className="font-semibold">
                      {p.finishedItemName ?? p.finishedItemCode}
                      {p.finishedItemSpec ? ` (${p.finishedItemSpec})` : ""} · {p.orderQty.toLocaleString("ko-KR")}EA
                    </div>
                    <div>
                      {p.lines.length === 0
                        ? p.errors[0]?.message ?? "BOM 없음"
                        : p.exact
                          ? "확정 기준과 같은 계산"
                          : `추정치(BOM 단위 비례) — ${p.errors[0]?.message ?? "제조소를 선택하면 정확히 계산합니다"}`}
                    </div>
                  </div>
                ))}
              </div>

              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
                    <tr>
                      <th className="px-3 py-2">자재</th>
                      <th className="px-3 py-2 text-right">필요 수량</th>
                      <th className="px-3 py-2">단위</th>
                      <th className="px-3 py-2">원인 완제품</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {preview.materials.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="px-3 py-6 text-center text-slate-400">
                          계산할 수 있는 BOM이 없습니다.
                        </td>
                      </tr>
                    ) : (
                      preview.materials.map((m) => (
                        <tr key={`${m.materialItemCode}-${m.unit}`}>
                          <td className="px-3 py-1.5">
                            <div className="font-semibold text-slate-900">{m.materialItemName ?? m.materialItemCode}</div>
                            <div className="font-mono text-[11px] text-slate-500">{m.materialItemCode}</div>
                          </td>
                          <td className="px-3 py-1.5 text-right font-bold text-indigo-700">
                            {m.qty.toLocaleString("ko-KR", { maximumFractionDigits: 3 })}
                          </td>
                          <td className="px-3 py-1.5 text-slate-600">{m.unit}</td>
                          <td className="px-3 py-1.5 text-[11px] text-slate-600">
                            {m.sources
                              .map((s) => {
                                const p = preview.products.find((x) => x.finishedItemCode === s.finishedItemCode);
                                return `${p?.finishedItemName ?? s.finishedItemCode}${p?.finishedItemSpec ? `(${p.finishedItemSpec})` : ""} ${s.qty.toLocaleString("ko-KR", { maximumFractionDigits: 3 })}`;
                              })
                              .join(" · ")}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Production Order Lines Table */}
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
            <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
              <h4 className="text-xs font-bold text-slate-700">생산발주 라인 · 확정 스냅숏 · 생산완료</h4>
              <button
                type="button"
                disabled={loading}
                onClick={handleRunMrp}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" />
                MRP 소요량 네팅 실행
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
                  <tr>
                    <th className="px-3 py-2">발주번호</th>
                    <th className="px-3 py-2">제조소</th>
                    <th className="px-3 py-2">완제품 품번</th>
                    <th className="px-3 py-2 text-right">발주 / 완료</th>
                    <th className="px-3 py-2">납기일</th>
                    <th className="px-3 py-2">상태</th>
                    <th className="px-3 py-2">스냅숏</th>
                    <th className="px-3 py-2">실행 액션</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredProdOrders.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                        {hasActiveFilter
                          ? "필터·검색 조건에 맞는 생산발주가 없습니다."
                          : "등록된 생산발주가 없습니다. 위 양식에서 생산발주를 등록하세요."}
                      </td>
                    </tr>
                  ) : (
                    filteredProdOrders.flatMap((po) =>
                      po.lines.map((l) => (
                        <tr key={l.id} className="hover:bg-slate-50/60">
                          <td className="px-3 py-2 font-mono font-semibold text-slate-900">
                            <div>
                              {po.orderNo}-{l.lineNo}
                            </div>
                            {po.customerOrder && (
                              <div className="mt-0.5 font-sans text-[10px] font-medium text-indigo-700">
                                원본 주문: {po.customerOrder.orderNo} ({po.customerOrder.customerName})
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2">{po.manufacturer.name}</td>
                          <td className="px-3 py-2">
                            <div className="font-semibold text-slate-900">
                              {l.finishedItemName ?? l.finishedItemCode}
                              {l.finishedItemSpec && (
                                <span className="ml-1 text-[10px] font-normal text-slate-500">
                                  ({l.finishedItemSpec})
                                </span>
                              )}
                            </div>
                            <div className="font-mono text-[11px] text-slate-500">{l.finishedItemCode}</div>
                          </td>
                          <td className="px-3 py-2 text-right">
                            {l.orderQty.toLocaleString("ko-KR")} /{" "}
                            <span className="font-semibold text-emerald-700">
                              {l.completedQty.toLocaleString("ko-KR")}
                            </span>
                          </td>
                          <td className="px-3 py-2">{l.dueDate}</td>
                          <td className="px-3 py-2">
                            <span
                              className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                                STATUS_BADGE[l.status] ?? "bg-slate-100 text-slate-700"
                              }`}
                            >
                              {STATUS_LABEL[l.status] ?? l.status}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-slate-600">
                            {l.activeSnapshotId ? `ACTIVE (${l.activeSnapshotLineCount}행)` : "미고정"}
                          </td>
                          <td className="px-3 py-2">
                            {l.status === "DRAFT" ? (
                              <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={loading}
                                  onClick={() => handleConfirmLine(l.id)}
                                  className="rounded bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                                >
                                  라인 확정 · MRP 계산
                                </button>
                                <button
                                  type="button"
                                  disabled={loading}
                                  onClick={() =>
                                    handlePreviewRequirements(
                                      `${po.orderNo}-${l.lineNo} (초안)`,
                                      [{ finishedItemCode: l.finishedItemCode, orderQty: l.orderQty }],
                                      po.manufacturer.id
                                    )
                                  }
                                  className="rounded border border-indigo-300 bg-white px-2 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-50 disabled:opacity-50"
                                >
                                  소요량
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setTraceLineId(l.id)}
                                  className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                                >
                                  이력 추적
                                </button>
                                <button
                                  type="button"
                                  disabled={loading}
                                  onClick={() => handleDeleteDraftLine(l.id, `${po.orderNo}-${l.lineNo}`)}
                                  className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
                                  title="초안 라인 삭제"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            ) : l.status === "CONFIRMED" || l.status === "IN_PRODUCTION" ? (
                              <div className="space-y-1.5">
                                <div className="flex items-center gap-1.5">
                                  <input
                                    type="text"
                                    placeholder="LOT (선택)"
                                    value={compLotMap[l.id] ?? ""}
                                    onChange={(e) =>
                                      setCompLotMap((prev) => ({ ...prev, [l.id]: e.target.value }))
                                    }
                                    className="w-28 rounded border border-slate-300 px-2 py-1 font-mono text-xs"
                                  />
                                  <input
                                    type="number"
                                    placeholder="완료 EA"
                                    value={compQtyMap[l.id] ?? ""}
                                    onChange={(e) =>
                                      setCompQtyMap((prev) => ({ ...prev, [l.id]: e.target.value }))
                                    }
                                    className="w-24 rounded border border-slate-300 px-2 py-1 text-xs"
                                  />
                                  <button
                                    type="button"
                                    disabled={loading}
                                    onClick={() => handleRegisterCompletion(l.id)}
                                    className="rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                                  >
                                    완료 등록
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setTraceLineId(l.id)}
                                    className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                                  >
                                    이력 추적
                                  </button>
                                </div>
                                {(() => {
                                  const correctable = getCorrectableCompletions(l.completions);
                                  if (correctable.length === 0) return null;
                                  const latest = correctable[correctable.length - 1];
                                  return (
                                    <button
                                      type="button"
                                      disabled={loading}
                                      onClick={() =>
                                        setCorrTarget({
                                          lineId: l.id,
                                          completionId: latest.id,
                                          origQty: latest.qty,
                                          lotNo: latest.lotNo,
                                          qty: String(latest.qty),
                                          date: kstTodayIso(),
                                          error: null,
                                          candidates: correctable.map((c) => ({
                                            id: c.id,
                                            seq: c.seq,
                                            qty: c.qty,
                                            completedOn: c.completedOn,
                                            lotNo: c.lotNo,
                                          })),
                                        })
                                      }
                                      className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-50"
                                    >
                                      수량 정정 ({correctable.length}건)
                                    </button>
                                  );
                                })()}
                              </div>
                            ) : (
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-[11px] text-slate-400">완료됨</span>
                                <button
                                  type="button"
                                  onClick={() => setTraceLineId(l.id)}
                                  className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-50"
                                >
                                  이력 추적
                                </button>
                                {(() => {
                                  const correctable = getCorrectableCompletions(l.completions);
                                  if (correctable.length === 0) return null;
                                  const latest = correctable[correctable.length - 1];
                                  return (
                                    <button
                                      type="button"
                                      disabled={loading}
                                      onClick={() =>
                                        setCorrTarget({
                                          lineId: l.id,
                                          completionId: latest.id,
                                          origQty: latest.qty,
                                          lotNo: latest.lotNo,
                                          qty: String(latest.qty),
                                          date: kstTodayIso(),
                                          error: null,
                                          candidates: correctable.map((c) => ({
                                            id: c.id,
                                            seq: c.seq,
                                            qty: c.qty,
                                            completedOn: c.completedOn,
                                            lotNo: c.lotNo,
                                          })),
                                        })
                                      }
                                      className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-50"
                                    >
                                      수량 정정 ({correctable.length}건)
                                    </button>
                                  );
                                })()}
                              </div>
                            )}
                          </td>
                        </tr>
                      ))
                    )
                  )}
                </tbody>
              </table>
            </div>
            {corrTarget && (
              <div className="border-t border-indigo-200 bg-indigo-50/70 px-4 py-3 text-xs text-slate-900">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-indigo-900">생산완료 수량 정정</span>
                  <select
                    aria-label="정정할 완료 기록 선택"
                    value={corrTarget.completionId}
                    onChange={(e) => {
                      const picked = corrTarget.candidates.find((c) => c.id === e.target.value);
                      if (!picked) return;
                      setCorrTarget((prev) =>
                        prev
                          ? {
                              ...prev,
                              completionId: picked.id,
                              origQty: picked.qty,
                              lotNo: picked.lotNo,
                              qty: String(picked.qty),
                              error: null,
                            }
                          : null
                      );
                    }}
                    className="rounded border border-indigo-300 bg-white px-2 py-1 text-xs"
                  >
                    {corrTarget.candidates.map((c) => (
                      <option key={c.id} value={c.id}>
                        #{c.seq} · {c.completedOn} · {c.qty.toLocaleString("ko-KR")}EA
                        {c.lotNo ? ` · LOT ${c.lotNo}` : ""}
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min={1}
                    placeholder="정정 수량 (EA)"
                    value={corrTarget.qty}
                    onChange={(e) =>
                      setCorrTarget((prev) => (prev ? { ...prev, qty: e.target.value, error: null } : null))
                    }
                    className="w-28 rounded border border-indigo-300 bg-white px-2 py-1 text-xs"
                  />
                  <input
                    type="date"
                    value={corrTarget.date}
                    onChange={(e) =>
                      setCorrTarget((prev) => (prev ? { ...prev, date: e.target.value, error: null } : null))
                    }
                    className="rounded border border-indigo-300 bg-white px-2 py-1 text-xs"
                  />
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void handleCorrectCompletion()}
                    className="rounded bg-indigo-600 px-3 py-1 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    정정 확정
                  </button>
                  <button
                    type="button"
                    onClick={() => setCorrTarget(null)}
                    className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    취소
                  </button>
                </div>
                {corrTarget.error && (
                  <p className="mt-1.5 font-semibold text-rose-700">{corrTarget.error}</p>
                )}
              </div>
            )}
            {pendingCompletionWarn && (
              <div className="border-t border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-950">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-bold">
                      미입고 사급 자재 {pendingCompletionWarn.unreceivedItems.length}건 존재 — 완료 등록 확인
                    </p>
                    <p className="mt-0.5 text-[11px] text-amber-900">
                      {pendingCompletionWarn.manufacturerName}에 미입고 사급 자재(
                      {pendingCompletionWarn.unreceivedItems
                        .slice(0, 4)
                        .map((i) => `${i.materialItemId} ${i.openPurchase.toLocaleString("ko-KR")}`)
                        .join(", ")}
                      {pendingCompletionWarn.unreceivedItems.length > 4
                        ? ` 외 ${pendingCompletionWarn.unreceivedItems.length - 4}건`
                        : ""}
                      )가 남아 있습니다. 입고 확인 없이 {pendingCompletionWarn.qty.toLocaleString("ko-KR")} EA (LOT{" "}
                      {pendingCompletionWarn.lotNo})를 완료 등록하면 음수 재고 예외가 발생할 수 있습니다.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => void handleRegisterCompletion(pendingCompletionWarn.lineId, true)}
                      className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                    >
                      그래도 완료 등록
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingCompletionWarn(null)}
                      className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                    >
                      취소
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Latest MRP Result Table (Grouped by Production Order + Filters + Urgency + Bulk Split) */}
          <MrpResultPanel
            latestMrpRun={data?.latestMrpRun ?? null}
            manufacturers={data?.manufacturers ?? []}
            vendors={data?.vendors ?? []}
            mfrNameById={mfrNameById}
            globalSearchQuery={searchQuery}
            draftLineCount={draftLineCount}
            loading={loading}
            mrpSelected={mrpSelected}
            setMrpSelected={setMrpSelected}
            vendorPick={vendorPick}
            setVendorPick={setVendorPick}
            pricePick={pricePick}
            setPricePick={setPricePick}
            deliveryDate={deliveryDate}
            setDeliveryDate={setDeliveryDate}
            mrpNotice={mrpNotice}
            onAdoptMrp={handleAdoptMrp}
          />
        </div>
      )}

      {/* SUB-TAB 3: CONSUMPTION DEDUCTIONS & RECONCILIATION ISSUES */}
      {subTab === "deductions" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
            <div>
              <h3 className="text-sm font-bold text-slate-900">WT 사급재고 차감 엑셀 내보내기 (ECOUNT)</h3>
              <p className="text-xs text-slate-500">
                SCM은 ECOUNT를 직접 수정하지 않고 차감 엑셀을 생성합니다(FF-19). ECOUNT 업로드 후 아래에서 반영 완료를 확인하세요.
              </p>
            </div>
            <button
              type="button"
              disabled={loading || (pendingPostingCount === 0 && interruptedExportCount === 0)}
              onClick={() => handleExportDeductions()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              {interruptedExportCount > 0
                ? `중단된 차감 엑셀 복구 (${interruptedExportCount}개 배치)`
                : `ECOUNT 차감 엑셀 다운로드 (${pendingPostingCount}건 대기)`}
            </button>
          </div>

          {/* Export Batches */}
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
            <div className="border-b border-slate-100 px-4 py-3">
              <h4 className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600" />
                차감 엑셀 내보내기 배치 이력
              </h4>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
                  <tr>
                    <th className="px-3 py-2">배치 ID</th>
                    <th className="px-3 py-2 text-right">행 수</th>
                    <th className="px-3 py-2">생성자 / 일시</th>
                    <th className="px-3 py-2">ECOUNT 반영 상태</th>
                    <th className="px-3 py-2">액션</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(data?.exportBatches ?? []).length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-6 text-center text-slate-400">
                        내보낸 차감 엑셀 배치가 없습니다.
                      </td>
                    </tr>
                  ) : (
                    (data?.exportBatches ?? []).map((b) => (
                      <tr key={b.id} className="hover:bg-slate-50/60">
                        <td className="px-3 py-2 font-mono text-[11px]">{b.id}</td>
                        <td className="px-3 py-2 text-right">{b.rowCount}</td>
                        <td className="px-3 py-2">
                          {b.createdBy} · {kstDateTime(b.createdAt)}
                        </td>
                        <td className="px-3 py-2">
                          {b.confirmedAt ? (
                            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                              반영 완료 ({b.confirmedBy})
                            </span>
                          ) : (
                            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                              {b.fileSha256.startsWith("pending:") ? "생성 중단" : "미확인 (EXPORTED)"}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex flex-wrap items-center gap-2">
                            {b.downloadAvailable && (
                              <button
                                type="button"
                                disabled={loading}
                                onClick={() => handleExportDeductions(b.id)}
                                className="rounded border border-slate-300 px-2.5 py-1 text-[11px] font-semibold disabled:opacity-50"
                              >
                                다시 다운로드
                              </button>
                            )}
                            {!b.confirmedAt && !b.fileSha256.startsWith("pending:") ? (
                              <button
                                type="button"
                                disabled={loading}
                                onClick={() => handleConfirmExport(b.id)}
                                className="rounded bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                              >
                                ECOUNT 반영 완료 확인
                              </button>
                            ) : (
                              <span className="text-[11px] text-slate-400">
                                {b.confirmedAt ? kstDateTime(b.confirmedAt) : "차감 엑셀 생성 필요"}
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Consumption Postings */}
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
            <div className="border-b border-slate-100 px-4 py-3">
              <h4 className="text-xs font-bold text-slate-700">사급재고 차감 전기 내역 (Append-Only)</h4>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
                  <tr>
                    <th className="px-3 py-2">전기일</th>
                    <th className="px-3 py-2">창고코드</th>
                    <th className="px-3 py-2">자재 품번</th>
                    <th className="px-3 py-2 text-right">차감 수량</th>
                    <th className="px-3 py-2">단위</th>
                    <th className="px-3 py-2">상태</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredPostings.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-6 text-center text-slate-400">
                        {q
                          ? "검색 조건에 맞는 차감 전기가 없습니다."
                          : "생성된 차감 전기가 없습니다. 생산완료를 등록하면 자동 생성됩니다."}
                      </td>
                    </tr>
                  ) : (
                    filteredPostings.map((p) => (
                      <tr key={p.id} className="hover:bg-slate-50/60">
                        <td className="px-3 py-2">{p.postingDate}</td>
                        <td className="px-3 py-2 font-mono">{p.warehouseCode}</td>
                        <td className="px-3 py-2">
                          <div className="font-semibold text-slate-900">
                            {p.materialItemName ?? p.materialItemCode}
                          </div>
                          <div className="font-mono text-[11px] text-slate-500">{p.materialItemCode}</div>
                        </td>
                        <td className="px-3 py-2 text-right font-semibold">
                          {Number(p.qty).toLocaleString("ko-KR")}
                        </td>
                        <td className="px-3 py-2">{p.unit}</td>
                        <td className="px-3 py-2">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                              STATUS_BADGE[p.status] ?? "bg-slate-100 text-slate-700"
                            }`}
                          >
                            {STATUS_LABEL[p.status] ?? p.status}
                          </span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Reconciliation Issues */}
          {(data?.issues ?? []).length > 0 && (
            <div className="overflow-hidden rounded-xl border border-rose-200 bg-white shadow-xs">
              <div className="border-b border-rose-100 bg-rose-50/60 px-4 py-3">
                <h4 className="flex items-center gap-1.5 text-xs font-bold text-rose-800">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  재고 대조·예외 알림 ({data?.issues.length}건)
                </h4>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600">
                    <tr>
                      <th className="px-3 py-2">유형</th>
                      <th className="px-3 py-2">창고</th>
                      <th className="px-3 py-2">자재 품번</th>
                      <th className="px-3 py-2 text-right">예상 / 실재고</th>
                      <th className="px-3 py-2">상태</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(data?.issues ?? []).map((i) => (
                      <tr key={i.id}>
                        <td className="px-3 py-2 font-mono font-semibold text-rose-700">{i.kind}</td>
                        <td className="px-3 py-2 font-mono">{i.warehouseCode}</td>
                        <td className="px-3 py-2">
                          <div className="font-semibold text-slate-900">
                            {i.materialItemName ?? i.materialItemCode}
                          </div>
                          <div className="font-mono text-[11px] text-slate-500">{i.materialItemCode}</div>
                        </td>
                        <td className="px-3 py-2 text-right">
                          {i.expectedQty ?? "-"} / {i.actualQty ?? "-"}
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                              STATUS_BADGE[i.status] ?? "bg-slate-100 text-slate-700"
                            }`}
                          >
                            {STATUS_LABEL[i.status] ?? i.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
      {traceLineId && (
        <ProductionLineTraceModal
          lineId={traceLineId}
          onClose={() => setTraceLineId(null)}
        />
      )}
    </div>
  );
}
