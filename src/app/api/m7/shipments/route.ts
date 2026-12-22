import { isValidIsoDate } from "@/lib/date-validation";
import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import {
  computeCompletedQtyByLotIds,
  recordIncidentIfUnreleased,
  upsertLotFromActivity,
} from "@/modules/m7/release/infra/service";
import { kstDate } from "@/modules/m7/shared/time";

function normHeader(v: unknown): string {
  return String(v ?? "").replace(/\s+/g, "").trim().toLowerCase();
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object" && "result" in (v as Record<string, unknown>)) {
    return cellText((v as { result: unknown }).result);
  }
  return String(v).trim();
}

function unwrapCell(v: unknown): unknown {
  if (v && typeof v === "object" && "result" in (v as Record<string, unknown>)) {
    return unwrapCell((v as { result: unknown }).result);
  }
  return v;
}

function parseDateCell(v: unknown, fallback: string): string | null {
  const raw = unwrapCell(v);
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) return raw.toISOString().slice(0, 10);
  // Excel numeric serial date (days since 1899-12-30)
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 30000 && raw < 80000) {
    const ms = Date.UTC(1899, 11, 30) + Math.round(raw) * 86_400_000;
    return new Date(ms).toISOString().slice(0, 10);
  }
  const s = cellText(raw);
  const m = s.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  return s ? null : fallback;
}

export async function GET(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const [batches, manufacturers, prodOrders, items] = await Promise.all([
      prisma.shipmentReportBatch.findMany({
        orderBy: [{ uploadedAt: "desc" }, { id: "desc" }],
        take: 30,
        include: {
          lines: {
            orderBy: { lineNo: "asc" },
            include: {
              lot: {
                include: {
                  decisions: { orderBy: [{ decidedAt: "desc" }, { id: "desc" }], take: 1 },
                },
              },
              unreleasedIncident: {
                select: { id: true, incidentCode: true, status: true },
              },
            },
          },
          exportLogs: { select: { id: true, exportedAt: true } },
        },
      }),
      prisma.manufacturer.findMany({
        where: { active: true, code: { not: "SEJONG" } },
        orderBy: { code: "asc" },
        select: { id: true, code: true, name: true, ecountWarehouseCode: true },
      }),
      prisma.productionOrder.findMany({
        include: { lines: true },
      }),
      prisma.item.findMany({
        where: {
          OR: [{ ecountCode: { not: null } }, { ecountItemCode: { not: null } }],
        },
        select: { ecountCode: true, ecountItemCode: true, defaultUnitPrice: true },
      }),
    ]);

    const defaultPriceByCode = new Map<string, number>();
    for (const item of items) {
      if (item.defaultUnitPrice != null) {
        const price = Number(item.defaultUnitPrice);
        if (Number.isFinite(price)) {
          if (item.ecountCode) defaultPriceByCode.set(item.ecountCode, price);
          if (item.ecountItemCode) defaultPriceByCode.set(item.ecountItemCode, price);
        }
      }
    }

    const poById = new Map(prodOrders.map((p) => [p.id, p]));
    // Aggregate split shipments by (productionOrderId, ecountItemCode)
    const shippedByOrderItem = new Map<string, number>();
    for (const b of batches) {
      for (const l of b.lines) {
        if (l.productionOrderId && l.ecountItemCode) {
          const k = `${l.productionOrderId}\u0001${l.ecountItemCode}`;
          shippedByOrderItem.set(k, (shippedByOrderItem.get(k) ?? 0) + Number(l.qty));
        }
      }
    }

    return NextResponse.json({
      batches: batches.map((b) => {
        const mappedLines = b.lines.map((l) => {
          const po = l.productionOrderId ? poById.get(l.productionOrderId) : undefined;
          const poLine = po?.lines.find((pl) => pl.finishedItemId === l.ecountItemCode);
          const cumulativeShipped =
            l.productionOrderId && l.ecountItemCode
              ? shippedByOrderItem.get(`${l.productionOrderId}\u0001${l.ecountItemCode}`) ?? Number(l.qty)
              : null;
          const latestDecision = l.lot?.decisions[0]?.decision ?? null;
          const releaseStatus = !l.matched
            ? "UNMAPPED"
            : !l.lotId
              ? "LOT_UNLINKED"
              : l.unreleasedIncident?.status === "OPEN"
                ? "OPEN_INCIDENT"
                : l.unreleasedIncident?.status === "ESCALATED_RECALL"
                  ? "ESCALATED_RECALL"
                  : latestDecision ?? "NOT_RELEASED";
          return {
            ...l,
            lot: undefined,
            unreleasedIncident: undefined,
            qty: String(l.qty),
            shipDate: l.shipDate.toISOString().slice(0, 10),
            linkedOrderNo: po?.orderNo ?? l.orderNo ?? null,
            orderedQty: poLine?.orderQty ?? null,
            cumulativeShippedQty: cumulativeShipped,
            defaultUnitPrice:
              l.ecountItemCode && defaultPriceByCode.has(l.ecountItemCode)
                ? defaultPriceByCode.get(l.ecountItemCode)!
                : null,
            releaseStatus,
            openIncidentCode:
              l.unreleasedIncident?.status === "OPEN"
                ? l.unreleasedIncident.incidentCode
                : null,
          };
        });
        const blockedCount = mappedLines.filter((l) => l.releaseStatus !== "PASS").length;
        const passCount = mappedLines.length - blockedCount;
        return {
          id: b.id,
          fileName: b.fileName,
          fileSha256: b.fileSha256,
          manufacturerCode: b.manufacturerCode,
          batchKind: b.batchKind,
          parentBatchId: b.parentBatchId,
          uploadedBy: b.uploadedBy,
          uploadedAt: b.uploadedAt.toISOString(),
          totalLines: b.lines.length,
          unmappedCount: b.lines.filter((l) => !l.matched).length,
          blockedCount,
          passCount,
          exportCount: b.exportLogs.length,
          totalQty: b.lines.reduce((s, l) => s + Number(l.qty), 0),
          lines: mappedLines,
        };
      }),
      manufacturers,
    });
  } catch (e) {
    return toM7Response(e);
  }
}

export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const form = await req.formData();
    const file = form.get("file");
    const manufacturerCode = String(form.get("manufacturerCode") || "").trim();
    if (!(file instanceof File)) {
      return NextResponse.json({ code: "INVALID_INPUT", message: "제조소 출하보고 엑셀 파일(.xlsx)을 업로드하세요." }, { status: 400 });
    }
    if (!manufacturerCode || manufacturerCode === "SEJONG") {
      return NextResponse.json({ code: "INVALID_MANUFACTURER", message: "출하 제조소(뉴앤뉴/다이아제약)를 선택하세요." }, { status: 400 });
    }

    const mfr = await prisma.manufacturer.findFirst({ where: { code: manufacturerCode, active: true } });
    if (!mfr) {
      return NextResponse.json({ code: "INVALID_MANUFACTURER", message: `등록되지 않은 제조소입니다: ${manufacturerCode}` }, { status: 400 });
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const fileSha256 = createHash("sha256").update(bytes).digest("hex");

    // Idempotent file check: same file re-upload returns existing batch with 0 duplicate slips!
    const existingBatch = await prisma.shipmentReportBatch.findUnique({
      where: { fileSha256 },
      include: { lines: { orderBy: { lineNo: "asc" } } },
    });
    if (existingBatch) {
      return NextResponse.json({
        duplicate: true,
        batch: {
          ...existingBatch,
          uploadedAt: existingBatch.uploadedAt.toISOString(),
          unmappedCount: existingBatch.lines.filter((l) => !l.matched).length,
          lines: existingBatch.lines.map((l) => ({
            ...l,
            qty: String(l.qty),
            shipDate: l.shipDate.toISOString().slice(0, 10),
          })),
        },
      });
    }

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(bytes) as unknown as Parameters<typeof wb.xlsx.load>[0]);
    const ws = wb.worksheets[0];
    if (!ws) {
      return NextResponse.json({ code: "EMPTY_WORKBOOK", message: "엑셀 시트가 비어 있습니다." }, { status: 400 });
    }

    const grid: unknown[][] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const vals = Array.isArray(row.values) ? row.values.slice(1) : [];
      grid.push(vals);
    });

    const headerIdx = grid.findIndex((r) =>
      r.some((c) => /품목코드|품번|품명|제품명/.test(normHeader(c))) &&
      r.some((c) => /수량|출하수량|출고수량/.test(normHeader(c)))
    );
    if (headerIdx < 0) {
      return NextResponse.json(
        { code: "NO_HEADER", message: "출하보고 헤더(품목코드/품명, 수량)를 찾을 수 없습니다." },
        { status: 400 }
      );
    }

    const header = grid[headerIdx].map(normHeader);
    const findCol = (patterns: RegExp[]) => {
      for (const re of patterns) {
        const idx = header.findIndex((h) => re.test(h));
        if (idx >= 0) return idx;
      }
      return -1;
    };

    const dateCol = findCol([/출하일|출고일|일자|날짜/]);
    const custCol = findCol([/거래처|고객사|납품처|수신처/]);
    const orderCol = findCol([/발주번호|주문번호|po/i]);
    const codeCol = findCol([/품목코드|품번/]);
    const nameCol = findCol([/품목명|품명|제품명/]);
    const qtyCol = findCol([/출하수량|출고수량|수량/]);
    const unitCol = findCol([/단위/]);
    const lotCol = findCol([/lot|로트/i]);
    const memoCol = findCol([/비고|적요|메모/]);
    const slipCol = findCol([/전표번호|출하번호|송장번호|키/]);

    const [items, prodOrders, existingSourceKeys, vendors] = await Promise.all([
      prisma.item.findMany({ where: { ecountCode: { not: null }, isActive: true } }),
      prisma.productionOrder.findMany({ select: { id: true, orderNo: true } }),
      prisma.shipmentLine.findMany({ select: { sourceKey: true } }),
      prisma.vendor.findMany({
        select: { ecountVendorCode: true, name: true, legalName: true, aliases: true },
      }),
    ]);

    const normCust = (s: string) =>
      s.replace(/㈜|\(주\)|주식회사/g, "").replace(/\s+/g, "").toLowerCase();
    const vendorCodeByNorm = new Map<string, string>();
    for (const v of vendors) {
      const code = v.ecountVendorCode?.trim();
      if (!code) continue;
      for (const cand of [v.name, v.legalName ?? "", ...(v.aliases ?? [])]) {
        const k = normCust(cand);
        if (k) vendorCodeByNorm.set(k, code);
      }
    }

    const itemByCode = new Map(items.map((i) => [i.ecountCode!.toUpperCase(), i]));
    const itemByName = new Map(items.map((i) => [i.name.replace(/\s+/g, "").toLowerCase(), i]));
    const poByNo = new Map(prodOrders.map((p) => [p.orderNo.toLowerCase(), p.id]));
    const seenKeys = new Set(existingSourceKeys.map((s) => s.sourceKey));
    const today = kstDate(new Date());

    const parsedLines: Array<{
      lineNo: number;
      sourceKey: string;
      shipDate: Date;
      customerCode: string | null;
      customerName: string;
      orderNo: string | null;
      rawItemCode: string | null;
      rawItemName: string;
      ecountItemCode: string | null;
      matched: boolean;
      qty: string;
      unit: string;
      lotNo: string | null;
      warehouseCode: string;
      productionOrderId: string | null;
      note: string | null;
    }> = [];
    let skippedDuplicateRows = 0;

    const perFileContentOcc = new Map<string, number>();

    for (let i = headerIdx + 1; i < grid.length; i++) {
      const r = grid[i];
      const rawCode = codeCol >= 0 ? cellText(r[codeCol]) : "";
      const rawName = nameCol >= 0 ? cellText(r[nameCol]) : rawCode;
      if (!rawCode && !rawName) continue;
      if (/합계|소계|총계/.test(rawName) || /합계|소계|총계/.test(rawCode)) continue;

      const qtyRaw = Number(cellText(r[qtyCol]).replace(/,/g, ""));
      if (!Number.isFinite(qtyRaw) || qtyRaw <= 0) continue;

      const shipDateStr = dateCol >= 0 ? parseDateCell(r[dateCol], today) : today;
      if (!shipDateStr || !isValidIsoDate(shipDateStr)) {
        return NextResponse.json({
          code: "INVALID_SHIP_DATE",
          message: `출하보고 ${i + 1}행의 출하일이 유효하지 않습니다.`,
        }, { status: 400 });
      }
      const customerName = (custCol >= 0 ? cellText(r[custCol]) : "") || "직출하 고객";
      const orderNo = (orderCol >= 0 ? cellText(r[orderCol]) : "") || null;
      const lotNo = (lotCol >= 0 ? cellText(r[lotCol]) : "") || null;
      const unit = (unitCol >= 0 ? cellText(r[unitCol]) : "") || "EA";
      const note = (memoCol >= 0 ? cellText(r[memoCol]) : "") || null;
      const slipKey = slipCol >= 0 ? cellText(r[slipCol]) : "";

      const matchedItem =
        (rawCode ? itemByCode.get(rawCode.toUpperCase()) : undefined) ??
        itemByName.get(rawName.replace(/\s+/g, "").toLowerCase());

      // Content-based idempotency key (independent of Excel file metadata / row shift!)
      const contentBase = JSON.stringify([
        mfr.code,
        shipDateStr,
        customerName,
        orderNo ?? "",
        (matchedItem?.ecountCode ?? (rawCode || rawName)).toUpperCase(),
        lotNo ?? "",
        qtyRaw,
      ]);
      const occ = perFileContentOcc.get(contentBase) ?? 0;
      perFileContentOcc.set(contentBase, occ + 1);

      const sourceKey =
        slipKey ||
        createHash("sha256")
          .update(`${contentBase}#${occ}`)
          .digest("hex")
          .slice(0, 24);

      if (seenKeys.has(sourceKey)) {
        skippedDuplicateRows++;
        continue;
      }
      seenKeys.add(sourceKey);

      parsedLines.push({
        lineNo: parsedLines.length + 1,
        sourceKey,
        shipDate: new Date(`${shipDateStr}T00:00:00.000Z`),
        customerCode: vendorCodeByNorm.get(normCust(customerName)) ?? null,
        customerName,
        orderNo,
        rawItemCode: rawCode || null,
        rawItemName: rawName || rawCode,
        ecountItemCode: matchedItem?.ecountCode ?? null,
        matched: Boolean(matchedItem),
        qty: String(qtyRaw),
        unit: matchedItem?.stockUnit ?? unit,
        lotNo,
        warehouseCode: mfr.ecountWarehouseCode,
        productionOrderId: orderNo ? poByNo.get(orderNo.toLowerCase()) ?? null : null,
        note,
      });
    }

    if (parsedLines.length === 0) {
      return NextResponse.json(
        {
          code: skippedDuplicateRows > 0 ? "ALL_DUPLICATE" : "EMPTY_LINES",
          message:
            skippedDuplicateRows > 0
              ? `모든 출하 행(${skippedDuplicateRows}건)이 이미 등록된 중복 전표입니다.`
              : "유효한 출하 행이 없습니다.",
        },
        { status: skippedDuplicateRows > 0 ? 409 : 400 }
      );
    }

    // P1-2: 출하보고 배치 생성 + LOT 연결 + 무판정 사건 기록 + M-4 수량 초과 검증을 단일 트랜잭션으로 처리
    const warnings: string[] = [];
    const createdIncidents: Array<{
      id: string;
      incidentCode: string;
      lineNo: number;
      sameDayRelease: boolean;
    }> = [];

    const created = await prisma.$transaction(async (tx) => {
      const batch = await tx.shipmentReportBatch.create({
        data: {
          fileName: file.name,
          fileSha256,
          manufacturerCode: mfr.code,
          uploadedBy: user,
          lines: { create: parsedLines },
        },
        include: { lines: { orderBy: { lineNo: "asc" } } },
      });

      for (const l of batch.lines) {
        let linkedLotId: string | null = null;
        if (l.lotNo && l.ecountItemCode) {
          const lotRes = await upsertLotFromActivity(tx, {
            manufacturerCode: mfr.code,
            itemCode: l.ecountItemCode,
            rawLotNo: l.lotNo,
            actor: user,
          });
          linkedLotId = lotRes.lot.id;
          await tx.shipmentLine.update({
            where: { id: l.id },
            data: { lotId: linkedLotId },
          });
          l.lotId = linkedLotId;
          if (lotRes.leadingZeroConflictWith) {
            warnings.push(
              `${l.lineNo}행 LOT(${l.lotNo}): 앞자리 0만 다른 유사 LOT(${lotRes.leadingZeroConflictWith})가 존재합니다.`
            );
          }

          // M-4 + P1-5: 완료 기록(역분개 포함) 기준 실시간 계산으로 출하 수량 초과 경고
          const completedMap = await computeCompletedQtyByLotIds(tx, [linkedLotId]);
          const totalCompleted = completedMap.get(linkedLotId) ?? 0;
          if (totalCompleted > 0) {
            const agg = await tx.shipmentLine.aggregate({
              where: { lotId: linkedLotId },
              _sum: { qty: true },
            });
            const totalShipped = Number(agg._sum.qty ?? 0);
            if (totalShipped > totalCompleted) {
              warnings.push(
                `${l.lineNo}행 LOT(${lotRes.lot.normalizedLotNo}): 누적 출하 수량(${totalShipped.toLocaleString()}EA)이 LOT 완료 수량(${totalCompleted.toLocaleString()}EA)을 초과했습니다.`
              );
            }
          }
        }

        if (l.matched && l.ecountItemCode) {
          const inc = await recordIncidentIfUnreleased(tx, {
            shipmentLineId: l.id,
            lotId: linkedLotId,
            lotNoRaw: l.lotNo,
            manufacturerCode: mfr.code,
            itemCode: l.ecountItemCode,
            customerName: l.customerName,
            qty: Number(l.qty),
            shipDate: l.shipDate,
          });
          if (inc) {
            createdIncidents.push({
              id: inc.id,
              incidentCode: inc.incidentCode,
              lineNo: l.lineNo,
              sameDayRelease: inc.sameDayRelease,
            });
            warnings.push(
              `${l.lineNo}행 무판정 출하 사건 기록(${inc.incidentCode}${inc.sameDayRelease ? " · 당일 허가" : ""}): 시장출하 PASS 판정 및 사건 해소 전까지 판매입력 엑셀이 차단됩니다.`
            );
          }
        }
      }

      return batch;
    });
    const linkedPoIds = Array.from(
      new Set(created.lines.map((l) => l.productionOrderId).filter((x): x is string => Boolean(x)))
    );
    if (linkedPoIds.length > 0) {
      const poLines = await prisma.productionOrderLine.findMany({
        where: { orderId: { in: linkedPoIds } },
        select: { orderId: true, finishedItemId: true, completedQty: true },
      });
      const completedByKey = new Map<string, number>();
      for (const pl of poLines) {
        const k = `${pl.orderId}\u0001${pl.finishedItemId}`;
        completedByKey.set(k, (completedByKey.get(k) ?? 0) + Number(pl.completedQty));
      }
      for (const l of created.lines) {
        if (!l.productionOrderId || !l.ecountItemCode) continue;
        const k = `${l.productionOrderId}\u0001${l.ecountItemCode}`;
        const completed = completedByKey.get(k);
        if (completed !== undefined && Number(l.qty) > completed) {
          warnings.push(
            `${l.rawItemName}(${l.ecountItemCode}): 출하 ${Number(l.qty).toLocaleString()}EA가 생산완료(${completed.toLocaleString()}EA)를 초과합니다.`
          );
        }
      }
    }

    return NextResponse.json(
      {
        duplicate: false,
        skippedDuplicateRows,
        warnings,
        incidentsCreated: createdIncidents,
        batch: {
          ...created,
          uploadedAt: created.uploadedAt.toISOString(),
          unmappedCount: created.lines.filter((l) => !l.matched).length,
          lines: created.lines.map((l) => ({
            ...l,
            qty: String(l.qty),
            shipDate: l.shipDate.toISOString().slice(0, 10),
          })),
        },
      },
      { status: 201 }
    );
  } catch (e) {
    return toM7Response(e);
  }
}
