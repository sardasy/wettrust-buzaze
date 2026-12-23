import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import {
  loadLotRecallTargetsAsOf,
  loadSerializedActualRecallCase,
  parseIsoDateStrict,
} from "@/app/api/m7/actual-recalls/_shared";

/**
 * POST /api/m7/actual-recalls/[id]/scope-changes
 * WP-09 2차 (AC-06): 회수 개시 후 추가 출하 반영(ADD_SHIPMENT) 또는 대상 제외(EXCLUDE_TARGET)
 *
 * - ActualRecallCase.initialScopeSnapshotJson은 절대 변경하지 않는다.
 * - ActualRecallScopeChange(append-only)에 적용 전후 요약과 근거를 영구 보존한다.
 */
export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const { id: recallCaseId } = await context.params;
    const body = (await req.json()) as {
      changeType?: string;
      newScopeAsOfDate?: string;
      excludeCustomerTargetId?: string;
      reason?: string;
    };

    const changeType = (body.changeType ?? "ADD_SHIPMENT").trim().toUpperCase();
    const reason = (body.reason ?? "").trim();

    if (!["ADD_SHIPMENT", "EXCLUDE_TARGET"].includes(changeType)) {
      return NextResponse.json(
        { code: "INVALID_CHANGE_TYPE", message: `지원하지 않는 범위 변경 유형입니다: ${changeType}` },
        { status: 400 }
      );
    }
    if (!reason) {
      return NextResponse.json(
        { code: "REASON_REQUIRED", message: "범위 변경 사유를 입력하세요." },
        { status: 400 }
      );
    }

    const beforeCase = await loadSerializedActualRecallCase(recallCaseId);
    if (!beforeCase) {
      return NextResponse.json(
        { code: "RECALL_CASE_NOT_FOUND", message: "실제 회수 건을 찾을 수 없습니다." },
        { status: 404 }
      );
    }

    if (changeType === "EXCLUDE_TARGET") {
      const targetId = (body.excludeCustomerTargetId ?? "").trim();
      if (!targetId) {
        return NextResponse.json(
          { code: "TARGET_REQUIRED", message: "제외할 고객 대상을 선택하세요." },
          { status: 400 }
        );
      }

      await prisma.$transaction(async (tx) => {
        await tx.actualRecallCustomer.update({
          where: { id: targetId },
          data: { active: false },
        });
        const afterTargets = await tx.actualRecallCustomer.findMany({
          where: { recallCaseId, active: true },
        });
        await tx.actualRecallScopeChange.create({
          data: {
            recallCaseId,
            changeType,
            reason,
            beforeSummaryJson: beforeCase.summary.unitSummaries as unknown as object,
            afterSummaryJson: {
              activeCustomerCount: afterTargets.length,
              excludedCustomerTargetId: targetId,
            },
            addedSourceLinesJson: [],
            changedBy: user,
          },
        });
      });

      const updatedCase = await loadSerializedActualRecallCase(recallCaseId);
      return NextResponse.json({ recallCase: updatedCase }, { status: 201 });
    }

    // ADD_SHIPMENT: re-scan shipments up to newScopeAsOfDate and merge any newly discovered shipment lines
    const newAsOfDate = (body.newScopeAsOfDate ?? new Date().toISOString().slice(0, 10)).trim();
    if (!parseIsoDateStrict(newAsOfDate)) {
      return NextResponse.json(
        { code: "INVALID_DATE", message: `범위 기준일 형식이 올바르지 않습니다(${newAsOfDate}).` },
        { status: 400 }
      );
    }

    const loaded = await loadLotRecallTargetsAsOf(beforeCase.lotId, newAsOfDate);
    if (!loaded) {
      return NextResponse.json(
        { code: "LOT_NOT_FOUND", message: "LOT를 찾을 수 없습니다." },
        { status: 404 }
      );
    }

    // Collect already tracked shipmentLineIds
    const existingLineIds = new Set<string>();
    for (const c of beforeCase.customers) {
      for (const sl of c.sourceLines as Array<{ shipmentLineId?: string }>) {
        if (sl?.shipmentLineId) existingLineIds.add(sl.shipmentLineId);
      }
    }

    const addedLines: Array<Record<string, unknown>> = [];

    await prisma.$transaction(async (tx) => {
      for (const t of loaded.computed.targets) {
        const newLines = t.sourceLines.filter((sl) => !existingLineIds.has(sl.shipmentLineId));
        if (newLines.length === 0) continue;

        for (const nl of newLines) {
          addedLines.push({
            ...nl,
            customerCode: t.customerCode,
            customerName: t.customerName,
          });
        }

        const existingTarget = t.customerCode
          ? await tx.actualRecallCustomer.findFirst({
              where: {
                recallCaseId,
                customerCode: t.customerCode,
                unit: t.unit,
                active: true,
              },
            })
          : null;

        const deltaQty = newLines.reduce((s, nl) => s + nl.qty, 0);

        if (existingTarget) {
          const prevLines = Array.isArray(existingTarget.sourceLinesJson)
            ? (existingTarget.sourceLinesJson as unknown[])
            : [];
          await tx.actualRecallCustomer.update({
            where: { id: existingTarget.id },
            data: {
              shippedQty: String(Number(existingTarget.shippedQty) + deltaQty),
              sourceLinesJson: [...prevLines, ...newLines] as unknown as object,
            },
          });
        } else {
          await tx.actualRecallCustomer.create({
            data: {
              recallCaseId,
              customerCode: t.customerCode,
              customerName: t.customerName,
              unit: t.unit,
              shippedQty: String(deltaQty),
              sourceLinesJson: newLines as unknown as object,
              confirmedTargetQty: null,
              contactable: t.contactable,
              contactStatus: t.contactable ? "REGISTERED" : "UNREGISTERED",
              contactSummary: t.contactSummary,
              progressStatus: "WAITING_CONTACT",
              active: true,
            },
          });
        }
      }

      if (addedLines.length > 0) {
        await tx.actualRecallCase.update({
          where: { id: recallCaseId },
          data: { scopeAsOfDate: newAsOfDate },
        });
      }
    });

    if (addedLines.length === 0) {
      return NextResponse.json(
        { code: "NO_NEW_SHIPMENTS", message: `${newAsOfDate} 기준 추가된 신규 출하 행이 없습니다.` },
        { status: 400 }
      );
    }

    const afterCase = await loadSerializedActualRecallCase(recallCaseId);
    await prisma.actualRecallScopeChange.create({
      data: {
        recallCaseId,
        changeType: "ADD_SHIPMENT",
        reason,
        beforeSummaryJson: beforeCase.summary.unitSummaries as unknown as object,
        afterSummaryJson: (afterCase?.summary.unitSummaries ?? []) as unknown as object,
        addedSourceLinesJson: addedLines as unknown as object,
        changedBy: user,
      },
    });

    const finalCase = await loadSerializedActualRecallCase(recallCaseId);
    return NextResponse.json(
      { addedLineCount: addedLines.length, recallCase: finalCase },
      { status: 201 }
    );
  } catch (e) {
    return toM7Response(e);
  }
}
