import { prisma } from "@/lib/prisma";
import {
  getM7,
  requireM7User,
  toM7Response,
  withM7Transaction,
} from "@/modules/m7/planning-app/infra/runtime";
import { computeCompletedQtyByLotIds } from "@/modules/m7/release/infra/service";
import { normalizeLotNo } from "@/modules/m7/release/rules";

// POST /api/m7/production-lines/[id]/completions -> 완료 기록·수량 정정 및 사급재고 차감 전기
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;
  const { id } = await ctx.params;
  const b = (await req.json()) as {
    qty?: number;
    replacementQty?: number;
    cartons?: number;
    completedOn: string;
    sourceKey: string;
    lotNo?: string;
    reversalOfId?: string;
  };
  try {
    // 항목 2 (T18): 수량 정정(전체 역분개 + 재입력)을 한 트랜잭션으로 처리.
    // 정정 후 누계가 출하량 이상이면 허용, 출하량 미만이면 409 차단.
    if (b.reversalOfId && typeof b.replacementQty === "number" && b.replacementQty > 0) {
      const replacementQty = b.replacementQty;
      const outcome = await withM7Transaction(async (tx) => {
        const orig = await tx.productionCompletion.findUnique({
          where: { id: b.reversalOfId! },
          select: { id: true, poLineId: true, lotId: true, lotNo: true, qty: true },
        });
        if (!orig || orig.poLineId !== id || orig.qty <= 0) {
          return {
            status: 400 as const,
            body: { code: "INVALID_REVERSAL", message: "정정할 원본 완료 기록을 찾을 수 없습니다." },
          };
        }

        // 항목 2: 수량 정정에서 원래와 다른 LOT 번호가 오면 400으로 거부
        if (b.lotNo !== undefined && b.lotNo !== null && b.lotNo.trim() !== "") {
          const origLotNorm = orig.lotNo?.trim() ? normalizeLotNo(orig.lotNo) : null;
          const reqLotNorm = normalizeLotNo(b.lotNo);
          if (!origLotNorm || origLotNorm !== reqLotNorm) {
            return {
              status: 400 as const,
              body: {
                code: "LOT_MISMATCH",
                message: `수량 정정 시 기존 LOT(${orig.lotNo ?? "없음"})와 다른 LOT(${b.lotNo.trim()})를 지정할 수 없습니다.`,
              },
            };
          }
        }

        if (orig.lotId) {
          const [completedMap, shipAgg] = await Promise.all([
            computeCompletedQtyByLotIds(tx, [orig.lotId]),
            tx.shipmentLine.aggregate({
              where: { lotId: orig.lotId },
              _sum: { qty: true },
            }),
          ]);
          const currentCompleted = completedMap.get(orig.lotId) ?? 0;
          const totalShipped = Number(shipAgg._sum.qty ?? 0);
          const projectedCompleted = currentCompleted - orig.qty + replacementQty;
          if (totalShipped > 0 && projectedCompleted < totalShipped) {
            return {
              status: 409 as const,
              body: {
                code: "SHIPPED_QTY_EXCEEDS_COMPLETED",
                message: `이미 출하 연결된 수량(${totalShipped.toLocaleString("ko-KR")} EA)보다 정정 후 확정 생산 누계(${projectedCompleted.toLocaleString("ko-KR")} EA)가 작아질 수 없습니다.`,
                currentCompleted,
                totalShipped,
                projectedCompleted,
              },
            };
          }
        }

        const m7 = getM7({ tx });
        const rev = await m7.planning.registerCompletion(id, {
          qty: -orig.qty,
          completedOn: b.completedOn,
          sourceKey: `${b.sourceKey}:rev`,
          lotNo: orig.lotNo,
          reversalOfId: orig.id,
          enteredBy: user,
        });
        const reentry = await m7.planning.registerCompletion(id, {
          qty: replacementQty,
          completedOn: b.completedOn,
          sourceKey: b.sourceKey,
          lotNo: b.lotNo ?? orig.lotNo,
          reversalOfId: null,
          enteredBy: user,
        });
        return {
          status: reentry.duplicate ? (200 as const) : (201 as const),
          body: { ...reentry, reversedCompletion: rev.completion },
        };
      });
      return Response.json(outcome.body, { status: outcome.status });
    }

    // 단독 역분개(재입력 없음) 시에도 출하량 하회 차단
    const isReversalOrNegative = Boolean(b.reversalOfId) || (typeof b.qty === "number" && b.qty < 0);
    if (isReversalOrNegative) {
      let targetLotId: string | null = null;
      let reductionAbs = typeof b.qty === "number" && b.qty < 0 ? Math.abs(b.qty) : 0;

      if (b.reversalOfId) {
        const orig = await prisma.productionCompletion.findUnique({
          where: { id: b.reversalOfId },
          select: { lotId: true, qty: true },
        });
        if (orig) {
          targetLotId = orig.lotId;
          if (reductionAbs === 0 && orig.qty > 0) {
            reductionAbs = orig.qty;
          }
        }
      } else if (b.lotNo?.trim()) {
        const poLine = await prisma.productionOrderLine.findUnique({
          where: { id },
          include: { order: { include: { manufacturer: { select: { code: true } } } } },
        });
        if (poLine) {
          const lot = await prisma.lot.findUnique({
            where: {
              manufacturerCode_itemCode_normalizedLotNo: {
                manufacturerCode: poLine.order.manufacturer.code,
                itemCode: poLine.finishedItemId,
                normalizedLotNo: normalizeLotNo(b.lotNo.trim()),
              },
            },
            select: { id: true },
          });
          targetLotId = lot?.id ?? null;
        }
      }

      if (targetLotId && reductionAbs > 0) {
        const [completedMap, shipAgg] = await Promise.all([
          computeCompletedQtyByLotIds(prisma, [targetLotId]),
          prisma.shipmentLine.aggregate({
            where: { lotId: targetLotId },
            _sum: { qty: true },
          }),
        ]);
        const currentCompleted = completedMap.get(targetLotId) ?? 0;
        const totalShipped = Number(shipAgg._sum.qty ?? 0);
        const projectedCompleted = currentCompleted - reductionAbs;
        if (totalShipped > 0 && projectedCompleted < totalShipped) {
          return Response.json(
            {
              code: "SHIPPED_QTY_EXCEEDS_COMPLETED",
              message: `이미 출하 연결된 수량(${totalShipped.toLocaleString("ko-KR")} EA)보다 확정 생산 누계(${projectedCompleted.toLocaleString("ko-KR")} EA)가 작아질 수 없습니다. 출하 연결을 먼저 보정한 뒤 역분개하세요.`,
              currentCompleted,
              totalShipped,
              projectedCompleted,
            },
            { status: 409 }
          );
        }
      }
    }

    const r = await getM7().planning.registerCompletion(
      id,
      {
        qty: b.qty ?? 0,
        completedOn: b.completedOn,
        sourceKey: b.sourceKey,
        lotNo: b.lotNo ?? null,
        reversalOfId: b.reversalOfId ?? null,
        enteredBy: user,
      },
      b.cartons !== undefined ? { cartons: b.cartons } : undefined
    );

    // P2-8: saveCompletion 트랜잭션에서 lotId가 이미 연결됨. 앞자리 0 경고만 조회 반환
    let lotWarning: string | null = null;
    if (!r.duplicate && b.lotNo?.trim()) {
      const poLine = await prisma.productionOrderLine.findUnique({
        where: { id },
        include: {
          order: { include: { manufacturer: { select: { code: true } } } },
        },
      });
      if (poLine) {
        const lot = await prisma.lot.findUnique({
          where: {
            manufacturerCode_itemCode_normalizedLotNo: {
              manufacturerCode: poLine.order.manufacturer.code,
              itemCode: poLine.finishedItemId,
              normalizedLotNo: normalizeLotNo(b.lotNo.trim()),
            },
          },
          select: { leadingZeroWarning: true },
        });
        if (lot?.leadingZeroWarning) {
          lotWarning = "앞자리 0만 다른 유사 LOT가 존재합니다. 별개 LOT로 유지됩니다.";
        }
      }
    }

    return Response.json(
      { ...r, ...(lotWarning ? { lotWarning } : {}) },
      { status: r.duplicate ? 200 : 201 }
    );
  } catch (e) {
    return toM7Response(e);
  }
}
