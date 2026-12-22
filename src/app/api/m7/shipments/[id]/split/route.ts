import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import { evaluateShipmentBatchReleaseGate } from "@/modules/m7/release/infra/service";

/**
 * 결정 2 (차단 단위): 배치 전체 차단 기본 + "차단 행을 보류 배치로 분리하고 PASS 행만 남기기"
 */
export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const { id: batchId } = await context.params;
    const body = (await req.json().catch(() => ({}))) as { reason?: string };
    const reason = (body.reason ?? "").trim() || "차단 행 보류 배치 분리 후 PASS 행 출고 진행";

    const result = await prisma.$transaction(async (tx) => {
      const gate = await evaluateShipmentBatchReleaseGate(tx, batchId);
      if (!gate) {
        return { kind: "NOT_FOUND" as const };
      }
      if (gate.blockedLines.length === 0) {
        return { kind: "NO_BLOCKED" as const };
      }
      if (gate.passedLines.length === 0) {
        return { kind: "NO_PASS" as const, blockedCount: gate.blockedLines.length };
      }

      const blockedIds = gate.blockedLines.map((b) => b.shipmentLineId);
      const splitHash = createHash("sha256")
        .update(`HOLD_SPLIT:${batchId}:${Date.now()}:${blockedIds.join(",")}`)
        .digest("hex");

      const holdBatch = await tx.shipmentReportBatch.create({
        data: {
          fileName: `[보류분리] ${gate.batch.fileName}`,
          fileSha256: splitHash,
          manufacturerCode: gate.batch.manufacturerCode,
          batchKind: "HOLD_SPLIT",
          parentBatchId: gate.batch.id,
          uploadedBy: user,
        },
      });

      await tx.shipmentLine.updateMany({
        where: { id: { in: blockedIds } },
        data: { batchId: holdBatch.id },
      });

      const splitLog = await tx.shipmentBatchSplitLog.create({
        data: {
          sourceBatchId: gate.batch.id,
          holdBatchId: holdBatch.id,
          movedLineCount: blockedIds.length,
          remainingPassCount: gate.passedLines.length,
          reason,
          splitBy: user,
        },
      });

      return {
        kind: "OK" as const,
        sourceBatchId: gate.batch.id,
        holdBatchId: holdBatch.id,
        movedLineCount: blockedIds.length,
        remainingPassCount: gate.passedLines.length,
        splitLogId: splitLog.id,
      };
    });

    if (result.kind === "NOT_FOUND") {
      return NextResponse.json(
        { code: "NOT_FOUND", message: "출하보고 배치를 찾을 수 없습니다." },
        { status: 404 }
      );
    }
    if (result.kind === "NO_BLOCKED") {
      return NextResponse.json(
        { code: "NO_BLOCKED_LINES", message: "분리할 차단 행이 없습니다." },
        { status: 400 }
      );
    }
    if (result.kind === "NO_PASS") {
      return NextResponse.json(
        {
          code: "NO_PASS_LINES",
          message: `PASS 상태인 행이 0건이어서 분리할 수 없습니다 (전체 차단 ${result.blockedCount}건).`,
        },
        { status: 400 }
      );
    }

    return NextResponse.json(result, { status: 201 });
  } catch (e) {
    return toM7Response(e);
  }
}
