import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import {
  computeCompletedQtyByLotIds,
  upsertLotFromActivity,
} from "@/modules/m7/release/infra/service";
import { parseEcountTraceKey } from "@/modules/m7/release/rules";

export async function GET(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const url = new URL(req.url);
    const traceKeyParam = url.searchParams.get("traceKey")?.trim() ?? "";
    const query = url.searchParams.get("q")?.trim() ?? "";
    const manufacturerCode = url.searchParams.get("manufacturerCode")?.trim() ?? "";

    // AC-12: ECOUNT 적요 추적 키(SCM:{PO}:{LOT}:{lineKey})로 역조회
    if (traceKeyParam) {
      const parsed = parseEcountTraceKey(traceKeyParam);
      const exactKey = parsed?.raw ?? traceKeyParam;
      const exportLines = await prisma.shipmentExportLine.findMany({
        where: { traceKey: exactKey },
        include: {
          lot: {
            include: {
              decisions: { orderBy: [{ decidedAt: "desc" }, { id: "desc" }], take: 1 },
              evidences: { orderBy: { uploadedAt: "desc" } },
            },
          },
          shipmentLine: true,
          releaseDecision: true,
          exportLog: true,
        },
      });
      return NextResponse.json({
        traceKey: exactKey,
        parsed,
        matches: exportLines.map((el) => ({
          exportLogId: el.exportLogId,
          exportedAt: el.exportLog.exportedAt.toISOString(),
          fileName: el.exportLog.fileName,
          traceKey: el.traceKey,
          productionOrderNo: parsed?.productionOrderNo ?? el.shipmentLine.orderNo ?? null,
          lotId: el.lot.id,
          lotNo: el.lot.normalizedLotNo,
          manufacturerCode: el.lot.manufacturerCode,
          itemCode: el.lot.itemCode,
          qty: Number(el.qty),
          customerName: el.shipmentLine.customerName,
          shipDate: el.shipmentLine.shipDate.toISOString().slice(0, 10),
          decisionAtExport: {
            id: el.releaseDecision.id,
            decision: el.releaseDecision.decision,
            decidedByName: el.releaseDecision.decidedByName,
            decidedAt: el.releaseDecision.decidedAt.toISOString(),
          },
          currentDecision: el.lot.decisions[0]
            ? {
                id: el.lot.decisions[0].id,
                decision: el.lot.decisions[0].decision,
                decidedAt: el.lot.decisions[0].decidedAt.toISOString(),
              }
            : null,
        })),
      });
    }

    const lots = await prisma.lot.findMany({
      where: {
        ...(manufacturerCode ? { manufacturerCode } : {}),
        ...(query
          ? {
              OR: [
                { normalizedLotNo: { contains: query.toUpperCase() } },
                { rawLotNo: { contains: query, mode: "insensitive" } },
                { itemCode: { contains: query, mode: "insensitive" } },
              ],
            }
          : {}),
      },
      orderBy: [{ updatedAt: "desc" }],
      take: 100,
      include: {
        evidences: { orderBy: { uploadedAt: "desc" } },
        decisions: { orderBy: [{ decidedAt: "desc" }, { id: "desc" }], take: 5 },
        shipmentLines: { select: { id: true, qty: true } },
        incidents: { where: { status: "OPEN" }, select: { id: true, incidentCode: true } },
      },
    });

    const completedMap = await computeCompletedQtyByLotIds(
      prisma,
      lots.map((l) => l.id)
    );

    return NextResponse.json({
      lots: lots.map((l) => {
        const totalShippedQty = l.shipmentLines.reduce((s, x) => s + Number(x.qty), 0);
        const totalCompletedQty = completedMap.get(l.id) ?? 0;
        const latest = l.decisions[0] ?? null;
        return {
          id: l.id,
          manufacturerCode: l.manufacturerCode,
          itemCode: l.itemCode,
          rawLotNo: l.rawLotNo,
          normalizedLotNo: l.normalizedLotNo,
          totalCompletedQty,
          totalShippedQty,
          shippedExceedsCompleted:
            totalCompletedQty > 0 && totalShippedQty > totalCompletedQty,
          leadingZeroWarning: l.leadingZeroWarning,
          evidenceCount: l.evidences.length,
          evidences: l.evidences.map((ev) => ({
            id: ev.id,
            evidenceType: ev.evidenceType,
            fileName: ev.fileName,
            fileSha256: ev.fileSha256,
            fileSize: ev.fileSize,
            note: ev.note,
            uploadedBy: ev.uploadedBy,
            uploadedAt: ev.uploadedAt.toISOString(),
          })),
          latestDecision: latest
            ? {
                id: latest.id,
                decision: latest.decision,
                reason: latest.reason,
                decidedBy: latest.decidedBy,
                decidedByName: latest.decidedByName,
                reauthenticated: latest.reauthenticated,
                evidenceCount: latest.evidenceCount,
                decidedAt: latest.decidedAt.toISOString(),
              }
            : null,
          openIncidentCount: l.incidents.length,
          createdAt: l.createdAt.toISOString(),
        };
      }),
    });
  } catch (e) {
    return toM7Response(e);
  }
}

export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const body = (await req.json()) as {
      manufacturerCode?: string;
      itemCode?: string;
      lotNo?: string;
      completedQty?: number;
    };

    const manufacturerCode = (body.manufacturerCode ?? "").trim();
    const itemCode = (body.itemCode ?? "").trim();
    const rawLotNo = (body.lotNo ?? "").trim();
    if (!manufacturerCode || !itemCode || !rawLotNo) {
      return NextResponse.json(
        { code: "INVALID_INPUT", message: "제조소, 품목코드, LOT 번호를 모두 입력하세요." },
        { status: 400 }
      );
    }

    const res = await upsertLotFromActivity(prisma, {
      manufacturerCode,
      itemCode,
      rawLotNo,
      actor: user,
    });
    const completedMap = await computeCompletedQtyByLotIds(prisma, [res.lot.id]);

    return NextResponse.json(
      {
        lot: {
          ...res.lot,
          totalCompletedQty: completedMap.get(res.lot.id) ?? 0,
          createdAt: res.lot.createdAt.toISOString(),
          updatedAt: res.lot.updatedAt.toISOString(),
        },
        warnings: res.leadingZeroConflictWith
          ? [
              `앞자리 0만 다른 유사 LOT(${res.leadingZeroConflictWith})가 이미 존재합니다. 별개 LOT로 유지됩니다.`,
            ]
          : [],
      },
      { status: 201 }
    );
  } catch (e) {
    return toM7Response(e);
  }
}
