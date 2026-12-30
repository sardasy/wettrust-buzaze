"use client";

import { useEffect, useState, type FormEvent } from "react";
import type { MonthlyEntry, PotentialDuplicatePair, summarize } from "@/modules/m7/monthly-orders";

type Summary = ReturnType<typeof summarize>;
type Proof = { id: string; date: string; qty: string; unit: string; lot: string | null; file: string; recon: string[]; confirmed: boolean };
type Row = MonthlyEntry & { shipStatus: string; proofs: Proof[] };
type View = {
  rows: Row[]; summary: Summary; wholeSummary: Summary; closedVersion: number | null;
  potentialDuplicates?: PotentialDuplicatePair[];
  options: Record<string, string[]>; unverifiedCount: number; reviewCount: number;
  history: { version: number; closedAt: string; closedBy: string; reopenedAt: string | null; reopenReason: string | null }[];
};
type Preview = { rows: MonthlyEntry[]; summary: Summary; errors: string[]; previewToken: string; potentialDuplicates?: PotentialDuplicatePair[] };
type Candidates = {
  shipments: (Pick<Proof, "id" | "date" | "qty" | "unit" | "lot" | "file"> & { orderNo: string | null })[];
  orders: { id: string; orderNo: string; item: string; qty: number }[];
  duplicates: { id: string; label: string | null; qty: number | null; unit: string }[];
  events: { id: string; action: string; actor: string; reason: string; createdAt: string }[];
};

const api = "/api/m7/monthly-orders";
const control = "rounded border border-slate-300 bg-white px-2 py-1.5 text-sm";
const button = "rounded border border-slate-300 px-3 py-1.5 text-sm font-medium hover:bg-slate-50 disabled:opacity-50";
const primary = "rounded bg-indigo-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-800 disabled:opacity-50";
const labels: Record<string, string> = {
  UNVERIFIED: "출고 미확인", PARTIAL: "부분 출고", SHIPPED: "출고 완료",
  INCLUDED: "정상", CANCEL: "취소", DUPLICATE: "중복 제외", CARRY: "이월 제외", ZERO: "수량 0",
  schedule: "일정 변경", cancel: "취소 제외", duplicate: "중복 제외", carry: "이월", restore: "제외·이월 복원",
  linkOrder: "기존 주문 연결", shipment: "출고 증빙 연결", removeShipment: "출고 연결 해제",
};
const number = (value: number | null) => value === null ? "미확인" : value.toLocaleString("ko-KR");
const timestamp = (value: string) => new Date(value).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });

async function json<T>(response: Response): Promise<T> {
  const data = await response.json();
  if (!response.ok) throw new Error(data.message ?? "처리할 수 없습니다.");
  return data;
}

function Totals({ summary }: { summary: Summary }) {
  return <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-700">
    <span><strong>{summary.includedCount}</strong> 정상 행</span>
    <span><strong>{summary.excludedCount}</strong> 제외 행</span>
    {Object.entries(summary.units).map(([unit, qty]) =>
      <span key={unit}>{number(qty.includedQty)} {unit} · 제외 {number(qty.excludedQty)} {unit}</span>)}
    {summary.expectedQty !== null && <span>원본 {number(summary.expectedQty)}개 · 차이 {number(summary.difference)}개</span>}
  </div>;
}

export function MonthlyOrdersPanel() {
  const [month, setMonth] = useState(() => new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Seoul", year: "numeric", month: "2-digit",
  }).format(new Date()));
  const [filters, setFilters] = useState({ region: "", customer: "", manufacturer: "", exclusion: "", shipStatus: "", orderNo: "" });
  const [data, setData] = useState<View>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [selectedId, setSelectedId] = useState("");
  const query = new URLSearchParams({ month: month || "unassigned", ...filters }).toString();
  useEffect(() => {
    const controller = new AbortController();
    fetch(`${api}?${query}`, { signal: controller.signal }).then(json<View>).then((view) => {
      setData(view);
      setError("");
    }).catch((e: Error) => { if (!controller.signal.aborted) { setError(e.message); setData(undefined); } });
    return () => controller.abort();
  }, [query, revision]);
  const refresh = () => setRevision((v) => v + 1);
  const selected = data?.rows.find((row) => row.id === selectedId);
  const changeMonth = (value: string) => {
    setMonth(value);
    setSelectedId("");
    setData(undefined);
    setFilters({ region: "", customer: "", manufacturer: "", exclusion: "", shipStatus: "", orderNo: "" });
  };
  return <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4">
    <div className="flex flex-wrap items-end gap-2">
      <label className="text-xs text-slate-700">집계월 <input aria-label="집계월" type="month" value={month} onChange={(e) => changeMonth(e.target.value)} className={control} /></label>
      <button className={button} onClick={() => changeMonth("")}>월 미지정</button>
      <a className={button} href={`${api}?${query}&export=xlsx`}>현재 조회 엑셀</a>
    </div>
    {month && <LedgerImport key={month} month={month} refresh={refresh} />}
    <div className="flex flex-wrap gap-2">
      {(["region", "customer", "manufacturer", "exclusion", "shipStatus"] as const).map((field, index) => {
        const title = ["지역", "업체", "제조소", "집계 여부", "출고 상태"][index];
        const options = field === "exclusion" ? ["INCLUDED", "CANCEL", "DUPLICATE", "CARRY", "ZERO"] :
          field === "shipStatus" ? ["UNVERIFIED", "PARTIAL", "SHIPPED"] : data?.options[field] ?? [];
        return <select key={field} aria-label={title} className={control} value={filters[field]}
          onChange={(e) => setFilters({ ...filters, [field]: e.target.value })}>
          <option value="">{title} 전체</option>
          {options.map((value) => <option key={value} value={value}>{field === "exclusion" || field === "shipStatus" ? labels[value] : value}</option>)}
        </select>;
      })}
      <input aria-label="주문번호 검색" placeholder="주문번호 검색" value={filters.orderNo}
        onChange={(e) => setFilters({ ...filters, orderNo: e.target.value })} className={control} />
    </div>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {!data && !error && <p role="status" className="text-sm text-slate-600">수주 행 조회 중</p>}
    {data && <>
      <Totals summary={data.summary} />
      <p className="text-sm text-slate-700">출고 미확인 {data.unverifiedCount}행 · 확인 필요 {data.reviewCount}행</p>
      {!!data.potentialDuplicates?.length && (
        <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
          <strong>이중 집계 의심 {data.potentialDuplicates.length}건:</strong> 기존 접수 주문과 같은 업체·품목의 수주대장 행이 함께 정상 집계되어 있습니다. 행 관리에서 <strong>기존 주문 연결</strong> 또는 <strong>중복 제외</strong>로 정리해야 월마감이 가능합니다.
        </div>
      )}
      {month && <MonthClose month={month} data={data} refresh={refresh} />}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-slate-100 text-slate-700"><tr>
            {["업체 / 주문", "품목", "수량", "지역 / 제조소", "출고예정일", "지정월 / 이월", "집계", "출고", "원본 / 확인", "관리"].map((label) =>
              <th key={label} scope="col" className="p-2">{label}</th>)}
          </tr></thead>
          <tbody>
            {data.rows.map((row) => <tr key={row.id} className="border-b border-slate-100">
              <td className="p-2">{row.customer}<br />{row.orderNo ?? "—"}</td>
              <td className="p-2">{row.item}<br />{row.name}</td>
              <td className="p-2 whitespace-nowrap">{number(row.qty)} {row.unit}</td>
              <td className="p-2">{row.region || "—"} / {row.manufacturer || "—"}</td>
              <td className="p-2 whitespace-nowrap">{row.plannedDate ?? "—"}</td>
              <td className="p-2 whitespace-nowrap">{row.designatedMonth ?? "—"} / {row.carriedTo ?? "—"}</td>
              <td className="p-2">{labels[row.exclusion ?? "INCLUDED"]}</td>
              <td className="p-2">{labels[row.shipStatus]}{row.proofs.length > 0 && ` · 증빙 ${row.proofs.length}건`}</td>
              <td className="p-2">{row.sourceRef}<br />{row.review}</td>
              <td className="p-2"><button className={button} aria-expanded={selectedId === row.id}
                onClick={() => setSelectedId(selectedId === row.id ? "" : row.id)}>행 관리</button></td>
            </tr>)}
            {!data.rows.length && <tr><td colSpan={10} className="p-4 text-center text-slate-600">조회 조건에 해당하는 수주 행이 없습니다.</td></tr>}
          </tbody>
        </table>
      </div>
      {selected && <RowEditor key={`${selected.id}:${revision}`} row={selected} closed={data.closedVersion !== null} refresh={refresh} />}
    </>}
  </section>;
}

function LedgerImport({ month, refresh }: { month: string; refresh: () => void }) {
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<Preview>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  async function send(commit: boolean) {
    if (!file) return;
    setBusy(true);
    setNotice("");
    try {
      const form = new FormData();
      form.set("month", month);
      form.set("file", file);
      if (commit && preview) {
        form.set("action", "import");
        form.set("previewToken", preview.previewToken);
        const result = await json<{ duplicate: boolean }>(await fetch(api, { method: "POST", body: form }));
        setNotice(result.duplicate ? "이미 반영한 원본입니다." : "수주관리대장을 반영했습니다.");
        setPreview(undefined);
        refresh();
      } else {
        setPreview(await json<Preview>(await fetch(api, { method: "POST", body: form })));
      }
    } catch (e) { setNotice((e as Error).message); }
    finally { setBusy(false); }
  }
  return <details className="rounded border border-slate-200 p-3 text-sm">
    <summary className="cursor-pointer font-medium">수주관리대장 이관</summary>
    <div className="mt-3 space-y-2">
      <label>엑셀 원본 <input type="file" accept=".xlsx" onChange={(e) => {
        setFile(e.target.files?.[0]); setPreview(undefined); setNotice("");
      }} disabled={busy} /></label>
      <button className={button} disabled={!file || busy} onClick={() => void send(false)}>미리보기</button>
      {preview && <>
        <Totals summary={preview.summary} />
        {!!preview.potentialDuplicates?.length && (
          <div role="alert" className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
            <strong>기존 주문 중복 의심 {preview.potentialDuplicates.length}건:</strong>{" "}
            {preview.potentialDuplicates.map((d) => `${d.customer} / ${d.item} (${d.orderNo ?? d.orderRowId})`).join(", ")} — 반영 후 행 관리에서 기존 주문 연결 또는 중복 제외가 필요합니다.
          </div>
        )}
        {preview.errors.map((error) => <p key={error} role="alert" className="text-red-700">{error}</p>)}
        <ul className="max-h-48 overflow-y-auto text-xs text-slate-700">
          {preview.rows.map((row) => <li key={row.id}>{row.sourceRef} · {row.customer} · {row.manufacturer} · {row.item} · {number(row.qty)} {row.unit} · {labels[row.exclusion ?? "INCLUDED"]} {row.review}</li>)}
        </ul>
        <button className={primary} disabled={busy || preview.errors.length > 0 || preview.summary.difference !== 0} onClick={() => void send(true)}>검토한 원본 반영</button>
      </>}
      {notice && <p role="status">{notice}</p>}
    </div>
  </details>;
}

function MonthClose({ data, month, refresh }: { data: View; month: string; refresh: () => void }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const closed = data.closedVersion !== null;
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      await json(await fetch(api, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: closed ? "reopen" : "close", month, reason }) }));
      setReason(""); refresh();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  return <details className="rounded border border-slate-200 p-3 text-sm">
    <summary className="cursor-pointer font-medium">{closed ? `월마감 v${data.closedVersion}` : "월마감 검토"}</summary>
    <div className="mt-2 space-y-2">
      <Totals summary={data.wholeSummary} />
      <p>월마감 후에도 출고 증빙과 ECOUNT 대사 결과를 확인할 수 있습니다.</p>
      <form onSubmit={(event) => void submit(event)} className="flex flex-wrap items-center gap-2">
        <label>사유 <input className={control} required value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        <button className={primary} disabled={busy || !reason.trim()}>{closed ? "마감 재개" : "월마감 확정"}</button>
      </form>
      {error && <p role="alert" className="text-red-700">{error}</p>}
      <ul>{data.history.map((v) => <li key={v.version}>v{v.version} · {timestamp(v.closedAt)} · {v.closedBy}{v.reopenedAt && ` · 재개 ${timestamp(v.reopenedAt)} (${v.reopenReason})`}</li>)}</ul>
    </div>
  </details>;
}

function RowEditor({ row, closed, refresh }: { row: Row; closed: boolean; refresh: () => void }) {
  const [action, setAction] = useState(closed ? "shipment" : "schedule");
  const [reason, setReason] = useState("");
  const [plannedDate, setDate] = useState(row.plannedDate ?? "");
  const [designatedMonth, setMonth] = useState(row.designatedMonth ?? "");
  const [region, setRegion] = useState(row.region);
  const [manufacturer, setManufacturer] = useState(row.manufacturer);
  const [target, setTarget] = useState("");
  const [unitConfirmed, setUnitConfirmed] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [candidates, setCandidates] = useState<Candidates>();
  useEffect(() => {
    const controller = new AbortController();
    fetch(`${api}?candidates=${encodeURIComponent(row.id)}`, { signal: controller.signal })
      .then(json<Candidates>).then(setCandidates)
      .catch((e: Error) => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [row.id]);
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError("");
    try {
      await json(await fetch(api, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, rowId: row.id, reason, target, unitConfirmed,
          ...(action === "schedule" ? { plannedDate: plannedDate || null, designatedMonth: designatedMonth || null, region, manufacturer } : {}) }) }));
      refresh();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  const operations = closed ? ["shipment", "removeShipment"] : ["schedule", "cancel", "carry", "duplicate", "restore",
    ...(row.sourceRef && !row.orderLineId ? ["linkOrder"] : []), "shipment", "removeShipment"];
  const targets = action === "shipment" ? candidates?.shipments.map((s) =>
    ({ id: s.id, label: `${s.date} · ${s.qty} ${s.unit} · ${s.lot ?? "LOT 미기재"} · ${s.orderNo ?? ""} · ${s.file}` })) :
    action === "linkOrder" ? candidates?.orders.map((o) => ({ id: o.id, label: `${o.orderNo} · ${o.item} · ${o.qty} EA` })) :
    action === "removeShipment" ? row.proofs.map((s) => ({ id: s.id, label: `${s.date} · ${s.qty} ${s.unit} · ${s.file}` })) :
    action === "duplicate" ? candidates?.duplicates.map((r) => ({ id: r.id, label: `${r.label} · ${number(r.qty)} ${r.unit}` })) : undefined;
  return <section className="space-y-3 rounded border border-slate-300 bg-slate-50 p-3 text-sm">
    <h4 className="font-semibold">{row.customer} · {row.item} · {row.orderNo ?? row.sourceRef}</h4>
    {row.proofs.map((proof) => <p key={proof.id}>{proof.date} · {proof.qty} {proof.unit} · LOT {proof.lot ?? "미기재"} · {proof.file} · {proof.confirmed ? "출고 확인" : "귀속 재확인"} · ECOUNT 대사 {proof.recon.join(", ") || "미확인"}</p>)}
    <form onSubmit={(e) => void submit(e)} className="flex flex-wrap items-end gap-2">
      <label>작업 <select className={control} value={action} onChange={(e) => { setAction(e.target.value); setTarget(""); setUnitConfirmed(false); }}>
        {operations.map((value) => <option key={value} value={value}>{labels[value]}</option>)}
      </select></label>
      {action === "schedule" && <>
        <label>출고예정일 <input className={control} type="date" value={plannedDate} onChange={(e) => setDate(e.target.value)} /></label>
        <label>월 지정 <input className={control} type="month" value={designatedMonth} onChange={(e) => setMonth(e.target.value)} /></label>
        <label>지역 <input className={control} value={region} onChange={(e) => setRegion(e.target.value)} /></label>
        <label>제조소 <input className={control} value={manufacturer} onChange={(e) => setManufacturer(e.target.value)} /></label>
      </>}
      {action === "carry" && <label>대상월 <input required type="month" className={control} value={target} onChange={(e) => setTarget(e.target.value)} /></label>}
      {["shipment", "linkOrder", "removeShipment", "duplicate"].includes(action) && <label>대상 <select required className={control} value={target} onChange={(e) => setTarget(e.target.value)}>
        <option value="">{targets?.length ? "선택" : "선택 가능한 대상 없음"}</option>
        {targets?.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
      </select></label>}
      {action === "linkOrder" && <label className="basis-full text-xs text-slate-700"><input type="checkbox" required checked={unitConfirmed} onChange={(e) => setUnitConfirmed(e.target.checked)} /> 대장 수량의 ‘개’와 주문 EA가 같은 기준임을 확인했습니다.</label>}
      <label>사유 <input required className={control} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <button className={primary} disabled={busy || !reason.trim()}>저장</button>
    </form>
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {!!candidates?.events.length && <ul className="text-xs text-slate-700">{candidates.events.map((event) =>
      <li key={event.id}>{timestamp(event.createdAt)} · {labels[event.action]} · {event.actor} · {event.reason}</li>)}</ul>}
  </section>;
}
