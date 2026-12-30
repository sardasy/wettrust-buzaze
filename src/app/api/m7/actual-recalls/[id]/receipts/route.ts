import { createHash, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import { evaluateReceiptException } from "@/modules/m7/recall";
import { loadSerializedActualRecallCase, parseIsoDateStrict } from "@/app/api/m7/actual-recalls/_shared";
import { kstDate } from "@/modules/m7/shared/time";

function computeReceiptPayloadHash(params: {
  recallCaseId: string;
  customerTargetId: string | null;
  receivedOn: string;
  qty: number;
  unit: string;
  warehouseName: string;
  sourceShipmentLineId: string | null;
  correctionOfId: string | null;
}): string {
  return createHash("sha256").update(JSON.stringify(params)).digest("hex");
}

/**
 * POST /api/m7/actual-recalls/[id]/receipts
 * WP-09 2차: 분할 회수 입고 및 입고 정정 기록 (append-only + idempotencyKey 중복 방지 + 행 잠금 직렬화)
 *
 * - P1-1: sourceShipmentLineId는 존재 여부뿐 아니라 LOT·고객·단위·회수 대상 소속까지 검증.
 *         예외 입고(isException=true)는 유효 회수에서 제외되고 exceptionReceiptQty로 분리.
 * - P1-2: ActualRecallCase 행 잠금(FOR UPDATE)으로 입고·정정·종결 직렬화.
 *         종결된 회수 건에는 추가 입고/정정 차단(409 RECALL_CASE_CLOSED).
 *         정정(correctionOfId)은 원본 존재·소속·단위·잔여 정정 가능량 검증 필수.
 * - P1-3: 동일 idempotencyKey 동시 요청(P2002)도 재조회해 동일 페이로드면 200 duplicate 반환,
 *         다른 페이로드면 409 IDEMPOTENCY_PAYLOAD_MISMATCH 반환.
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
      overReceiptReason?: string | null;
      note?: string | null;
    };

    const idempotencyKey = (body.idempotencyKey ?? "").trim() || randomUUID();
    const receivedOn = (body.receivedOn ?? kstDate(new Date())).trim();
    const qty = Number(body.qty);
    const warehouseName = (body.warehouseName ?? "").trim();
    const correctionOfId = body.correctionOfId?.trim() || null;
    const rawCustomerTargetId = body.customerTargetId?.trim() || null;
    const rawSourceShipmentLineId = body.sourceShipmentLineId?.trim() || null;
    const rawUnit = (body.unit ?? "").trim().toUpperCase();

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

    const requestPayloadHash = computeReceiptPayloadHash({
      recallCaseId,
      customerTargetId: rawCustomerTargetId,
      receivedOn,
      qty,
      unit: rawUnit || "EA",
      warehouseName,
      sourceShipmentLineId: rawSourceShipmentLineId,
      correctionOfId,
    });

    const handleExistingIdempotency = async (existing: {
      id: string;
      recallCaseId: string;
      requestPayloadHash: string | null;
      qty: unknown;
      recordedAt: Date;
    }) => {
      if (
        existing.recallCaseId !== recallCaseId ||
        (existing.requestPayloadHash && existing.requestPayloadHash !== requestPayloadHash)
      ) {
        return NextResponse.json(
          {
            code: "IDEMPOTENCY_PAYLOAD_MISMATCH",
            message: "동일한 idempotencyKey로 서로 다른 입고 내용이 전송되었습니다.",
          },
          { status: 409 }
        );
      }
      const recallCase = await loadSerializedActualRecallCase(recallCaseId);
      return NextResponse.json(
        {
          duplicate: true,
          receipt: {
            ...existing,
            qty: Number(existing.qty),
            recordedAt: existing.recordedAt.toISOString(),
          },
          recallCase,
        },
        { status: 200 }
      );
    };

    // Fast-path idempotency check
    const existingFast = await prisma.actualRecallReceipt.findUnique({
      where: { idempotencyKey },
    });
    if (existingFast) {
      return handleExistingIdempotency(existingFast);
    }

    let txResult:
      | { error: NextResponse }
      | { receipt: Awaited<ReturnType<typeof prisma.actualRecallReceipt.create>> };

    try {
      txResult = await prisma.$transaction(async (tx) => {
        // P1-2: 회수 건 기준 FOR UPDATE 행 잠금 (입고·정정·종결 직렬화)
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
                message: "이미 종결된 실제 회수 건입니다. 추가 입고나 정정은 별도 재개 절차를 거쳐 기록하세요.",
              },
              { status: 409 }
            ),
          };
        }

        const recallCase = await tx.actualRecallCase.findUniqueOrThrow({
          where: { id: recallCaseId },
          include: {
            customers: true,
            receipts: true,
          },
        });

        const target = rawCustomerTargetId
          ? recallCase.customers.find((c) => c.id === rawCustomerTargetId && c.active) ?? null
          : null;
        if (rawCustomerTargetId && !target) {
          return {
            error: NextResponse.json(
              { code: "TARGET_NOT_FOUND", message: "해당 회수 건에 속한 활성 고객 대상을 찾을 수 없습니다." },
              { status: 404 }
            ),
          };
        }

        const unit = rawUnit || target?.unit.trim().toUpperCase() || "EA";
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

        // P1-2: 정정(correctionOfId) 원본 소속·단위·고객·잔여 정정 가능량 엄격 검증
        let originalIsException = false;
        if (correctionOfId) {
          const orig = recallCase.receipts.find((r) => r.id === correctionOfId);
          if (!orig) {
            return {
              error: NextResponse.json(
                { code: "ORIGINAL_RECEIPT_NOT_FOUND", message: "정정 대상 원본 입고 기록을 해당 회수 건에서 찾을 수 없습니다." },
                { status: 404 }
              ),
            };
          }
          originalIsException = orig.isException;
          if (Number(orig.qty) <= 0) {
            return {
              error: NextResponse.json(
                { code: "INVALID_CORRECTION_TARGET", message: "음수 정정 기록을 다시 정정할 수 없습니다." },
                { status: 400 }
              ),
            };
          }
          if (orig.unit.trim().toUpperCase() !== unit) {
            return {
              error: NextResponse.json(
                { code: "CORRECTION_UNIT_MISMATCH", message: `원본 입고 단위(${orig.unit})와 정정 단위(${unit})가 일치하지 않습니다.` },
                { status: 400 }
              ),
            };
          }
          if (target && orig.customerTargetId && orig.customerTargetId !== target.id) {
            return {
              error: NextResponse.json(
                { code: "CORRECTION_CUSTOMER_MISMATCH", message: "원본 입고 고객과 정정 대상 고객이 일치하지 않습니다." },
                { status: 400 }
              ),
            };
          }
          const alreadyCorrected = recallCase.receipts
            .filter((r) => r.correctionOfId === orig.id)
            .reduce((s, r) => s + Number(r.qty), 0);
          const remainingReversible = Math.round((Number(orig.qty) + alreadyCorrected) * 1000) / 1000;
          if (qty < 0 && remainingReversible + qty < 0) {
            return {
              error: NextResponse.json(
                {
                  code: "CORRECTION_EXCEEDS_ORIGINAL",
                  message: `정정 수량(${qty})이 원본 잔여 정정 가능 수량(${remainingReversible} ${unit})을 초과합니다.`,
                },
                { status: 400 }
              ),
            };
          }
        }

        // P1-1: sourceShipmentLineId 엄격 검증 (존재 여부 + LOT + 단위 + 고객 소속)
        let sourceShipmentLineId = rawSourceShipmentLineId;
        let hasSourceShipmentLine = false;
        let sourceShipmentMismatchReason: string | null = null;

        if (sourceShipmentLineId) {
          const sl = await tx.shipmentLine.findUnique({ where: { id: sourceShipmentLineId } });
          if (!sl) {
            sourceShipmentMismatchReason = "지정한 원출하 행을 찾을 수 없음";
          } else {
            const targetLineIds = new Set(
              (Array.isArray(target?.sourceLinesJson) ? target.sourceLinesJson : [])
                .map((x) => (x as { shipmentLineId?: string }).shipmentLineId)
                .filter(Boolean)
            );
            const lotOk = sl.lotId === recallCase.lotId;
            const unitOk = sl.unit.trim().toUpperCase() === unit;
            const customerOk = !target
              ? true
              : targetLineIds.has(sl.id) ||
                (Boolean(target.customerCode) && sl.customerCode === target.customerCode);

            if (lotOk && unitOk && customerOk) {
              hasSourceShipmentLine = true;
            } else {
              const mismatches: string[] = [];
              if (!lotOk) mismatches.push("LOT 불일치");
              if (!unitOk) mismatches.push("단위 불일치");
              if (!customerOk) mismatches.push("고객 불일치");
              sourceShipmentMismatchReason = `원출하 행 검증 실패(${mismatches.join(", ")})`;
            }
          }
        } else if (
          target &&
          Array.isArray(target.sourceLinesJson) &&
          target.sourceLinesJson.length > 0
        ) {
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
                  !r.isException &&
                  r.customerTargetId === target.id &&
                  r.unit.trim().toUpperCase() === unit
              )
              .reduce((s, r) => s + Number(r.qty), 0)
          : 0;

        const overReceiptReason = (body.overReceiptReason ?? "").trim();
        const basisQty =
          target?.confirmedTargetQty !== null && target?.confirmedTargetQty !== undefined
            ? Number(target.confirmedTargetQty)
            : target
              ? Number(target.shippedQty)
              : null;
        const exceedsBasis =
          !correctionOfId &&
          qty > 0 &&
          basisQty !== null &&
          basisQty > 0 &&
          priorRecoveredQty + qty > basisQty + 0.0005;

        if (exceedsBasis && !overReceiptReason) {
          return {
            error: NextResponse.json(
              {
                code: "OVER_RECEIPT_QTY",
                message: `누적 회수 입고량(${priorRecoveredQty + qty} ${unit})이 회수 기준 수량(${basisQty} ${unit})을 초과합니다. 초과 사유(overReceiptReason)를 입력하면 예외 입고로 기록할 수 있습니다.`,
                basisQty,
                priorRecoveredQty,
                requestedQty: qty,
              },
              { status: 409 }
            ),
          };
        }

        const evaluatedException = evaluateReceiptException({
          qty,
          priorRecoveredQty,
          confirmedTargetQty:
            target?.confirmedTargetQty !== null && target?.confirmedTargetQty !== undefined
              ? Number(target.confirmedTargetQty)
              : null,
          hasSourceShipmentLine,
          sourceShipmentMismatchReason,
          isCorrection: Boolean(correctionOfId),
          originalIsException,
        });
        const isException = evaluatedException.isException || (exceedsBasis && Boolean(overReceiptReason));
        const exceptionReason =
          exceedsBasis && overReceiptReason
            ? [
                evaluatedException.exceptionReason,
                `기준 수량 초과 입고(${priorRecoveredQty + qty}/${basisQty} ${unit}): ${overReceiptReason}`,
              ]
                .filter(Boolean)
                .join(" / ")
            : evaluatedException.exceptionReason;

        const receipt = await tx.actualRecallReceipt.create({
          data: {
            recallCaseId,
            customerTargetId: target?.id ?? null,
            idempotencyKey,
            requestPayloadHash,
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
    } catch (err) {
      // P1-3: 동시 요청 P2002 충돌 시 기존 레코드 재조회 후 동일 페이로드면 200 duplicate 반환
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        const existingConcurrent = await prisma.actualRecallReceipt.findUnique({
          where: { idempotencyKey },
        });
        if (existingConcurrent) {
          return handleExistingIdempotency(existingConcurrent);
        }
      }
      throw err;
    }

    if ("error" in txResult) return txResult.error;

    const recallCase = await loadSerializedActualRecallCase(recallCaseId);
    return NextResponse.json(
      {
        duplicate: false,
        receipt: {
          ...txResult.receipt,
          qty: Number(txResult.receipt.qty),
          recordedAt: txResult.receipt.recordedAt.toISOString(),
        },
        recallCase,
      },
      { status: 201 }
    );
  } catch (e) {
    return toM7Response(e);
  }
}
