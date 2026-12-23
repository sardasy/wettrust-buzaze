import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { isValidIsoDate } from "@/lib/date-validation";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import { kstDate } from "@/modules/m7/shared/time";
import {
  buildRecallPreviewCanonicalString,
  computeRecallTargets,
  type EcountVendorContact,
  type RecallSourceLineEvidence,
  type RecallType,
  type RecallUnitSummary,
  type ReleaseDecisionSource,
} from "@/modules/m7/recall";

function serializeRun(r: {
  id: string;
  recallNo: string;
  idempotencyKey: string | null;
  previewHash: string | null;
  recallType: string;
  lotId: string;
  manufacturerCode: string;
  itemCode: string;
  normalizedLotNo: string;
  asOfDate: string;
  asOfAt: Date;
  startedAt: Date;
  completedAt: Date;
  elapsedMs: number;
  totalShippedQty: { toString(): string } | number;
  confirmedShippedQty: { toString(): string } | number;
  traceCompletenessPct: { toString(): string } | number | null;
  unitSummariesJson: unknown;
  unconfirmedLineCount: number;
  totalCustomerCount: number;
  contactableCustomerCount: number;
  scopeLimitationsJson: unknown;
  reason: string;
  executedBy: string;
  createdAt: Date;
  targets: Array<{
    id: string;
    customerCode: string | null;
    customerName: string;
    customerNameAliasesJson: unknown;
    unit: string;
    shipmentLineCount: number;
    shippedQty: { toString(): string } | number;
    confirmed: boolean;
    contactable: boolean;
    contactSource: string;
    contactSummary: string | null;
    sourceLinesJson: unknown;
  }>;
}) {
  return {
    id: r.id,
    recallNo: r.recallNo,
    idempotencyKey: r.idempotencyKey,
    previewHash: r.previewHash,
    recallType: r.recallType,
    lotId: r.lotId,
    manufacturerCode: r.manufacturerCode,
    itemCode: r.itemCode,
    normalizedLotNo: r.normalizedLotNo,
    asOfDate: r.asOfDate,
    asOfAt: r.asOfAt.toISOString(),
    startedAt: r.startedAt.toISOString(),
    completedAt: r.completedAt.toISOString(),
    elapsedMs: r.elapsedMs,
    totalShippedQty: Number(r.totalShippedQty),
    confirmedShippedQty: Number(r.confirmedShippedQty),
    traceCompletenessPct:
      r.traceCompletenessPct !== null ? Number(r.traceCompletenessPct) : null,
    unitSummaries: Array.isArray(r.unitSummariesJson)
      ? (r.unitSummariesJson as RecallUnitSummary[])
      : [],
    unconfirmedLineCount: r.unconfirmedLineCount,
    totalCustomerCount: r.totalCustomerCount,
    contactableCustomerCount: r.contactableCustomerCount,
    scopeLimitations: Array.isArray(r.scopeLimitationsJson)
      ? (r.scopeLimitationsJson as string[])
      : [],
    reason: r.reason,
    executedBy: r.executedBy,
    createdAt: r.createdAt.toISOString(),
    targets: r.targets.map((t) => ({
      id: t.id,
      customerCode: t.customerCode,
      customerName: t.customerName,
      customerNameAliases: Array.isArray(t.customerNameAliasesJson)
        ? (t.customerNameAliasesJson as string[])
        : [],
      unit: t.unit,
      shipmentLineCount: t.shipmentLineCount,
      shippedQty: Number(t.shippedQty),
      confirmed: t.confirmed,
      contactable: t.contactable,
      contactSource: t.contactSource,
      contactSummary: t.contactSummary,
      sourceLines: Array.isArray(t.sourceLinesJson)
        ? (t.sourceLinesJson as RecallSourceLineEvidence[])
        : [],
    })),
  };
}

export async function GET(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const url = new URL(req.url);
    const lotId = url.searchParams.get("lotId")?.trim() || "";
    const recallType = url.searchParams.get("recallType")?.trim().toUpperCase() || "";

    const runs = await prisma.recallRun.findMany({
      where: {
        ...(lotId ? { lotId } : {}),
        ...(recallType === "MOCK" || recallType === "ACTUAL" ? { recallType } : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 50,
      include: { targets: { orderBy: { shippedQty: "desc" } } },
    });

    return NextResponse.json({
      runs: runs.map(serializeRun),
    });
  } catch (e) {
    return toM7Response(e);
  }
}

export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  const serverStartedAt = new Date();

  try {
    const body = (await req.json()) as {
      lotId?: string;
      recallType?: string;
      reason?: string;
      asOfDate?: string;
      asOfAt?: string;
      startedAt?: string;
      preview?: boolean;
      previewHash?: string;
      idempotencyKey?: string;
    };

    const lotId = (body.lotId ?? "").trim();
    const recallType: RecallType =
      body.recallType?.trim().toUpperCase() === "ACTUAL" ? "ACTUAL" : "MOCK";
    const reason =
      (body.reason ?? "").trim() ||
      (recallType === "MOCK" ? "정기 모의회수 훈련" : "실제 회수 개시");
    const isPreview = Boolean(body.preview);
    const idempotencyKey = body.idempotencyKey?.trim() || null;
    const submittedPreviewHash = body.previewHash?.trim() || null;

    if (!lotId) {
      return NextResponse.json(
        { code: "INVALID_INPUT", message: "회수 대상 LOT를 선택하세요." },
        { status: 400 }
      );
    }

    const asOfDate = (body.asOfDate ?? "").trim() || kstDate(new Date());
    if (!isValidIsoDate(asOfDate)) {
      return NextResponse.json(
        { code: "INVALID_DATE", message: `유효한 기준일(YYYY-MM-DD)이 아닙니다: ${asOfDate}` },
        { status: 400 }
      );
    }

    // 저장 시 미리보기 해시 필수 (미리보기 없이 바로 저장 차단)
    if (!isPreview && !submittedPreviewHash) {
      return NextResponse.json(
        {
          code: "PREVIEW_REQUIRED",
          message: "저장 전 미리보기를 먼저 실행해 대상 목록을 확인하세요.",
        },
        { status: 400 }
      );
    }

    // 저장 재시도 중복 방지 (동일 idempotencyKey 재요청 시 기존 저장 결과 반환)
    if (!isPreview && idempotencyKey) {
      const existing = await prisma.recallRun.findUnique({
        where: { idempotencyKey },
        include: { targets: { orderBy: { shippedQty: "desc" } } },
      });
      if (existing) {
        return NextResponse.json(
          { duplicate: true, run: serializeRun(existing) },
          { status: 200 }
        );
      }
    }

    const asOfAt =
      body.asOfAt && !Number.isNaN(Date.parse(body.asOfAt))
        ? new Date(body.asOfAt)
        : new Date();
    const startedAt =
      body.startedAt && !Number.isNaN(Date.parse(body.startedAt))
        ? new Date(body.startedAt)
        : serverStartedAt;

    const lot = await prisma.lot.findUnique({
      where: { id: lotId },
      include: {
        decisions: {
          orderBy: [{ decidedAt: "desc" }, { id: "desc" }],
          take: 1,
        },
      },
    });
    if (!lot) {
      return NextResponse.json(
        { code: "LOT_NOT_FOUND", message: "LOT를 찾을 수 없습니다." },
        { status: 404 }
      );
    }

    // P1-2: 미연결 후보(lotId: null)는 SQL 문자열 일치 대신 동일 제조소·품목의 모든 lotNo 후보를 조회한 뒤
    // normalizeLotNo()로 정확히 정규화 비교해 "A  B" vs "A B" 누락을 원천 차단한다.
    const shipDateCutoff = new Date(`${asOfDate}T23:59:59.999Z`);
    const [shipmentLines, vendors] = await Promise.all([
      prisma.shipmentLine.findMany({
        where: {
          shipDate: { lte: shipDateCutoff },
          batch: {
            manufacturerCode: lot.manufacturerCode,
          },
          OR: [
            { lotId: lot.id },
            {
              lotId: null,
              ecountItemCode: lot.itemCode,
              lotNo: { not: null },
            },
          ],
        },
        orderBy: [{ shipDate: "asc" }, { id: "asc" }],
        include: {
          exportLines: {
            orderBy: { createdAt: "asc" },
            take: 1,
            include: {
              exportLog: { select: { exportedAt: true } },
              releaseDecision: { select: { id: true, decision: true, decidedAt: true } },
            },
          },
        },
      }),
      prisma.vendor.findMany({
        where: { ecountVendorCode: { not: null } },
        select: {
          ecountVendorCode: true,
          name: true,
          contactPhone: true,
          contactEmail: true,
        },
      }),
    ]);

    const vendorsByEcountCode = new Map<string, EcountVendorContact>();
    for (const v of vendors) {
      if (v.ecountVendorCode) {
        vendorsByEcountCode.set(v.ecountVendorCode.trim(), {
          ecountVendorCode: v.ecountVendorCode.trim(),
          name: v.name,
          contactPhone: v.contactPhone,
          contactEmail: v.contactEmail,
        });
      }
    }

    const latestLotDecision = lot.decisions[0] ?? null;

    const computed = computeRecallTargets({
      lotId: lot.id,
      normalizedLotNo: lot.normalizedLotNo,
      shipments: shipmentLines.map((s) => {
        const expLine = s.exportLines[0] ?? null;
        const expDec = expLine?.releaseDecision ?? null;

        // 판정 근거의 출처와 시점을 명시 구분 (출고 엑셀 당시 판정 vs 현재 LOT 사후 판정 vs 없음)
        let releaseDecisionId: string | null = null;
        let releaseDecisionStatus: string | null = null;
        let releaseDecisionSource: ReleaseDecisionSource = "NONE";
        let releaseDecisionDecidedAt: string | null = null;
        let exportedAt: string | null = null;

        if (expDec) {
          releaseDecisionId = expDec.id;
          releaseDecisionStatus = expDec.decision;
          releaseDecisionSource = "EXPORT_AT_SHIPMENT";
          releaseDecisionDecidedAt = expDec.decidedAt.toISOString();
          exportedAt = expLine.exportLog.exportedAt.toISOString();
        } else if (latestLotDecision) {
          releaseDecisionId = latestLotDecision.id;
          releaseDecisionStatus = latestLotDecision.decision;
          releaseDecisionSource = "CURRENT_LOT_DECISION";
          releaseDecisionDecidedAt = latestLotDecision.decidedAt.toISOString();
        }

        return {
          shipmentLineId: s.id,
          batchId: s.batchId,
          shipDate: s.shipDate.toISOString().slice(0, 10),
          lotId: s.lotId,
          lotNo: s.lotNo,
          customerCode: s.customerCode,
          customerName: s.customerName,
          shippedQty: Number(s.qty),
          unit: s.unit || "EA",
          releaseDecisionId,
          releaseDecisionStatus,
          releaseDecisionSource,
          releaseDecisionDecidedAt,
          exportedAt,
        };
      }),
      vendorsByEcountCode,
    });

    const currentPreviewHash = createHash("sha256")
      .update(`${lot.id}|${asOfDate}|${buildRecallPreviewCanonicalString(computed)}`)
      .digest("hex");

    const completedAt = new Date();
    const elapsedMs = Math.max(0, completedAt.getTime() - startedAt.getTime());

    const previewPayload = {
      preview: true,
      previewHash: currentPreviewHash,
      idempotencyKey: idempotencyKey ?? randomUUID(),
      lotId: lot.id,
      manufacturerCode: lot.manufacturerCode,
      itemCode: lot.itemCode,
      normalizedLotNo: lot.normalizedLotNo,
      recallType,
      asOfDate,
      startedAt: startedAt.toISOString(),
      elapsedMs,
      reason,
      ...computed,
    };

    if (isPreview) {
      return NextResponse.json(previewPayload);
    }

    // P1-1: 미리보기 이후 원출하 행·수량·판정이 바뀌었으면 409 PREVIEW_STALE로 차단하고 재확인 요구!
    if (submittedPreviewHash !== currentPreviewHash) {
      return NextResponse.json(
        {
          code: "PREVIEW_STALE",
          message:
            "미리보기 이후 기준일 이내 출하 또는 판정 데이터가 변경되었습니다. 최신 미리보기를 다시 확인한 뒤 저장하세요.",
          preview: {
            ...previewPayload,
            idempotencyKey: randomUUID(),
          },
        },
        { status: 409 }
      );
    }

    const dateTag = completedAt.toISOString().slice(0, 10).replace(/-/g, "");
    const suffix = createHash("sha256")
      .update(`${recallType}:${lot.id}:${completedAt.getTime()}:${Math.random()}`)
      .digest("hex")
      .slice(0, 6)
      .toUpperCase();
    const recallNo = `${recallType === "ACTUAL" ? "RECALL" : "MOCK"}-${dateTag}-${suffix}`;

    try {
      const created = await prisma.recallRun.create({
        data: {
          recallNo,
          idempotencyKey,
          previewHash: currentPreviewHash,
          recallType,
          lotId: lot.id,
          manufacturerCode: lot.manufacturerCode,
          itemCode: lot.itemCode,
          normalizedLotNo: lot.normalizedLotNo,
          asOfDate,
          asOfAt,
          startedAt,
          completedAt,
          elapsedMs,
          totalShippedQty: String(computed.totalShippedQty),
          confirmedShippedQty: String(computed.confirmedShippedQty),
          traceCompletenessPct:
            computed.traceCompletenessPct !== null
              ? String(computed.traceCompletenessPct)
              : null,
          unitSummariesJson: computed.unitSummaries as unknown as Prisma.InputJsonValue,
          unconfirmedLineCount: computed.unconfirmedLineCount,
          totalCustomerCount: computed.totalCustomerCount,
          contactableCustomerCount: computed.contactableCustomerCount,
          scopeLimitationsJson: computed.scopeLimitations,
          reason,
          executedBy: user,
          targets: {
            create: computed.targets.map((t) => ({
              customerCode: t.customerCode,
              customerName: t.customerName,
              customerNameAliasesJson: t.customerNameAliases,
              unit: t.unit,
              shipmentLineCount: t.shipmentLineCount,
              shippedQty: String(t.shippedQty),
              confirmed: t.confirmed,
              contactable: t.contactable,
              contactSource: t.contactSource,
              contactSummary: t.contactSummary,
              sourceLinesJson: t.sourceLines as unknown as Prisma.InputJsonValue,
            })),
          },
        },
        include: { targets: { orderBy: { shippedQty: "desc" } } },
      });

      return NextResponse.json(
        { duplicate: false, run: serializeRun(created) },
        { status: 201 }
      );
    } catch (err) {
      if (
        idempotencyKey &&
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        const existing = await prisma.recallRun.findUnique({
          where: { idempotencyKey },
          include: { targets: { orderBy: { shippedQty: "desc" } } },
        });
        if (existing) {
          return NextResponse.json(
            { duplicate: true, run: serializeRun(existing) },
            { status: 200 }
          );
        }
      }
      throw err;
    }
  } catch (e) {
    return toM7Response(e);
  }
}
