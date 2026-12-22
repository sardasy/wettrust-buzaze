import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import { computeCompletedQtyByLotIds } from "@/modules/m7/release/infra/service";

/**
 * M-6: 실제 누락된 기록(gaps)만 반환한다. 미구현 단계(implemented: false)는 여기에 섞지 않는다.
 */
export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const { id: lotId } = await context.params;
    const lot = await prisma.lot.findUnique({
      where: { id: lotId },
      include: {
        evidences: { select: { id: true } },
        decisions: { orderBy: [{ decidedAt: "desc" }, { id: "desc" }], take: 1 },
        shipmentLines: { select: { id: true, qty: true } },
        incidents: { where: { status: "OPEN" } },
      },
    });

    if (!lot) {
      return NextResponse.json(
        { code: "LOT_NOT_FOUND", message: "LOT를 찾을 수 없습니다." },
        { status: 404 }
      );
    }

    const gaps: Array<{ code: string; severity: "ERROR" | "WARNING"; message: string }> = [];

    if (lot.evidences.length === 0) {
      gaps.push({
        code: "MISSING_EVIDENCE",
        severity: "WARNING",
        message: "COA 등 증빙 자료가 1건도 등록되지 않았습니다.",
      });
    }

    const latest = lot.decisions[0];
    if (!latest) {
      gaps.push({
        code: "MISSING_RELEASE_DECISION",
        severity: "ERROR",
        message: "시장출하 판정이 등록되지 않았습니다.",
      });
    } else if (latest.decision !== "PASS") {
      gaps.push({
        code: `RELEASE_${latest.decision}`,
        severity: "ERROR",
        message: `현재 시장출하 판정이 ${latest.decision} 상태입니다 (${latest.reason}).`,
      });
    }

    if (lot.incidents.length > 0) {
      gaps.push({
        code: "OPEN_UNRELEASED_INCIDENT",
        severity: "ERROR",
        message: `미해소 무판정 출하 사건이 ${lot.incidents.length}건 있습니다 (${lot.incidents.map((i) => i.incidentCode).join(", ")}).`,
      });
    }

    const completedMap = await computeCompletedQtyByLotIds(prisma, [lot.id]);
    const totalShippedQty = lot.shipmentLines.reduce((s, l) => s + Number(l.qty), 0);
    const totalCompletedQty = completedMap.get(lot.id) ?? 0;
    if (totalCompletedQty > 0 && totalShippedQty > totalCompletedQty) {
      gaps.push({
        code: "SHIPPED_EXCEEDS_COMPLETED",
        severity: "WARNING",
        message: `누적 출하 수량(${totalShippedQty.toLocaleString()})이 생산완료 수량(${totalCompletedQty.toLocaleString()})을 초과했습니다.`,
      });
    }

    if (lot.leadingZeroWarning) {
      gaps.push({
        code: "LEADING_ZERO_CONFLICT",
        severity: "WARNING",
        message: "앞자리 0만 다른 유사 LOT가 존재합니다. LOT 표기를 확인하세요.",
      });
    }

    return NextResponse.json({
      lotId: lot.id,
      normalizedLotNo: lot.normalizedLotNo,
      gapCount: gaps.length,
      gaps,
    });
  } catch (e) {
    return toM7Response(e);
  }
}
