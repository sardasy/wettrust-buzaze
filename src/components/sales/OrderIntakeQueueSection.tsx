"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileText,
  Inbox,
  Loader2,
  Mail,
  RefreshCw,
  ScanText,
  XCircle,
} from "lucide-react";
import { MailCollectorStatusCard } from "./MailCollectorStatusCard";

interface QueueDiffItem {
  field: string;
  label: string;
  existingValue: string;
  incomingValue: string;
}

interface QueueItemView {
  id: string;
  sourceType: "DIRECT_UPLOAD" | "MAIL_PDF" | "MAIL_BODY" | "BOARD_LINK";
  sourceRef: string | null;
  senderAddress: string | null;
  mailSubject: string | null;
  mailBody: string | null;
  receivedAt: string;
  spfDkimStatus: "PASS" | "WARN" | "FAIL" | "NOT_APPLICABLE";
  documentId: string | null;
  document: { id: string; fileName: string; sha256: string; sizeBytes: number } | null;
  status:
    | "READY_TO_ACCEPT"
    | "NEEDS_PARSE_REVIEW"
    | "NEEDS_BODY_REVIEW"
    | "NEEDS_CHANGE_CONFIRM"
    | "NEEDS_PRODUCTION_ADJUST"
    | "ACCEPTED"
    | "DUPLICATE_LINKED"
    | "CHANGE_CONFIRMED"
    | "EXCLUDED";
  customerKey: string | null;
  customerName: string | null;
  businessNo: string | null;
  orderNo: string | null;
  dueDate: string | null;
  dueDateRaw: string | null;
  hasSplitDelivery: boolean;
  hasMonthOnlyDue: boolean;
  partialParseBlocked: boolean;
  parseWarnings: string[];
  parsedSnapshot?: {
    ocrUsed?: boolean;
    lines?: Array<{
      lineNo?: number;
      rawName?: string;
      spec?: string;
      pcs?: number | null;
      ea?: number | null;
      ct?: number | null;
      finishedItemCode?: string;
    }>;
  } | null;
  diffSummary: {
    kind?: string;
    existingOrderStatus?: string;
    productionOrderNo?: string;
    originalDiffs?: QueueDiffItem[];
    confirmedDiffs?: QueueDiffItem[];
  } | null;
  linkedCustomerOrder: {
    id: string;
    orderNo: string;
    customerName: string;
    status: string;
    dueDate: string;
  } | null;
  linkedProductionOrder: {
    id: string;
    orderNo: string;
    orderedOn: string;
  } | null;
  resolutionAction: "APPLIED" | "ORDER_CANCELLED" | "REJECTED" | "PRODUCTION_ADJUSTED" | null;
  resolutionReason: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
}

const QUEUE_STATUS_META: Record<QueueItemView["status"], { label: string; cls: string }> = {
  READY_TO_ACCEPT: { label: "접수 가능", cls: "bg-emerald-100 text-emerald-800" },
  NEEDS_PARSE_REVIEW: { label: "파싱 확인 필요", cls: "bg-amber-100 text-amber-800" },
  NEEDS_BODY_REVIEW: { label: "본문 확인 필요", cls: "bg-purple-100 text-purple-800" },
  NEEDS_CHANGE_CONFIRM: { label: "변경·취소 확인", cls: "bg-rose-100 text-rose-800" },
  NEEDS_PRODUCTION_ADJUST: { label: "생산발주 조정 필요", cls: "bg-orange-100 text-orange-800" },
  ACCEPTED: { label: "접수 완료", cls: "bg-sky-100 text-sky-800" },
  DUPLICATE_LINKED: { label: "중복 연결", cls: "bg-slate-100 text-slate-700" },
  CHANGE_CONFIRMED: { label: "변경·취소 확인 완료", cls: "bg-indigo-100 text-indigo-800" },
  EXCLUDED: { label: "제외", cls: "bg-slate-200 text-slate-600" },
};

type OrderChangeAction = "APPLY" | "CANCEL_ORDER" | "REJECT" | "PRODUCTION_ADJUSTED";

const RESOLUTION_LABEL: Record<NonNullable<QueueItemView["resolutionAction"]>, string> = {
  APPLIED: "주문에 적용됨",
  ORDER_CANCELLED: "주문 취소됨",
  REJECTED: "기각 (주문 유지)",
  PRODUCTION_ADJUSTED: "생산발주 조정 완료",
};

const SOURCE_LABEL: Record<QueueItemView["sourceType"], string> = {
  DIRECT_UPLOAD: "직접 업로드",
  MAIL_PDF: "메일 PDF",
  MAIL_BODY: "메일 본문",
  BOARD_LINK: "게시판 링크",
};

export function OrderIntakeQueueSection({
  onOrderAccepted,
}: {
  onOrderAccepted: () => void;
}) {
  const [items, setItems] = useState<QueueItemView[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [includeClosed, setIncludeClosed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [reparsingById, setReparsingById] = useState<Record<string, boolean>>({});
  const [actionErrById, setActionErrById] = useState<Record<string, string>>({});
  const [actionOkById, setActionOkById] = useState<Record<string, string>>({});
  const [reasonById, setReasonById] = useState<Record<string, string>>({});
  const [linkOrderNoById, setLinkOrderNoById] = useState<Record<string, string>>({});
  const [changeNotice, setChangeNotice] = useState<string | null>(null);
  const [ecountOrderNoById, setEcountOrderNoById] = useState<Record<string, string>>({});
  const [confirmOriginalById, setConfirmOriginalById] = useState<Record<string, boolean>>({});
  const [confirmSplitById, setConfirmSplitById] = useState<Record<string, boolean>>({});
  const [manualOpenById, setManualOpenById] = useState<Record<string, boolean>>({});
  const [manualDraftById, setManualDraftById] = useState<
    Record<
      string,
      {
        orderNo: string;
        customerName: string;
        dueDate: string;
        finishedItemCode: string;
        rawName: string;
        eaQty: string;
      }
    >
  >({});
  const [uploadNotice, setUploadNotice] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  // Body-only cancel/change request form (P-4)
  const [showBodyForm, setShowBodyForm] = useState(false);
  const [bodySubject, setBodySubject] = useState("");
  const [bodyOrderNo, setBodyOrderNo] = useState("");
  const [bodyCustomer, setBodyCustomer] = useState("");
  const [bodyText, setBodyText] = useState("");
  const [bodyNotice, setBodyNotice] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const loadQueue = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/m7/intake-queue?includeClosed=${includeClosed}`, { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as { items: QueueItemView[]; counts: Record<string, number> };
      setItems(json.items ?? []);
      setCounts(json.counts ?? {});
    } finally {
      setLoading(false);
    }
  }, [includeClosed]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  const handleQueueEmlUpload = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setUploadNotice(null);
    setLoading(true);
    try {
      const fd = new FormData();
      for (const f of Array.from(fileList)) {
        fd.append("files", f);
      }
      const res = await fetch("/api/m7/intake-queue/eml", { method: "POST", body: fd });
      const json = await res.json();
      if (!res.ok) {
        setUploadNotice({ type: "err", text: json.message || "메일(.eml) 수집 실패" });
        return;
      }
      const results = (json.results ?? []) as Array<{
        fileName: string;
        ok: boolean;
        kind?: string;
        pdfResults?: Array<{ fileName: string; status?: string; error?: string }>;
        boardNotice?: { boardName: string; postNo: string; reused?: boolean };
        error?: string;
      }>;
      const pdfCount = results.reduce((s, r) => s + (r.pdfResults?.length ?? 0), 0);
      const boardCount = results.filter((r) => r.kind === "BOARD_LINK").length;
      const bodyCount = results.filter((r) => r.kind === "MAIL_BODY").length;
      const errCount = results.filter((r) => !r.ok).length;
      setUploadNotice({
        type: errCount > 0 ? "err" : "ok",
        text: `메일 ${results.length}통 수집 완료 — PDF 첨부 ${pdfCount}건 · 게시판 알림 ${boardCount}건 · 본문 요청 ${bodyCount}건${errCount > 0 ? ` · 오류 ${errCount}건` : ""}`,
      });
      await loadQueue();
    } catch (e) {
      setUploadNotice({ type: "err", text: e instanceof Error ? e.message : "메일 수집 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handleQueuePdfUpload = async (file: File | null) => {
    if (!file) return;
    setUploadNotice(null);
    setLoading(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("sourceType", "DIRECT_UPLOAD");
      const res = await fetch("/api/m7/intake-queue", { method: "POST", body: fd });
      const json = await res.json();
      if (!res.ok) {
        setUploadNotice({ type: "err", text: json.message || "대기 큐 등록 실패" });
        return;
      }
      if (json.suppressedExcluded) {
        setUploadNotice({
          type: "ok",
          text: `이미 '제외' 처리된 동일 파일(${file.name})입니다. 대기 큐에 재등록하지 않았습니다.`,
        });
      } else {
        const st = json.queueItem?.status as QueueItemView["status"] | undefined;
        setUploadNotice({
          type: "ok",
          text: `원본 PDF 저장 및 대기 큐 등록 완료 (${file.name} · 상태: ${st ? QUEUE_STATUS_META[st].label : "-"})`,
        });
      }
      await loadQueue();
    } catch (e) {
      setUploadNotice({ type: "err", text: e instanceof Error ? e.message : "업로드 오류" });
    } finally {
      setLoading(false);
    }
  };

  const handleRegisterBody = async () => {
    setBodyNotice(null);
    if (!bodySubject.trim() || !bodyText.trim()) {
      setBodyNotice({ type: "err", text: "제목과 본문 내용을 모두 입력하세요." });
      return;
    }
    setLoading(true);
    try {
      const res = await fetch("/api/m7/intake-queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceType: "MAIL_BODY",
          mailSubject: bodySubject.trim(),
          mailBody: bodyText.trim(),
          orderNo: bodyOrderNo.trim() || undefined,
          customerName: bodyCustomer.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setBodyNotice({ type: "err", text: json.message || "본문 요청 등록 실패" });
        return;
      }
      setBodySubject("");
      setBodyOrderNo("");
      setBodyCustomer("");
      setBodyText("");
      setShowBodyForm(false);
      setUploadNotice({ type: "ok", text: "본문 확인 요청이 대기 큐에 등록되었습니다." });
      await loadQueue();
    } finally {
      setLoading(false);
    }
  };

  const handleReparse = async (q: QueueItemView) => {
    setActionErrById((p) => ({ ...p, [q.id]: "" }));
    setActionOkById((p) => ({ ...p, [q.id]: "" }));
    setReparsingById((p) => ({ ...p, [q.id]: true }));
    try {
      const res = await fetch(`/api/m7/intake-queue/${q.id}/reparse`, { method: "POST" });
      const json = await res.json();
      if (!res.ok) {
        setActionErrById((p) => ({ ...p, [q.id]: json.message || "OCR 재추출 실패" }));
        return;
      }
      const lineCnt = json.parsed?.lines?.length ?? 0;
      const ocrUsed = Boolean(json.parsed?.ocrUsed);
      setActionOkById((p) => ({
        ...p,
        [q.id]: ocrUsed
          ? `OCR 자동 추출 완료 (${lineCnt}행 추출) — 원본 PDF와 대조 후 접수 확정하세요.`
          : `재파싱 완료 (${lineCnt}행 추출)`,
      }));
      await loadQueue();
    } catch (e) {
      setActionErrById((p) => ({ ...p, [q.id]: e instanceof Error ? e.message : "재추출 오류" }));
    } finally {
      setReparsingById((p) => ({ ...p, [q.id]: false }));
    }
  };

  const handleAccept = async (q: QueueItemView) => {
    setActionErrById((p) => ({ ...p, [q.id]: "" }));
    setActionOkById((p) => ({ ...p, [q.id]: "" }));
    const manual = manualDraftById[q.id];
    const parsedEa = manual?.eaQty ? Number(manual.eaQty) : null;
    const payload: Record<string, unknown> = {
      ecountOrderNo: ecountOrderNoById[q.id]?.trim() || undefined,
      confirmOriginalVerified: Boolean(confirmOriginalById[q.id]),
      confirmSplitDelivery: Boolean(confirmSplitById[q.id]),
    };
    if (manualOpenById[q.id] && manual) {
      if (manual.orderNo.trim()) payload.orderNo = manual.orderNo.trim();
      if (manual.customerName.trim()) payload.customerName = manual.customerName.trim();
      if (manual.dueDate.trim()) payload.dueDate = manual.dueDate.trim();
      if (manual.finishedItemCode.trim() || (parsedEa && parsedEa > 0)) {
        payload.lines = [
          {
            lineNo: 1,
            rawName: manual.rawName.trim() || manual.finishedItemCode.trim() || "수기 입력 품목",
            finishedItemCode: manual.finishedItemCode.trim() || null,
            eaQty: parsedEa && Number.isInteger(parsedEa) && parsedEa > 0 ? parsedEa : null,
            needsQtyReview: !(parsedEa && Number.isInteger(parsedEa) && parsedEa > 0),
            matched: Boolean(manual.finishedItemCode.trim()),
          },
        ];
      }
    }
    try {
      const res = await fetch(`/api/m7/intake-queue/${q.id}/accept`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) {
        setActionErrById((p) => ({ ...p, [q.id]: json.message || "접수 확정 실패" }));
        if (json.code === "CHANGE_CONFIRM_REQUIRED") await loadQueue();
        return;
      }
      setActionOkById((p) => ({
        ...p,
        [q.id]: json.reused
          ? `기존 주문(${json.order?.orderNo})에 연결되었습니다.`
          : `주문(${json.order?.orderNo}) 접수가 확정되었습니다.`,
      }));
      await loadQueue();
      onOrderAccepted();
    } catch (e) {
      setActionErrById((p) => ({ ...p, [q.id]: e instanceof Error ? e.message : "접수 오류" }));
    }
  };

  const handleAttachBoardPdf = async (q: QueueItemView, file: File | null) => {
    if (!file) return;
    setActionErrById((p) => ({ ...p, [q.id]: "" }));
    setActionOkById((p) => ({ ...p, [q.id]: "" }));
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch(`/api/m7/intake-queue/${q.id}/attach-pdf`, { method: "POST", body: fd });
      const json = await res.json();
      if (!res.ok) {
        setActionErrById((p) => ({ ...p, [q.id]: json.message || "게시판 PDF 첨부 실패" }));
        return;
      }
      const nextSt = json.queueItem?.status as QueueItemView["status"] | undefined;
      setActionOkById((p) => ({
        ...p,
        [q.id]: `게시판 PDF(${file.name}) 연결 완료 · 상태: ${nextSt ? QUEUE_STATUS_META[nextSt].label : "-"}`,
      }));
      await loadQueue();
    } catch (e) {
      setActionErrById((p) => ({ ...p, [q.id]: e instanceof Error ? e.message : "첨부 오류" }));
    }
  };

  const handleResolve = async (
    q: QueueItemView,
    targetStatus: "DUPLICATE_LINKED" | "EXCLUDED"
  ) => {
    setActionErrById((p) => ({ ...p, [q.id]: "" }));
    setActionOkById((p) => ({ ...p, [q.id]: "" }));
    const reason = (reasonById[q.id] ?? "").trim();
    if (!reason) {
      setActionErrById((p) => ({ ...p, [q.id]: "처리 사유를 입력한 뒤 버튼을 누르세요." }));
      return;
    }
    try {
      const res = await fetch(`/api/m7/intake-queue/${q.id}/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetStatus,
          reason,
          linkedCustomerOrderId: q.linkedCustomerOrder?.id,
          linkedProductionOrderId: q.linkedProductionOrder?.id,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setActionErrById((p) => ({ ...p, [q.id]: json.message || "상태 처리 실패" }));
        return;
      }
      setActionOkById((p) => ({ ...p, [q.id]: `${QUEUE_STATUS_META[targetStatus].label} 처리 완료` }));
      await loadQueue();
    } catch (e) {
      setActionErrById((p) => ({ ...p, [q.id]: e instanceof Error ? e.message : "처리 오류" }));
    }
  };

  // ADR-003: 변경·취소 요청은 처리 방법을 골라야 닫히고, 고른 즉시 주문에 반영된다.
  const handleChangeAction = async (q: QueueItemView, action: OrderChangeAction) => {
    setActionErrById((p) => ({ ...p, [q.id]: "" }));
    setActionOkById((p) => ({ ...p, [q.id]: "" }));
    setChangeNotice(null);
    const reason = (reasonById[q.id] ?? "").trim();
    if (!reason) {
      setActionErrById((p) => ({ ...p, [q.id]: "처리 사유를 입력한 뒤 버튼을 누르세요." }));
      return;
    }
    try {
      const res = await fetch(`/api/m7/intake-queue/${q.id}/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          reason,
          linkedCustomerOrderId: q.linkedCustomerOrder?.id,
          linkedOrderNo: q.linkedCustomerOrder ? undefined : linkOrderNoById[q.id]?.trim(),
          confirmOriginalVerified: Boolean(confirmOriginalById[q.id]),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setActionErrById((p) => ({ ...p, [q.id]: json.message || "처리 실패" }));
        return;
      }
      const orderNo = json.queueItem?.linkedCustomerOrder?.orderNo ?? "";
      const result = json.queueItem?.resolutionAction as QueueItemView["resolutionAction"];
      setChangeNotice(
        result
          ? `${orderNo}: ${RESOLUTION_LABEL[result]}`
          : `${orderNo}: 이미 생산발주로 전환된 주문이라 자동으로 바꾸지 않았습니다. 생산발주를 직접 조정한 뒤 '생산발주 조정 완료'를 누르세요.`
      );
      await loadQueue();
      onOrderAccepted();
    } catch (e) {
      setActionErrById((p) => ({ ...p, [q.id]: e instanceof Error ? e.message : "처리 오류" }));
    }
  };

  const pendingTotal =
    (counts.READY_TO_ACCEPT ?? 0) +
    (counts.NEEDS_PARSE_REVIEW ?? 0) +
    (counts.NEEDS_BODY_REVIEW ?? 0) +
    (counts.NEEDS_CHANGE_CONFIRM ?? 0) +
    (counts.NEEDS_PRODUCTION_ADJUST ?? 0);

  return (
    <div className="rounded-xl border border-indigo-200 bg-white p-4 shadow-sm">
      <MailCollectorStatusCard onPolled={() => void loadQueue()} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Inbox className="h-4 w-4 text-indigo-600" />
          <h3 className="text-sm font-bold text-slate-900">발주서 접수 대기 큐 (원본 보관 · 중복·변경 검증)</h3>
          <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-semibold text-indigo-700">
            대기 {pendingTotal}건
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700">
            <Mail className="h-3.5 w-3.5" />
            메일(.eml) 수집
            <input
              type="file"
              accept=".eml"
              multiple
              className="hidden"
              disabled={loading}
              onChange={(e) => {
                const fl = e.target.files;
                void handleQueueEmlUpload(fl).finally(() => {
                  e.target.value = "";
                });
              }}
            />
          </label>
          <label
            className={`inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 ${
              loading ? "cursor-wait opacity-75" : "cursor-pointer"
            }`}
          >
            {loading ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                PDF 분석·OCR 중...
              </>
            ) : (
              <>
                <FileText className="h-3.5 w-3.5" />
                PDF 대기 큐 등록
              </>
            )}
            <input
              type="file"
              accept=".pdf,application/pdf"
              className="hidden"
              disabled={loading}
              onChange={(e) => {
                const f = e.target.files?.[0] ?? null;
                e.currentTarget.value = "";
                void handleQueuePdfUpload(f);
              }}
            />
          </label>
          <button
            type="button"
            onClick={() => setShowBodyForm((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <Mail className="h-3.5 w-3.5" />
            취소·변경 본문 등록
          </button>
          <button
            type="button"
            onClick={() => setIncludeClosed((v) => !v)}
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            {includeClosed ? "대기 건만 보기" : "종료 이력 포함"}
          </button>
          <button
            type="button"
            onClick={() => void loadQueue()}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1.5 text-xs text-slate-600 hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {uploadNotice && (
        <div
          className={`mt-2 rounded-lg border px-3 py-2 text-xs ${
            uploadNotice.type === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
              : "border-rose-200 bg-rose-50 text-rose-800"
          }`}
        >
          {uploadNotice.text}
        </div>
      )}

      {changeNotice && (
        <div className="mt-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
          {changeNotice}
        </div>
      )}

      {showBodyForm && (
        <div className="mt-3 rounded-lg border border-purple-200 bg-purple-50/40 p-3 text-xs">
          <p className="mb-2 font-semibold text-purple-900">첨부 없는 취소·변경 요청 본문 등록</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <input
              value={bodySubject}
              onChange={(e) => setBodySubject(e.target.value)}
              placeholder="메일 제목 (필수)"
              className="rounded border border-slate-300 bg-white px-2 py-1.5"
            />
            <input
              value={bodyCustomer}
              onChange={(e) => setBodyCustomer(e.target.value)}
              placeholder="고객사명 (선택)"
              className="rounded border border-slate-300 bg-white px-2 py-1.5"
            />
            <input
              value={bodyOrderNo}
              onChange={(e) => setBodyOrderNo(e.target.value)}
              placeholder="관련 주문번호 (선택)"
              className="rounded border border-slate-300 bg-white px-2 py-1.5"
            />
          </div>
          <textarea
            value={bodyText}
            onChange={(e) => setBodyText(e.target.value)}
            rows={2}
            placeholder="취소·납기변경 등 본문 내용 (필수)"
            className="mt-2 w-full rounded border border-slate-300 bg-white px-2 py-1.5"
          />
          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleRegisterBody()}
              className="rounded bg-purple-600 px-3 py-1.5 font-semibold text-white hover:bg-purple-700"
            >
              본문 확인 큐 등록
            </button>
            <button
              type="button"
              onClick={() => setShowBodyForm(false)}
              className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-slate-600"
            >
              닫기
            </button>
          </div>
          {bodyNotice && (
            <p className="mt-2 text-xs text-rose-700">{bodyNotice.text}</p>
          )}
        </div>
      )}

      {items.length === 0 ? (
        <p className="mt-3 text-xs text-slate-500">
          {includeClosed ? "대기 큐 이력이 없습니다." : "현재 확인 대기 중인 발주서가 없습니다."}
        </p>
      ) : (
        <div className="mt-3 space-y-2.5">
          {items.map((q) => {
            const meta = QUEUE_STATUS_META[q.status];
            const isTerminal =
              q.status === "ACCEPTED" ||
              q.status === "DUPLICATE_LINKED" ||
              q.status === "CHANGE_CONFIRMED" ||
              q.status === "EXCLUDED";
            return (
              <div key={q.id} className="rounded-lg border border-slate-200 bg-slate-50/60 p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`rounded-full px-2 py-0.5 font-semibold ${meta.cls}`}>{meta.label}</span>
                    <span className="rounded bg-slate-200/80 px-1.5 py-0.5 text-[11px] text-slate-700">
                      {SOURCE_LABEL[q.sourceType]}
                    </span>
                    {q.spfDkimStatus !== "NOT_APPLICABLE" && (
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                          q.spfDkimStatus === "PASS"
                            ? "bg-emerald-100 text-emerald-700"
                            : q.spfDkimStatus === "FAIL"
                              ? "bg-rose-100 text-rose-700"
                              : "bg-amber-100 text-amber-700"
                        }`}
                      >
                        SPF/DKIM {q.spfDkimStatus}
                      </span>
                    )}
                    <span className="font-semibold text-slate-900">
                      {q.orderNo || q.mailSubject || q.document?.fileName || "(번호 미확인)"}
                    </span>
                    {q.customerName && <span className="text-slate-600">· {q.customerName}</span>}
                    {q.dueDate && <span className="text-slate-500">· 납기 {q.dueDate}</span>}
                  </div>
                  <div className="flex items-center gap-2">
                    {q.documentId && (
                      <a
                        href={`/api/m7/intake-documents/${q.documentId}/download`}
                        className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                      >
                        <Download className="h-3 w-3" />
                        원본 PDF
                      </a>
                    )}
                    <span className="text-[11px] text-slate-400">
                      {new Date(q.receivedAt).toLocaleString("ko-KR")}
                    </span>
                  </div>
                </div>

                {q.hasSplitDelivery && (
                  <div className="mt-2 flex items-start gap-1.5 rounded border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-amber-900">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                      <strong>분할 납기 감지:</strong> {q.dueDateRaw || "2개 이상 납기 표현"}
                    </span>
                  </div>
                )}

                {q.mailBody && (
                  <div className="mt-2 whitespace-pre-line rounded border border-purple-200 bg-white px-2.5 py-1.5 text-slate-700">
                    <span className="font-semibold text-purple-800">
                      {q.sourceType === "BOARD_LINK" ? "게시판 알림:" : "본문:"}
                    </span>{" "}
                    {q.mailBody}
                    {(() => {
                      const urlMatch = q.mailBody.match(/https?:\/\/[^\s]+/);
                      if (!urlMatch || q.sourceType !== "BOARD_LINK") return null;
                      return (
                        <div className="mt-1.5 flex flex-wrap items-center gap-3">
                          <a
                            href={urlMatch[0]}
                            target="_blank"
                            rel="noreferrer"
                            className="font-semibold text-indigo-600 underline hover:text-indigo-800"
                          >
                            ECOUNT 수신문서보기 열기 ↗
                          </a>
                          {!isTerminal && (
                            <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-indigo-300 bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100">
                              <FileText className="h-3 w-3" />
                              게시판 PDF 첨부
                              <input
                                type="file"
                                accept=".pdf,application/pdf"
                                className="hidden"
                                onChange={(e) => {
                                  const f = e.target.files?.[0] ?? null;
                                  e.currentTarget.value = "";
                                  void handleAttachBoardPdf(q, f);
                                }}
                              />
                            </label>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                )}

                {q.parseWarnings && q.parseWarnings.length > 0 && (
                  <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[11px] text-amber-800">
                    {q.parseWarnings.slice(0, 4).map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                )}

                {q.diffSummary?.originalDiffs && q.diffSummary.originalDiffs.length > 0 && (
                  <div className="mt-2 rounded border border-rose-200 bg-rose-50/70 p-2">
                    <p className="font-semibold text-rose-800">원본 파싱값 대비 변경 항목</p>
                    <ul className="mt-1 space-y-0.5 text-[11px] text-rose-900">
                      {q.diffSummary.originalDiffs.map((d, idx) => (
                        <li key={idx}>
                          {d.label}: <span className="line-through">{d.existingValue}</span> →{" "}
                          <strong>{d.incomingValue}</strong>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {(q.linkedCustomerOrder || q.linkedProductionOrder) && (
                  <p className="mt-1.5 text-[11px] text-slate-600">
                    연결 대상:{" "}
                    {q.linkedCustomerOrder
                      ? `고객주문 ${q.linkedCustomerOrder.orderNo} (${q.linkedCustomerOrder.status})`
                      : `생산발주 ${q.linkedProductionOrder?.orderNo}`}
                    {q.resolutionAction ? ` · ${RESOLUTION_LABEL[q.resolutionAction]}` : ""}
                    {q.resolutionReason ? ` · ${q.resolutionReason}` : ""}
                  </p>
                )}

                {!isTerminal && (
                  <div className="mt-2.5 space-y-2 border-t border-slate-200 pt-2">
                    <div className="flex flex-wrap items-center gap-2">
                      {(q.status === "READY_TO_ACCEPT" || q.status === "NEEDS_PARSE_REVIEW") && (
                        <>
                          {q.status === "NEEDS_PARSE_REVIEW" && (
                            <>
                              {q.documentId && (
                                <button
                                  type="button"
                                  disabled={Boolean(reparsingById[q.id])}
                                  onClick={() => void handleReparse(q)}
                                  className="inline-flex items-center gap-1 rounded border border-sky-300 bg-sky-50 px-2.5 py-1 font-semibold text-sky-800 hover:bg-sky-100 disabled:cursor-wait disabled:opacity-75"
                                >
                                  {reparsingById[q.id] ? (
                                    <>
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                      OCR 추출 중...
                                    </>
                                  ) : (
                                    <>
                                      <ScanText className="h-3.5 w-3.5" />
                                      OCR 재추출
                                    </>
                                  )}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                const firstLine = q.parsedSnapshot?.lines?.[0];
                                setManualOpenById((p) => ({ ...p, [q.id]: !p[q.id] }));
                                setManualDraftById((p) =>
                                  p[q.id]
                                    ? p
                                    : {
                                        ...p,
                                        [q.id]: {
                                          orderNo:
                                            q.orderNo ||
                                            q.document?.fileName?.replace(/_?발주서\.pdf$/i, "").replace(/\.pdf$/i, "") ||
                                            "",
                                          customerName: q.customerName || "",
                                          dueDate: q.dueDate || "",
                                          finishedItemCode: firstLine?.finishedItemCode || "",
                                          rawName: firstLine?.rawName || "",
                                          eaQty: firstLine?.ea ? String(firstLine.ea) : "",
                                        },
                                      }
                                );
                              }}
                              className="rounded border border-amber-300 bg-amber-50 px-2.5 py-1 font-semibold text-amber-800 hover:bg-amber-100"
                            >
                              {manualOpenById[q.id] ? "직접 입력 닫기" : "직접 입력·보정"}
                            </button>
                            </>
                          )}
                          <input
                            value={ecountOrderNoById[q.id] ?? ""}
                            onChange={(e) =>
                              setEcountOrderNoById((p) => ({ ...p, [q.id]: e.target.value }))
                            }
                            placeholder="ECOUNT 주문서 번호 (선택)"
                            className="w-44 rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                          />
                          {q.partialParseBlocked && (
                            <label className="inline-flex items-center gap-1 text-[11px] text-amber-900">
                              <input
                                type="checkbox"
                                checked={Boolean(confirmOriginalById[q.id])}
                                onChange={(e) =>
                                  setConfirmOriginalById((p) => ({ ...p, [q.id]: e.target.checked }))
                                }
                              />
                              원본 PDF 확인 완료
                            </label>
                          )}
                          {q.hasSplitDelivery && (
                            <label className="inline-flex items-center gap-1 text-[11px] text-amber-900">
                              <input
                                type="checkbox"
                                checked={Boolean(confirmSplitById[q.id])}
                                onChange={(e) =>
                                  setConfirmSplitById((p) => ({ ...p, [q.id]: e.target.checked }))
                                }
                              />
                              분할 납기 원문 확인
                            </label>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleAccept(q)}
                            className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 font-semibold text-white hover:bg-emerald-700"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            접수 확정
                          </button>
                        </>
                      )}

                      <input
                        value={reasonById[q.id] ?? ""}
                        onChange={(e) => setReasonById((p) => ({ ...p, [q.id]: e.target.value }))}
                        placeholder="확인·제외 사유 입력"
                        className="min-w-[160px] flex-1 rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                      />

                      {(q.status === "NEEDS_CHANGE_CONFIRM" || q.status === "NEEDS_BODY_REVIEW") && (
                        <>
                          {!q.linkedCustomerOrder && (
                            <input
                              value={linkOrderNoById[q.id] ?? ""}
                              onChange={(e) => setLinkOrderNoById((p) => ({ ...p, [q.id]: e.target.value }))}
                              placeholder="대상 주문번호 (필수)"
                              aria-label="대상 주문번호"
                              className="w-44 rounded border border-purple-300 bg-white px-2 py-1 text-xs"
                            />
                          )}
                          {q.status === "NEEDS_CHANGE_CONFIRM" && q.parsedSnapshot?.ocrUsed && (
                            <label className="inline-flex items-center gap-1 text-[11px] text-slate-700">
                              <input
                                type="checkbox"
                                checked={Boolean(confirmOriginalById[q.id])}
                                onChange={(e) => setConfirmOriginalById((p) => ({ ...p, [q.id]: e.target.checked }))}
                              />
                              원본 PDF와 대조함
                            </label>
                          )}
                          {q.status === "NEEDS_CHANGE_CONFIRM" && (
                            <button
                              type="button"
                              onClick={() => void handleChangeAction(q, "APPLY")}
                              className="rounded bg-indigo-600 px-2.5 py-1 font-semibold text-white hover:bg-indigo-700"
                            >
                              변경 적용
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleChangeAction(q, "CANCEL_ORDER")}
                            className="rounded bg-rose-600 px-2.5 py-1 font-semibold text-white hover:bg-rose-700"
                          >
                            주문 취소
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleChangeAction(q, "REJECT")}
                            className="rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100"
                          >
                            기각 (주문 유지)
                          </button>
                        </>
                      )}

                      {q.status === "NEEDS_PRODUCTION_ADJUST" ? (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleChangeAction(q, "PRODUCTION_ADJUSTED")}
                            className="rounded bg-orange-600 px-2.5 py-1 font-semibold text-white hover:bg-orange-700"
                          >
                            생산발주 조정 완료
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleChangeAction(q, "REJECT")}
                            className="rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100"
                          >
                            기각 (생산발주 유지)
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleResolve(q, "EXCLUDED")}
                          className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          제외
                        </button>
                      )}
                    </div>

                    {manualOpenById[q.id] && manualDraftById[q.id] && (
                      <div className="rounded border border-amber-200 bg-amber-50/50 p-2.5">
                        <p className="mb-1.5 text-[11px] font-semibold text-amber-900">
                          스캔 PDF·미파싱 항목 직접 입력 (우측 상단 &apos;원본 PDF&apos; 확인 후 입력)
                        </p>
                        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                          <input
                            value={manualDraftById[q.id].orderNo}
                            onChange={(e) =>
                              setManualDraftById((p) => ({
                                ...p,
                                [q.id]: { ...p[q.id], orderNo: e.target.value },
                              }))
                            }
                            placeholder="주문번호 (필수)"
                            className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                          />
                          <input
                            value={manualDraftById[q.id].customerName}
                            onChange={(e) =>
                              setManualDraftById((p) => ({
                                ...p,
                                [q.id]: { ...p[q.id], customerName: e.target.value },
                              }))
                            }
                            placeholder="고객사명 (필수)"
                            className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                          />
                          <input
                            type="date"
                            value={manualDraftById[q.id].dueDate}
                            onChange={(e) =>
                              setManualDraftById((p) => ({
                                ...p,
                                [q.id]: { ...p[q.id], dueDate: e.target.value },
                              }))
                            }
                            className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                          />
                          <input
                            value={manualDraftById[q.id].finishedItemCode}
                            onChange={(e) =>
                              setManualDraftById((p) => ({
                                ...p,
                                [q.id]: { ...p[q.id], finishedItemCode: e.target.value },
                              }))
                            }
                            placeholder="완제품 ECOUNT 품번 (예: MJPI000301C1)"
                            className="rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs"
                          />
                          <input
                            value={manualDraftById[q.id].rawName}
                            onChange={(e) =>
                              setManualDraftById((p) => ({
                                ...p,
                                [q.id]: { ...p[q.id], rawName: e.target.value },
                              }))
                            }
                            placeholder="품명 (선택)"
                            className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                          />
                          <input
                            type="number"
                            min={1}
                            value={manualDraftById[q.id].eaQty}
                            onChange={(e) =>
                              setManualDraftById((p) => ({
                                ...p,
                                [q.id]: { ...p[q.id], eaQty: e.target.value },
                              }))
                            }
                            placeholder="발주수량 (단상자 EA)"
                            className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                          />
                        </div>
                      </div>
                    )}

                    {reparsingById[q.id] && (
                      <div className="flex items-center gap-2 rounded border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-xs font-medium text-sky-800">
                        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                        <span>스캔 PDF OCR 자동 추출을 진행하고 있습니다... 잠시만 기다려 주세요.</span>
                      </div>
                    )}
                    {actionErrById[q.id] && (
                      <div className="rounded border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs text-rose-800">
                        {actionErrById[q.id]}
                      </div>
                    )}
                    {actionOkById[q.id] && (
                      <div className="rounded border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs text-emerald-800">
                        {actionOkById[q.id]}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
