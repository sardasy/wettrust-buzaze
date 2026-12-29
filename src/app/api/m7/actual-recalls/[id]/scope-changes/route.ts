import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import { computeActualRecallSummary } from "@/modules/m7/recall";
import {
  loadLotRecallTargetsAsOf,
  loadSerializedActualRecallCase,
  parseIsoDateStrict,
} from "@/app/api/m7/actual-recalls/_shared";
import { kstDate } from "@/modules/m7/shared/time";

/**
 * POST /api/m7/actual-recalls/[id]/scope-changes
 * WP-09 2차 (AC-06 · P1-5): 회수 개시 후 추가 출하 반영(ADD_SHIPMENT) 또는 대상 제외(EXCLUDE_TARGET)
 *
 * - P1-5: 대상 제외 시 해당 회수 건 소속 여부를 검증하여 타 회수 건 대상 수정을 원천 차단.
 * - P1-5: 범위 변경과 감사 이력(ActualRecallScopeChange)을 단일 트랜잭션(FOR UPDATE)으로 원자 저장.
 * - ActualRecallCase.initialScopeSnapshotJson은 절대 변경하지 않는다.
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

    if (changeType === "EXCLUDE_TARGET") {
      const targetId = (body.excludeCustomerTargetId ?? "").trim();
      if (!targetId) {
        return NextResponse.json(
          { code: "TARGET_REQUIRED", message: "제외할 고객 대상을 선택하세요." },
          { status: 400 }
        );
      }

      const exRes = await prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<{ id: string; status: string }[]>`
          SELECT id, status FROM "ActualRecallCase" WHERE id = ${recallCaseId} FOR UPDATE
        `;
        if (locked.length === 0) {
          return {
            error: NextResponse.json(
              { code: "RECALL_CASE_NOT_FOUND", message: "실제 회수 건을 찾을 수 없습니다." },
              { status: 404 }
            ),
          };
        }
        if (locked[0].status === "CLOSED") {
          return {
            error: NextResponse.json(
              {
                code: "RECALL_CASE_CLOSED",
                message: "이미 종결된 실제 회수 건입니다. 종결 후 범위 변경은 재개 절차를 거쳐 기록하세요.",
              },
              { status: 409 }
            ),
          };
        }

        // P1-5: 해당 회수 건 소속 활성 고객 대상인지 엄격 검증
        const target = await tx.actualRecallCustomer.findFirst({
          where: { id: targetId, recallCaseId, active: true },
        });
        if (!target) {
          return {
            error: NextResponse.json(
              {
                code: "TARGET_NOT_FOUND",
                message: "해당 회수 건에 속한 활성 고객 대상이 아닙니다.",
              },
              { status: 404 }
            ),
          };
        }

        const [beforeCustomers, receipts] = await Promise.all([
          tx.actualRecallCustomer.findMany({ where: { recallCaseId } }),
          tx.actualRecallReceipt.findMany({ where: { recallCaseId } }),
        ]);
        const mapReceipts = receipts.map((r) => ({
          id: r.id,
          customerTargetId: r.customerTargetId,
          qty: Number(r.qty),
          unit: r.unit,
          isException: r.isException,
          correctionOfId: r.correctionOfId,
        }));
        const beforeSummary = computeActualRecallSummary(
          beforeCustomers.map((cu) => ({
            id: cu.id,
            customerCode: cu.customerCode,
            customerName: cu.customerName,
            unit: cu.unit,
            shippedQty: Number(cu.shippedQty),
            confirmedTargetQty: cu.confirmedTargetQty !== null ? Number(cu.confirmedTargetQty) : null,
            manualReturnRef: cu.manualReturnRef,
            manualReturnQtyNote: cu.manualReturnQtyNote,
            contactable: cu.contactable,
            contactStatus: cu.contactStatus,
            progressStatus: cu.progressStatus,
            active: cu.active,
          })),
          mapReceipts
        );

        await tx.actualRecallCustomer.update({
          where: { id: target.id },
          data: { active: false },
        });

        const afterCustomers = await tx.actualRecallCustomer.findMany({ where: { recallCaseId } });
        const afterSummary = computeActualRecallSummary(
          afterCustomers.map((cu) => ({
            id: cu.id,
            customerCode: cu.customerCode,
            customerName: cu.customerName,
            unit: cu.unit,
            shippedQty: Number(cu.shippedQty),
            confirmedTargetQty: cu.confirmedTargetQty !== null ? Number(cu.confirmedTargetQty) : null,
            manualReturnRef: cu.manualReturnRef,
            manualReturnQtyNote: cu.manualReturnQtyNote,
            contactable: cu.contactable,
            contactStatus: cu.contactStatus,
            progressStatus: cu.progressStatus,
            active: cu.active,
          })),
          mapReceipts
        );

        await tx.actualRecallScopeChange.create({
          data: {
            recallCaseId,
            changeType,
            reason,
            beforeSummaryJson: beforeSummary.unitSummaries as unknown as object,
            afterSummaryJson: {
              unitSummaries: afterSummary.unitSummaries,
              activeCustomerCount: afterSummary.activeCustomerCount,
              excludedCustomerTargetId: target.id,
            } as unknown as object,
            addedSourceLinesJson: [],
            changedBy: user,
          },
        });
        return { ok: true };
      });

      if ("error" in exRes && exRes.error) return exRes.error;
      const updatedCase = await loadSerializedActualRecallCase(recallCaseId);
      return NextResponse.json({ recallCase: updatedCase }, { status: 201 });
    }

    // ADD_SHIPMENT: single atomic transaction with FOR UPDATE + scope change audit log
    const newAsOfDate = (body.newScopeAsOfDate ?? kstDate(new Date())).trim();
    if (!parseIsoDateStrict(newAsOfDate)) {
      return NextResponse.json(
        { code: "INVALID_DATE", message: `범위 기준일 형식이 올바르지 않습니다(${newAsOfDate}).` },
        { status: 400 }
      );
    }

    const baseCase = await prisma.actualRecallCase.findUnique({
      where: { id: recallCaseId },
      select: { id: true, lotId: true },
    });
    if (!baseCase) {
      return NextResponse.json(
        { code: "RECALL_CASE_NOT_FOUND", message: "실제 회수 건을 찾을 수 없습니다." },
        { status: 404 }
      );
    }

    const loaded = await loadLotRecallTargetsAsOf(baseCase.lotId, newAsOfDate);
    if (!loaded) {
      return NextResponse.json(
        { code: "LOT_NOT_FOUND", message: "LOT를 찾을 수 없습니다." },
        { status: 404 }
      );
    }

    const addRes = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string; status: string }[]>`
        SELECT id, status FROM "ActualRecallCase" WHERE id = ${recallCaseId} FOR UPDATE
      `;
      if (locked.length === 0) {
        return {
          error: NextResponse.json(
            { code: "RECALL_CASE_NOT_FOUND", message: "실제 회수 건을 찾을 수 없습니다." },
            { status: 404 }
          ),
        };
      }
      if (locked[0].status === "CLOSED") {
        return {
          error: NextResponse.json(
            {
              code: "RECALL_CASE_CLOSED",
              message: "이미 종결된 실제 회수 건입니다. 종결 후 범위 변경은 재개 절차를 거쳐 기록하세요.",
            },
            { status: 409 }
          ),
        };
      }

      const [beforeCustomers, receipts] = await Promise.all([
        tx.actualRecallCustomer.findMany({ where: { recallCaseId } }),
        tx.actualRecallReceipt.findMany({ where: { recallCaseId } }),
      ]);
      const mapReceipts = receipts.map((r) => ({
        id: r.id,
        customerTargetId: r.customerTargetId,
        qty: Number(r.qty),
        unit: r.unit,
        isException: r.isException,
      }));
      const beforeSummary = computeActualRecallSummary(
        beforeCustomers.map((cu) => ({
          id: cu.id,
          customerCode: cu.customerCode,
          customerName: cu.customerName,
          unit: cu.unit,
          shippedQty: Number(cu.shippedQty),
          confirmedTargetQty: cu.confirmedTargetQty !== null ? Number(cu.confirmedTargetQty) : null,
          manualReturnRef: cu.manualReturnRef,
          manualReturnQtyNote: cu.manualReturnQtyNote,
          contactable: cu.contactable,
          contactStatus: cu.contactStatus,
          progressStatus: cu.progressStatus,
          active: cu.active,
        })),
        mapReceipts
      );

      const existingLineIds = new Set<string>();
      for (const c of beforeCustomers) {
        const lines = Array.isArray(c.sourceLinesJson) ? c.sourceLinesJson : [];
        for (const sl of lines as Array<{ shipmentLineId?: string }>) {
          if (sl?.shipmentLineId) existingLineIds.add(sl.shipmentLineId);
        }
      }

      const addedLines: Array<Record<string, unknown>> = [];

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

      if (addedLines.length === 0) {
        return {
          error: NextResponse.json(
            { code: "NO_NEW_SHIPMENTS", message: `${newAsOfDate} 기준 추가된 신규 출하 행이 없습니다.` },
            { status: 400 }
          ),
        };
      }

      await tx.actualRecallCase.update({
        where: { id: recallCaseId },
        data: { scopeAsOfDate: newAsOfDate },
      });

      const afterCustomers = await tx.actualRecallCustomer.findMany({ where: { recallCaseId } });
      const afterSummary = computeActualRecallSummary(
        afterCustomers.map((cu) => ({
          id: cu.id,
          customerCode: cu.customerCode,
          customerName: cu.customerName,
          unit: cu.unit,
          shippedQty: Number(cu.shippedQty),
          confirmedTargetQty: cu.confirmedTargetQty !== null ? Number(cu.confirmedTargetQty) : null,
          manualReturnRef: cu.manualReturnRef,
          manualReturnQtyNote: cu.manualReturnQtyNote,
          contactable: cu.contactable,
          contactStatus: cu.contactStatus,
          progressStatus: cu.progressStatus,
          active: cu.active,
        })),
        mapReceipts
      );

      // P1-5: 범위 갱신과 감사 이력 저장을 같은 트랜잭션에서 원자 커밋
      await tx.actualRecallScopeChange.create({
        data: {
          recallCaseId,
          changeType: "ADD_SHIPMENT",
          reason,
          beforeSummaryJson: beforeSummary.unitSummaries as unknown as object,
          afterSummaryJson: afterSummary.unitSummaries as unknown as object,
          addedSourceLinesJson: addedLines as unknown as object,
          changedBy: user,
        },
      });

      return { addedLineCount: addedLines.length };
    });

    if ("error" in addRes && addRes.error) return addRes.error;

    const finalCase = await loadSerializedActualRecallCase(recallCaseId);
    return NextResponse.json(
      { addedLineCount: addRes.addedLineCount, recallCase: finalCase },
      { status: 201 }
    );
  } catch (e) {
    return toM7Response(e);
  }
}
