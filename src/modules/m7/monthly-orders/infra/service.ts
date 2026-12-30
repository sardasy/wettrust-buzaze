import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  findPotentialLedgerOrderDuplicates,
  orderMonth,
  shipmentState,
  summarize,
  visibleEntries,
  type MonthlyEntry,
} from "..";
import { validDate, validMonth } from "../workbook";

type Db = Prisma.TransactionClient;
const sourceOf = (value: unknown) => value as MonthlyEntry;
const asJson = (value: object) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const day = (value: Date) => value.toISOString().slice(0, 10);
const normalized = (value: string) => value.replace(/주식회사|[㈜]|\(주\)|\s+/g, "").toLowerCase();
export class MonthlyError extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message); }
}

export function parseMonth(value: string) {
  if (value === "unassigned") return null;
  if (!validMonth(value)) throw new MonthlyError("INVALID_MONTH", "유효한 집계월을 선택하세요.");
  return value;
}

const findClose = (db: Db, month: string) => db.monthlyOrderClose.findFirst({
  where: { month, reopenedAt: null }, orderBy: { version: "desc" },
});

async function entries(db: Db): Promise<MonthlyEntry[]> {
  const [orders, metadata] = await Promise.all([
    db.customerOrderLine.findMany({
      include: { customerOrder: { include: { productionOrder: { include: { manufacturer: true } } } } },
      orderBy: [{ customerOrderId: "asc" }, { lineNo: "asc" }],
    }),
    db.monthlyOrderRow.findMany({ orderBy: { id: "asc" } }),
  ]);
  const metaByOrder = new Map(metadata.filter((row) => row.orderLineId).map((row) => [row.orderLineId, row]));
  const linkedRows = new Set<string>();
  const result = orders.map((line): MonthlyEntry => {
    const order = line.customerOrder;
    const meta = metaByOrder.get(line.id);
    if (meta) linkedRows.add(meta.id);
    const source = meta?.source ? sourceOf(meta.source) : null;
    return {
      id: meta?.id ?? `order:${line.id}`, orderLineId: line.id, orderNo: order.orderNo,
      customerCode: order.ecountCustomerCode, customer: order.customerName,
      item: line.finishedItemCode ?? "", name: line.rawName, productionOrderId: order.productionOrderId,
      qty: line.needsQtyReview ? null : line.eaQty, unit: source?.unit ?? "EA",
      plannedDate: meta?.plannedDate ?? null, designatedMonth: meta?.designatedMonth ?? null,
      carriedTo: meta?.carriedTo ?? null,
      region: meta?.region ?? "", manufacturer: meta?.manufacturer ?? order.productionOrder?.manufacturer.code ?? "",
      cancelled: order.status === "CANCELLED", exclusion: meta?.exclusion ?? null,
      sourceRef: source?.sourceRef ?? null, sourceMonth: source?.sourceMonth ?? null, review: source?.review ?? null,
    };
  });
  for (const meta of metadata) {
    if (!meta.source || linkedRows.has(meta.id)) continue;
    result.push({
      ...sourceOf(meta.source), plannedDate: meta.plannedDate, designatedMonth: meta.designatedMonth,
      carriedTo: meta.carriedTo, exclusion: meta.exclusion, region: meta.region ?? "", manufacturer: meta.manufacturer ?? "",
      orderLineId: meta.orderLineId,
    });
  }
  return result;
}

function inMonth(rows: MonthlyEntry[], month: string | null) {
  return rows.flatMap((row) => visibleEntries(row, month).map(({ exclusion }) => ({
    ...row, exclusion, review: row.designatedMonth && row.plannedDate && row.designatedMonth !== row.plannedDate.slice(0, 7)
      ? [row.review, "지정월과 출고예정월 다름"].filter(Boolean).join(" / ") : row.review,
  })));
}

const shipmentSelect = {
  id: true, shipDate: true, qty: true, unit: true, lotNo: true, ecountItemCode: true, customerCode: true, customerName: true,
  orderNo: true, productionOrderId: true, matched: true, batch: { select: { fileName: true, manufacturerCode: true } },
} satisfies Prisma.ShipmentLineSelect;
type Shipment = Prisma.ShipmentLineGetPayload<{ select: typeof shipmentSelect }>;

function eligible(row: MonthlyEntry, shipment: Shipment) {
  return shipment.matched && shipment.qty.gt(0) && shipment.ecountItemCode === row.item && shipment.unit === "EA" &&
    (row.unit === "EA" || (row.unit === "개" && !!row.orderLineId)) &&
    (row.productionOrderId === null || shipment.productionOrderId === row.productionOrderId) &&
    (row.customerCode ? shipment.customerCode === row.customerCode : normalized(shipment.customerName) === normalized(row.customer));
}

function shipmentView(line: Shipment) {
  return { id: line.id, date: day(line.shipDate), qty: line.qty.toString(), unit: line.unit,
    lot: line.lotNo, file: line.batch.fileName, orderNo: line.orderNo, customer: line.customerName };
}

async function evidence(db: Db, rows: MonthlyEntry[]) {
  const links = await db.monthlyOrderShipment.findMany({ where: { rowId: { in: rows.map((row) => row.id) } } });
  const ids = links.map((link) => link.shipmentLineId);
  const [shipments, recon] = await Promise.all([
    db.shipmentLine.findMany({ where: { id: { in: ids } }, select: shipmentSelect }),
    db.ecountSalesReconLine.findMany({
      where: { shipmentLineId: { in: ids } }, select: { shipmentLineId: true, status: true, batchId: true },
      orderBy: [{ batch: { uploadedAt: "desc" } }, { id: "desc" }],
    }),
  ]);
  const byId = new Map(shipments.map((s) => [s.id, s]));
  const byRow = new Map<string, typeof links>();
  for (const link of links) {
    const list = byRow.get(link.rowId) ?? [];
    list.push(link);
    byRow.set(link.rowId, list);
  }
  const latestRecon = new Map<string, { batchId: string; statuses: Set<string> }>();
  for (const event of recon) {
    if (!event.shipmentLineId) continue;
    const latest = latestRecon.get(event.shipmentLineId) ?? { batchId: event.batchId, statuses: new Set<string>() };
    if (latest.batchId === event.batchId) latest.statuses.add(event.status);
    latestRecon.set(event.shipmentLineId, latest);
  }
  return rows.map((row) => {
    const proofs = (byRow.get(row.id) ?? []).flatMap((link) => {
      const s = byId.get(link.shipmentLineId);
      if (!s) return [];
      return [{ ...shipmentView(s), recon: [...(latestRecon.get(s.id)?.statuses ?? [])].sort(),
        confirmedBy: link.confirmedBy, confirmed: eligible(row, s) }];
    }).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    return { ...row, proofs, shipStatus: shipmentState(row.qty, proofs.filter((p) => p.confirmed).map((p) => p.qty)) };
  });
}

type WithEvidence = Awaited<ReturnType<typeof evidence>>[number];
export async function getMonthlyOrders(month: string | null, filters: URLSearchParams) {
  return prisma.$transaction(async (db) => {
    const [closed, source] = month ? await Promise.all([
      findClose(db, month), db.monthlyOrderSource.findUnique({ where: { month } }),
    ]) : [null, null];
    const base = closed ? closed.rows as unknown as MonthlyEntry[] : inMonth(await entries(db), month);
    const allRows = await evidence(db, base);
    const fit = (row: WithEvidence, field: "region" | "manufacturer" | "customer") =>
      !filters.get(field) || row[field] === filters.get(field);
    const filtered = allRows.filter((row) => fit(row, "region") && fit(row, "manufacturer") && fit(row, "customer") &&
      (!filters.get("shipStatus") || row.shipStatus === filters.get("shipStatus")) &&
      (!filters.get("orderNo") || (row.orderNo ?? "").toLowerCase().includes(filters.get("orderNo")!.trim().toLowerCase())) &&
      (!filters.get("exclusion") || (row.exclusion ?? "INCLUDED") === filters.get("exclusion")));
    const isFiltered = ["region", "manufacturer", "customer", "shipStatus", "orderNo", "exclusion"].some((k) => Boolean(filters.get(k)?.trim()));
    const history = month ? await db.monthlyOrderClose.findMany({
      where: { month }, orderBy: { version: "desc" },
      select: { version: true, closedAt: true, closedBy: true, reopenedAt: true, reopenedBy: true, reopenReason: true, summary: true },
    }) : [];
    const potentialDuplicates = findPotentialLedgerOrderDuplicates(base);
    return { rows: filtered, summary: summarize(filtered, isFiltered ? null : source?.expectedQty ?? null, month),
      wholeSummary: summarize(base, source?.expectedQty ?? null, month), source, history, closedVersion: closed?.version ?? null,
      potentialDuplicates,
      options: Object.fromEntries((["region", "customer", "manufacturer"] as const).map((key) =>
        [key, [...new Set(allRows.map((row) => row[key]).filter(Boolean))].sort()])),
      unverifiedCount: filtered.filter((row) => !row.exclusion && row.shipStatus === "UNVERIFIED").length,
      reviewCount: filtered.filter((row) => !row.exclusion && (row.review || row.qty === null || !row.item)).length };
  }, { isolationLevel: "RepeatableRead" });
}

export async function previewPotentialDuplicates(month: string, previewRows: MonthlyEntry[]) {
  const existing = inMonth(await entries(prisma), month).filter(
    (r) => r.id.startsWith("order:") && Boolean(r.orderLineId)
  );
  return findPotentialLedgerOrderDuplicates([...existing, ...previewRows]);
}

const lock = (db: Db) => db.$queryRaw`SELECT pg_advisory_xact_lock(7, 29)::text`;
async function assertOpen(db: Db, ...months: (string | null)[]) {
  const active = await db.monthlyOrderClose.findFirst({ where: {
    month: { in: [...new Set(months.filter((m): m is string => m !== null))] }, reopenedAt: null,
  } });
  if (active) throw new MonthlyError("MONTH_CLOSED", `${active.month} 마감을 재개한 뒤 변경하세요.`, 409);
}

export async function importMonthlyLedger(month: string, fileName: string, preview: Awaited<ReturnType<typeof import("../workbook").previewLedger>>, actor: string) {
  return prisma.$transaction(async (db) => {
    await lock(db);
    const old = await db.monthlyOrderSource.findUnique({ where: { month } });
    if (old?.fileHash === preview.fileHash) return { duplicate: true };
    if (old) throw new MonthlyError("SOURCE_EXISTS", "같은 월에 반영된 원본이 있습니다. 변경은 대장에서 처리하세요.", 409);
    await assertOpen(db, month);
    if (preview.errors.length) throw new MonthlyError("INVALID_SOURCE", preview.errors.join(" "));
    if (summarize(inMonth(preview.rows, month), preview.expectedQty, month).difference !== 0) {
      throw new MonthlyError("SOURCE_QTY_MISMATCH", "대장 행 수량과 월관리 원본 합계가 일치해야 반영할 수 있습니다.", 409);
    }
    await db.monthlyOrderSource.create({ data: { month, fileName, fileHash: preview.fileHash, expectedQty: preview.expectedQty, importedBy: actor } });
    await db.monthlyOrderRow.createMany({ data: preview.rows.map((row) => ({
      id: row.id, sourceKey: row.id, source: asJson(row), plannedDate: row.plannedDate, designatedMonth: row.designatedMonth,
      region: row.region, manufacturer: row.manufacturer, exclusion: row.exclusion,
    })) });
    await db.monthlyOrderEvent.create({ data: { month, action: "IMPORT", actor, reason: fileName,
      payload: asJson({ fileHash: preview.fileHash, rowCount: preview.rows.length, expectedQty: preview.expectedQty }) } });
    return { duplicate: false };
  });
}

export async function monthlyCandidates(id: string) {
  const rows = await entries(prisma);
  const row = rows.find((entry) => entry.id === id);
  if (!row) throw new MonthlyError("NOT_FOUND", "수주 행을 찾을 수 없습니다.", 404);
  const [links, shipments, events] = await Promise.all([
    prisma.monthlyOrderShipment.findMany({ select: { shipmentLineId: true, rowId: true } }),
    prisma.shipmentLine.findMany({ where: { matched: true, ecountItemCode: row.item, unit: "EA",
      ...(row.customerCode && { customerCode: row.customerCode }),
      ...(row.productionOrderId && { productionOrderId: row.productionOrderId }) },
    select: shipmentSelect, orderBy: [{ shipDate: "desc" }, { id: "desc" }] }),
    prisma.monthlyOrderEvent.findMany({ where: { rowId: id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 50 }),
  ]);
  const linked = new Set(links.map((link) => link.shipmentLineId));
  return { shipments: shipments.filter((s) => !linked.has(s.id) && eligible(row, s)).map(shipmentView),
    orders: row.sourceRef && !row.orderLineId ? rows.filter((candidate) => candidate.id.startsWith("order:") &&
      !candidate.cancelled && candidate.item === row.item && normalized(candidate.customer) === normalized(row.customer) && candidate.qty === row.qty)
      .map((candidate) => ({ id: candidate.id, orderNo: candidate.orderNo, item: candidate.item, qty: candidate.qty })) : [],
    duplicates: rows.filter((candidate) => candidate.id !== row.id && !candidate.cancelled && !candidate.exclusion &&
      candidate.qty !== 0 && candidate.item === row.item && normalized(candidate.customer) === normalized(row.customer))
      .map((candidate) => ({ id: candidate.id, label: candidate.orderNo ?? candidate.sourceRef, qty: candidate.qty, unit: candidate.unit })),
    events: events.map(({ id, action, reason, actor, createdAt }) => ({ id, action, reason, actor, createdAt })) };
}

export async function applyMonthlyAction(body: {
  action: string; month?: string; rowId?: string; reason: string; plannedDate?: string | null;
  designatedMonth?: string | null; region?: string; manufacturer?: string;
  target?: string; unitConfirmed?: boolean;
}, actor: string) {
  const reason = body.reason.trim();
  if (!reason) throw new MonthlyError("REASON_REQUIRED", "사유를 입력하세요.");
  return prisma.$transaction(async (db) => {
    await lock(db);
    if (body.action === "close" || body.action === "reopen") {
      const month = body.month && parseMonth(body.month);
      if (!month) throw new MonthlyError("INVALID_MONTH", "마감할 월을 선택하세요.");
      const active = await findClose(db, month);
      if (body.action === "reopen") {
        if (!active) throw new MonthlyError("MONTH_OPEN", "이미 열린 월입니다.", 409);
        await db.monthlyOrderClose.update({ where: { id: active.id }, data: { reopenedAt: new Date(), reopenedBy: actor, reopenReason: reason } });
      } else {
        if (active) throw new MonthlyError("MONTH_CLOSED", "이미 마감한 월입니다.", 409);
        const rows = inMonth(await entries(db), month);
        const source = await db.monthlyOrderSource.findUnique({ where: { month } });
        const summary = summarize(rows, source?.expectedQty ?? null, month);
        if (!rows.length || summary.unresolvedCount || (source && summary.difference !== 0)) {
          throw new MonthlyError("RECON_REQUIRED", "확인할 행 또는 원본 수량 차이를 먼저 해소하세요.", 409);
        }
        const potentialDuplicates = findPotentialLedgerOrderDuplicates(rows);
        if (potentialDuplicates.length > 0) {
          throw new MonthlyError(
            "DUPLICATE_REVIEW_REQUIRED",
            `기존 접수 주문과 중복 의심 행 ${potentialDuplicates.length}건이 있습니다. 행 관리에서 '기존 주문 연결' 또는 '중복 제외'로 정리한 뒤 월마감하세요.`,
            409
          );
        }
        const last = await db.monthlyOrderClose.findFirst({ where: { month }, orderBy: { version: "desc" } });
        const proofs = await evidence(db, rows);
        const detail = { ...summary, unverifiedCount: proofs.filter((r) => !r.exclusion && r.shipStatus === "UNVERIFIED").length };
        await db.monthlyOrderClose.create({ data: { month, version: (last?.version ?? 0) + 1, rows: asJson(rows),
          summary: asJson(detail), closedBy: actor } });
      }
      await db.monthlyOrderEvent.create({ data: { month, action: body.action, actor, reason, payload: {} } });
      return { ok: true };
    }

    const rows = await entries(db);
    const row = rows.find((entry) => entry.id === body.rowId);
    if (!row) throw new MonthlyError("NOT_FOUND", "수주 행을 찾을 수 없습니다.", 404);
    const month = orderMonth(row.plannedDate, row.designatedMonth);
    const record = (payload: object) => db.monthlyOrderEvent.create({ data: { rowId: row.id, month, action: body.action, actor, reason, payload: asJson(payload) } });

    if (body.action === "shipment" || body.action === "removeShipment") {
      const link = await db.monthlyOrderShipment.findUnique({ where: { shipmentLineId: body.target ?? "" } });
      if (body.action === "removeShipment") {
        if (!link || link.rowId !== row.id) throw new MonthlyError("NOT_FOUND", "출고 연결을 찾을 수 없습니다.", 404);
        await db.monthlyOrderShipment.delete({ where: { shipmentLineId: link.shipmentLineId } });
      } else {
        if (link?.rowId === row.id) return { ok: true, duplicate: true };
        if (link) throw new MonthlyError("SHIPMENT_ALREADY_LINKED", "이 출하 행은 이미 다른 수주 행에 연결됐습니다.", 409);
        const shipment = await db.shipmentLine.findUnique({ where: { id: body.target ?? "" }, select: shipmentSelect });
        if (!shipment || !eligible(row, shipment)) throw new MonthlyError("SHIPMENT_MISMATCH", "품목·고객·단위·생산발주가 확인된 출고만 연결할 수 있습니다.");
        await db.monthlyOrderShipment.create({ data: { shipmentLineId: shipment.id, rowId: row.id, confirmedBy: actor } });
      }
      await record({ shipmentLineId: body.target });
      return { ok: true };
    }

    await assertOpen(db, month, row.carriedTo);
    const next: Partial<Pick<Prisma.MonthlyOrderRowUncheckedCreateInput,
      "orderLineId" | "plannedDate" | "designatedMonth" | "region" | "manufacturer" | "exclusion" | "carriedTo" | "duplicateOf">> = {};
    switch (body.action) {
      case "schedule": {
        if (row.carriedTo) throw new MonthlyError("CARRIED", "이월을 복원한 뒤 집계월을 바꾸세요.", 409);
        const { plannedDate = row.plannedDate, designatedMonth = row.designatedMonth, region, manufacturer } = body;
        if ((plannedDate && !validDate(plannedDate)) || (designatedMonth && !validMonth(designatedMonth))) {
          throw new MonthlyError("INVALID_DATE", "유효한 출고예정일과 지정월을 입력하세요.");
        }
        await assertOpen(db, orderMonth(plannedDate, designatedMonth));
        Object.assign(next, { plannedDate, designatedMonth,
          ...(region !== undefined ? { region } : {}), ...(manufacturer !== undefined ? { manufacturer } : {}) });
        break;
      }
      case "cancel":
        Object.assign(next, { exclusion: "CANCEL", carriedTo: null, duplicateOf: null });
        break;
      case "duplicate": {
        const target = rows.find((r) => r.id === body.target);
        if (!target || target.id === row.id || target.exclusion || target.cancelled || target.qty === 0 ||
          target.item !== row.item || normalized(target.customer) !== normalized(row.customer)) {
          throw new MonthlyError("INVALID_DUPLICATE", "같은 업체·품목의 정상 기준 행을 선택하세요.");
        }
        Object.assign(next, { exclusion: "DUPLICATE", carriedTo: null, duplicateOf: target.id });
        break;
      }
      case "carry": {
        const target = body.target ?? "";
        if (!month || (row.exclusion && row.exclusion !== "CARRY") || row.cancelled || row.qty === 0 || !validMonth(target) || target <= month) {
          throw new MonthlyError("INVALID_CARRY", "이월 가능한 행과 원월 이후의 대상월을 선택하세요.");
        }
        if (target === row.carriedTo) return { ok: true, duplicate: true };
        await assertOpen(db, target);
        Object.assign(next, { exclusion: null, carriedTo: target, duplicateOf: null });
        break;
      }
      case "restore":
        Object.assign(next, { exclusion: null, carriedTo: null, duplicateOf: null });
        break;
      case "linkOrder": {
        const target = rows.find((r) => r.id === body.target);
        if (!body.unitConfirmed || !row.sourceRef || row.orderLineId || !target?.id.startsWith("order:") || !target.orderLineId ||
          target.qty !== row.qty || target.item !== row.item || normalized(target.customer) !== normalized(row.customer) || target.cancelled) {
          throw new MonthlyError("ORDER_MISMATCH", "품목·업체·수량이 일치하고 단위를 확인한 주문 행을 선택하세요.");
        }
        await assertOpen(db, orderMonth(target.plannedDate, target.designatedMonth), target.carriedTo);
        if (await db.monthlyOrderRow.findUnique({ where: { id: target.id } }) ||
          await db.monthlyOrderShipment.count({ where: { rowId: target.id } })) {
          throw new MonthlyError("ORDER_HAS_HISTORY", "선택한 주문 행에 집계 설정 또는 출고 증빙이 있어 연결할 수 없습니다.", 409);
        }
        next.orderLineId = target.orderLineId;
        break;
      }
      default: throw new MonthlyError("INVALID_ACTION", "지원하지 않는 작업입니다.");
    }
    await db.monthlyOrderRow.upsert({ where: { id: row.id },
      create: { id: row.id, orderLineId: row.orderLineId, ...next }, update: next });
    await record({ before: row, change: next,
      ...(body.action === "linkOrder" ? { unitConfirmed: true } : {}) });
    return { ok: true };
  }, { timeout: 25_000 });
}
