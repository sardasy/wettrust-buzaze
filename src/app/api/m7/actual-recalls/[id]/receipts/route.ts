import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import { evaluateReceiptException } from "@/modules/m7/recall";
import { loadSerializedActualRecallCase, parseIsoDateStrict } from "@/app/api/m7/actual-recalls/_shared";

/**
 * POST /api/m7/actual-recalls/[id]/receipts
 * WP-09 2차: 분할 회수 입고 및 입고 정정 기록 (append-only + idempotencyKey 중복 방지)
 *
 * - AC-04: 동일 idempotencyKey 재전송 시 200 duplicate: true 반환, 누계 변화 0건.
 * - 회수 대상량 초과 또는 원출하 미확인 입고는 isException = true로 자동 표시.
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
      idempotencyKey?: string;
      customerTargetId?: string | null;
      receivedOn?: string;
      customerCode?: string | null;
      customerName?: string;
      qty?: number;
      unit?: string;
      warehouseName?: string;
      sourceShipmentLineId?: string | null;
      evidenceRef?: string | null;
      correctionOfId?: string | null;
      note?: string | null;
    };

    const idempotencyKey = (body.idempotencyKey ?? "").trim() || randomUUID();
    const receivedOn = (body.receivedOn ?? new Date().toISOString().slice(0, 10)).trim();
    const qty = Number(body.qty);
    const warehouseName = (body.warehouseName ?? "").trim();
    const correctionOfId = body.correctionOfId?.trim() || null;

    if (!parseIsoDateStrict(receivedOn)) {
      return NextResponse.json(
        { code: "INVALID_DATE", message: `입고일 형식이 올바르지 않습니다(${receivedOn}).` },
        { status: 400 }
      );
    }
    if (!Number.isFinite(qty) || qty === 0) {
      return NextResponse.json(
        { code: "INVALID_QTY", message: "입고 수량은 0이 아닌 숫자여야 합니다(정정 역분개는 음수 허용)." },
        { status: 400 }
      );
    }
    if (qty < 0 && !correctionOfId) {
      return NextResponse.json(
        { code: "CORRECTION_REF_REQUIRED", message: "음수 입고 정정은 원본 입고 ID(correctionOfId)와 정정 사유가 필수입니다." },
        { status: 400 }
      );
    }
    if (!warehouseName) {
      return NextResponse.json(
        { code: "WAREHOUSE_REQUIRED", message: "입고처를 입력하세요." },
        { status: 400 }
      );
    }

    // AC-04: idempotent retry protection
    const existing = await prisma.actualRecallReceipt.findUnique({
      where: { idempotencyKey },
    });
    if (existing) {
      const recallCase = await loadSerializedActualRecallCase(recallCaseId);
      return NextResponse.json(
        {
          duplicate: true,
          receipt: { ...existing, qty: Number(existing.qty), recordedAt: existing.recordedAt.toISOString() },
          recallCase,
        },
        { status: 200 }
      );
    }

    const result = await prisma.$transaction(async (tx) => {
      const recallCase = await tx.actualRecallCase.findUnique({
        where: { id: recallCaseId },
        include: {
          customers: true,
          receipts: true,
        },
      });
      if (!recallCase) {
        return {
          error: NextResponse.json(
            { code: "RECALL_CASE_NOT_FOUND", message: "실제 회수 건을 찾을 수 없습니다." },
            { status: 404 }
          ),
        };
      }

      const target = body.customerTargetId
        ? recallCase.customers.find((c) => c.id === body.customerTargetId) ?? null
        : null;

      const unit = (body.unit ?? target?.unit ?? "EA").trim().toUpperCase();
      const customerCode = body.customerCode?.trim() || target?.customerCode || null;
      const customerName = (body.customerName ?? target?.customerName ?? "").trim();
      if (!customerName) {
        return {
          error: NextResponse.json(
            { code: "CUSTOMER_REQUIRED", message: "입고 고객명을 입력하세요." },
            { status: 400 }
          ),
        };
      }

      // Check sourceShipmentLineId validity
      let sourceShipmentLineId = body.sourceShipmentLineId?.trim() || null;
      let hasSourceShipmentLine = false;
      if (sourceShipmentLineId) {
        const sl = await tx.shipmentLine.findUnique({ where: { id: sourceShipmentLineId } });
        hasSourceShipmentLine = Boolean(sl);
      } else if (target && Array.isArray(target.sourceLinesJson) && target.sourceLinesJson.length > 0) {
        const firstLine = target.sourceLinesJson[0] as { shipmentLineId?: string };
        if (firstLine?.shipmentLineId) {
          sourceShipmentLineId = firstLine.shipmentLineId;
          hasSourceShipmentLine = true;
        }
      }

      const priorRecoveredQty = target
        ? recallCase.receipts
            .filter(
              (r) =>
                r.customerTargetId === target.id &&
                r.unit.trim().toUpperCase() === unit
            )
            .reduce((s, r) => s + Number(r.qty), 0)
        : 0;

      const { isException, exceptionReason } = evaluateReceiptException({
        qty,
        priorRecoveredQty,
        confirmedTargetQty: target?.confirmedTargetQty !== null && target?.confirmedTargetQty !== undefined
          ? Number(target.confirmedTargetQty)
          : null,
        hasSourceShipmentLine,
        isCorrection: Boolean(correctionOfId),
      });

      const receipt = await tx.actualRecallReceipt.create({
        data: {
          recallCaseId,
          customerTargetId: target?.id ?? null,
          idempotencyKey,
          receivedOn,
          customerCode,
          customerName,
          itemCode: recallCase.itemCode,
          normalizedLotNo: recallCase.normalizedLotNo,
          qty: String(qty),
          unit,
          warehouseName,
          sourceShipmentLineId,
          evidenceRef: body.evidenceRef?.trim() || null,
          isException,
          exceptionReason,
          correctionOfId,
          note: body.note?.trim() || null,
          recordedBy: user,
        },
      });

      if (target && target.progressStatus !== "COMPLETED") {
        await tx.actualRecallCustomer.update({
          where: { id: target.id },
          data: { progressStatus: "RECOVERING" },
        });
      }
      if (recallCase.status === "OPEN") {
        await tx.actualRecallCase.update({
          where: { id: recallCaseId },
          data: { status: "IN_PROGRESS" },
        });
      }

      return { receipt };
    });

    if ("error" in result && result.error) return result.error;

    const recallCase = await loadSerializedActualRecallCase(recallCaseId);
    return NextResponse.json(
      {
        duplicate: false,
        receipt: {
          ...result.receipt,
          qty: Number(result.receipt.qty),
          recordedAt: result.receipt.recordedAt.toISOString(),
        },
        recallCase,
      },
      { status: 201 }
    );
  } catch (e) {
    return toM7Response(e);
  }
}
