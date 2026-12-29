"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Play,
  RefreshCw,
  RotateCcw,
  Settings,
} from "lucide-react";
import { kstDate } from "@/modules/m7/shared/time";

interface MailboxView {
  id: string;
  name: string;
  connectionMode: "ECOUNT_IMAP" | "FORWARDED_IMAP";
  host: string;
  port: number;
  secure: boolean;
  username: string;
  hasPassword: boolean;
  passwordEnvKey: string | null;
  folder: string;
  enabled: boolean;
  pollIntervalMinutes: number;
  startFromDate: string | null;
  uidValidity: string | null;
  lastUid: string | null;
  rescanRequiredFrom: string | null;
  isRunning: boolean;
  lastPollAt: string | null;
  lastSuccessAt: string | null;
  lastFetchedCount: number;
  lastFailureCount: number;
  consecutiveFailures: number;
  backoffUntil: string | null;
  lastErrorStage: string | null;
  lastErrorMessage: string | null;
}

interface FailedMessageView {
  id: string;
  uid: string | null;
  fromAddress: string | null;
  subject: string | null;
  receivedAt: string | null;
  status: string;
  attachmentResults: Array<{
    index: number;
    fileName: string;
    status: "OK" | "EXCLUDED" | "FAILED";
    retryable: boolean;
    error?: string;
  }>;
  errorStage: string | null;
  errorMessage: string | null;
  retryCount: number;
}

export function MailCollectorStatusCard({ onPolled }: { onPolled: () => void }) {
  const [mailbox, setMailbox] = useState<MailboxView | null>(null);
  const [failedMessages, setFailedMessages] = useState<FailedMessageView[]>([]);
  const [showSettings, setShowSettings] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  // Form fields
  const [connectionMode, setConnectionMode] = useState<"ECOUNT_IMAP" | "FORWARDED_IMAP">("ECOUNT_IMAP");
  const [host, setHost] = useState("imap.ecounterp.com");
  const [port, setPort] = useState("993");
  const [secure, setSecure] = useState(true);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [passwordEnvKey, setPasswordEnvKey] = useState("");
  const [folder, setFolder] = useState("INBOX");
  const [pollIntervalMinutes, setPollIntervalMinutes] = useState("5");
  const [startFromDate, setStartFromDate] = useState(() => kstDate(new Date()));
  const [enabled, setEnabled] = useState(false);

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/m7/mail-collector", { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as {
        mailbox: MailboxView | null;
        failedMessages: FailedMessageView[];
      };
      setMailbox(json.mailbox);
      setFailedMessages(json.failedMessages ?? []);
      if (json.mailbox) {
        setConnectionMode(json.mailbox.connectionMode);
        setHost(json.mailbox.host);
        setPort(String(json.mailbox.port));
        setSecure(json.mailbox.secure);
        setUsername(json.mailbox.username);
        setPasswordEnvKey(json.mailbox.passwordEnvKey ?? "");
        setFolder(json.mailbox.folder);
        setPollIntervalMinutes(String(json.mailbox.pollIntervalMinutes));
        if (json.mailbox.startFromDate) setStartFromDate(json.mailbox.startFromDate);
        setEnabled(json.mailbox.enabled);
      }
    } catch {
      // ignore transient load error
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    setBusy(true);
    try {
      const res = await fetch("/api/m7/mail-collector", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          connectionMode,
          host,
          port: Number(port),
          secure,
          username,
          password: password || undefined,
          passwordEnvKey: passwordEnvKey.trim() || null,
          folder,
          pollIntervalMinutes: Number(pollIntervalMinutes),
          startFromDate: startFromDate || null,
          enabled,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setNotice({ type: "err", text: json.message || "수신함 설정 저장 실패" });
        return;
      }
      setPassword("");
      setShowSettings(false);
      setNotice({ type: "ok", text: "IMAP 수신함 설정을 저장했습니다." });
      await loadStatus();
    } finally {
      setBusy(false);
    }
  };

  const handlePollNow = async () => {
    setNotice(null);
    setBusy(true);
    try {
      const res = await fetch("/api/m7/mail-collector/poll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mailboxId: mailbox?.id }),
      });
      const json = await res.json();
      if (json.status === "SKIPPED_LOCKED") {
        setNotice({ type: "ok", text: "이미 수집 작업이 실행 중입니다. 완료 후 자동 갱신됩니다." });
      } else if (json.status === "AUTH_ERROR" || json.status === "CONNECTION_ERROR") {
        setNotice({ type: "err", text: json.errorMessage || "메일함 연결 실패" });
      } else if (!res.ok) {
        setNotice({ type: "err", text: json.message || "수집 실행 실패" });
      } else {
        setNotice({
          type: json.failedCount > 0 ? "err" : "ok",
          text:
            json.fetchedCount === 0
              ? "메일함 정상 조회 완료 — 신규 메일 0건"
              : `수집 완료 — 조회 ${json.fetchedCount}통 · 신규 큐 ${json.queuedCount}건 · 중복 ${json.duplicateCount}건 · 실패 ${json.failedCount}건`,
        });
      }
      await loadStatus();
      onPolled();
    } catch (e) {
      setNotice({ type: "err", text: e instanceof Error ? e.message : "수집 요청 오류" });
    } finally {
      setBusy(false);
    }
  };

  const handleRetryMessage = async (msgId: string) => {
    setNotice(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/m7/mail-collector/messages/${msgId}/retry`, { method: "POST" });
      const json = await res.json();
      if (!res.ok) {
        setNotice({ type: "err", text: json.message || "재시도 실패" });
      } else {
        setNotice({
          type: json.status === "PROCESSED" ? "ok" : "err",
          text:
            json.status === "PROCESSED"
              ? `실패 첨부 재처리 완료 (신규 큐 ${json.queuedDelta}건)`
              : `재처리 후 잔여 오류: ${json.errorMessage || "입력 파일 확인 필요"}`,
        });
      }
      await loadStatus();
      onPolled();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mb-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-bold text-slate-800">정기 메일 자동 수집 (IMAP 읽기 전용)</span>
          {mailbox ? (
            <>
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                  mailbox.enabled ? "bg-emerald-100 text-emerald-800" : "bg-slate-200 text-slate-600"
                }`}
              >
                {mailbox.enabled ? `활성 (${mailbox.pollIntervalMinutes}분 주기)` : "비활성"}
              </span>
              <span className="rounded bg-white px-1.5 py-0.5 text-[11px] text-slate-600 ring-1 ring-slate-200">
                {mailbox.connectionMode === "ECOUNT_IMAP" ? "ECOUNT IMAP 직접" : "전용함 전달"} · {mailbox.username}
              </span>
              <span className="text-[11px] text-slate-500">
                마지막 성공:{" "}
                <strong>
                  {mailbox.lastSuccessAt
                    ? new Date(mailbox.lastSuccessAt).toLocaleString("ko-KR")
                    : "아직 없음"}
                </strong>
                {mailbox.lastSuccessAt && (
                  <>
                    {" "}
                    (최근 조회 {mailbox.lastFetchedCount}통
                    {mailbox.lastFailureCount > 0 ? ` · 실패 ${mailbox.lastFailureCount}건` : " · 오류 0건"})
                  </>
                )}
              </span>
            </>
          ) : (
            <span className="text-slate-500">수신함 미설정 — 우측 &apos;수신함 설정&apos;에서 IMAP 정보를 등록하세요.</span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handlePollNow()}
            disabled={busy || !mailbox}
            className="inline-flex items-center gap-1 rounded bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-slate-900 disabled:opacity-40"
          >
            {busy ? <RefreshCw className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
            지금 수집
          </button>
          <button
            type="button"
            onClick={() => setShowSettings((v) => !v)}
            className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
          >
            <Settings className="h-3 w-3" />
            수신함 설정
          </button>
        </div>
      </div>

      {mailbox?.lastErrorMessage && (
        <div className="mt-2 flex items-start gap-1.5 rounded border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-rose-800">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <div>
            <strong>
              [{mailbox.lastErrorStage || "ERROR"}] 연속 실패 {mailbox.consecutiveFailures}회:
            </strong>{" "}
            {mailbox.lastErrorMessage}
            {mailbox.backoffUntil && (
              <span className="ml-1 text-[11px] text-rose-600">
                (다음 자동 재시도: {new Date(mailbox.backoffUntil).toLocaleTimeString("ko-KR")})
              </span>
            )}
          </div>
        </div>
      )}

      {mailbox?.rescanRequiredFrom && (
        <div className="mt-2 flex items-start gap-1.5 rounded border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-amber-900">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            <strong>UIDVALIDITY 변경/수신함 전환 감지:</strong>{" "}
            {new Date(mailbox.rescanRequiredFrom).toLocaleString("ko-KR")} 이후 구간을 겹쳐 재조회했습니다.
          </span>
        </div>
      )}

      {notice && (
        <div
          className={`mt-2 flex items-center gap-1.5 rounded border px-2.5 py-1.5 ${
            notice.type === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
              : "border-rose-200 bg-rose-50 text-rose-800"
          }`}
        >
          {notice.type === "ok" ? (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      {failedMessages.length > 0 && (
        <div className="mt-2 space-y-1.5 rounded border border-amber-200 bg-white p-2">
          <p className="font-semibold text-amber-900">첨부 처리 실패 메일 ({failedMessages.length}건)</p>
          {failedMessages.map((m) => {
            const hasRetryable = m.attachmentResults.some((a) => a.status === "FAILED" && a.retryable);
            return (
              <div key={m.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-1.5">
                <div>
                  <span className="font-medium text-slate-800">{m.subject || "(제목 없음)"}</span>
                  <span className="ml-1.5 text-[11px] text-rose-700">{m.errorMessage}</span>
                </div>
                {hasRetryable ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRetryMessage(m.id)}
                    className="inline-flex items-center gap-1 rounded bg-amber-600 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-amber-700"
                  >
                    <RotateCcw className="h-3 w-3" />
                    실패 첨부 재시도
                  </button>
                ) : (
                  <span className="text-[11px] text-slate-500">입력 파일 교체 필요 (재시도 불가)</span>
                )}
              </div>
            );
          })}
        </div>
      )}

      {showSettings && (
        <form onSubmit={handleSaveConfig} className="mt-3 space-y-2 rounded border border-slate-200 bg-white p-3">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
            <div>
              <label className="block text-[11px] font-semibold text-slate-600">연결 방식</label>
              <select
                value={connectionMode}
                onChange={(e) => setConnectionMode(e.target.value as "ECOUNT_IMAP" | "FORWARDED_IMAP")}
                className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1"
              >
                <option value="ECOUNT_IMAP">1순위: ECOUNT IMAP 직접</option>
                <option value="FORWARDED_IMAP">2순위: 전용 IMAP 수신함 전달</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600">IMAP 호스트</label>
              <input
                value={host}
                onChange={(e) => setHost(e.target.value)}
                required
                placeholder="imap.ecounterp.com"
                className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600">포트 / 폴더</label>
              <div className="mt-0.5 flex gap-1">
                <input
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                  type="number"
                  className="w-20 rounded border border-slate-300 px-2 py-1"
                />
                <input
                  value={folder}
                  onChange={(e) => setFolder(e.target.value)}
                  className="flex-1 rounded border border-slate-300 px-2 py-1"
                />
              </div>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600">주기(분) / 시작일</label>
              <div className="mt-0.5 flex gap-1">
                <input
                  value={pollIntervalMinutes}
                  onChange={(e) => setPollIntervalMinutes(e.target.value)}
                  type="number"
                  min={1}
                  max={60}
                  className="w-16 rounded border border-slate-300 px-2 py-1"
                />
                <input
                  value={startFromDate}
                  onChange={(e) => setStartFromDate(e.target.value)}
                  type="date"
                  className="flex-1 rounded border border-slate-300 px-2 py-1"
                />
              </div>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <div>
              <label className="block text-[11px] font-semibold text-slate-600">계정 (이메일)</label>
              <input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
                placeholder="scm@wettrustglobal.com"
                className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600">
                비밀번호 {mailbox?.hasPassword ? "(변경 시에만 입력)" : ""}
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mailbox?.hasPassword ? "********" : "앱 비밀번호"}
                className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600">환경변수 키 (선택)</label>
              <input
                value={passwordEnvKey}
                onChange={(e) => setPasswordEnvKey(e.target.value)}
                placeholder="MAIL_COLLECTOR_PASSWORD"
                className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1"
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-4">
              <label className="inline-flex items-center gap-1.5">
                <input type="checkbox" checked={secure} onChange={(e) => setSecure(e.target.checked)} />
                TLS/SSL 사용
              </label>
              <label className="inline-flex items-center gap-1.5 font-semibold text-indigo-800">
                <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
                정기 자동 수집 활성화
              </label>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowSettings(false)}
                className="rounded border border-slate-300 px-2.5 py-1 text-slate-600"
              >
                취소
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded bg-indigo-600 px-3 py-1 font-semibold text-white hover:bg-indigo-700"
              >
                설정 저장
              </button>
            </div>
          </div>
        </form>
      )}
    </div>
  );
}
