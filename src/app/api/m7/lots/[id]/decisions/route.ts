import { NextResponse } from "next/server";
import {
  isPasswordLoginEnabled,
  verifyConfiguredUserPassword,
} from "@/lib/m7-session";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import { findAffectedExportsForLot } from "@/modules/m7/release/infra/service";
import {
  ReleaseRuleError,
  validateReleaseDecisionInput,
} from "@/modules/m7/release/rules";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const { id: lotId } = await context.params;
    const body = (await req.json()) as {
      decision?: string;
      reason?: string;
      decidedByName?: string;
      password?: string;
      demoConfirmed?: boolean;
    };

    const passwordRequired = isPasswordLoginEnabled();
    const reauthenticated = passwordRequired
      ? Boolean(verifyConfiguredUserPassword(user, body.password ?? ""))
      : Boolean(body.demoConfirmed ?? true);

    const result = await prisma.$transaction(async (tx) => {
      // Serialize with concurrent shipment export using row-level lock on Lot (AC-05)
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "Lot" WHERE id = ${lotId} FOR UPDATE
      `;
      if (locked.length === 0) {
        throw new ReleaseRuleError("LOT_NOT_FOUND", "LOT를 찾을 수 없습니다.", 404);
      }

      const evidenceCount = await tx.lotEvidence.count({ where: { lotId } });
      const decision = validateReleaseDecisionInput({
        decision: (body.decision ?? "").trim().toUpperCase(),
        reason: body.reason ?? "",
        decidedByName: body.decidedByName ?? "",
        evidenceCount,
        passwordRequired,
        reauthenticated,
      });

      const created = await tx.releaseDecision.create({
        data: {
          lotId,
          decision,
          reason: body.reason!.trim(),
          decidedBy: user,
          decidedByName: body.decidedByName!.trim(),
          reauthenticated,
          evidenceCount,
        },
      });

      // If HOLD or FAIL after earlier PASS exports, return all affected export batches
      const affectedExports =
        decision === "HOLD" || decision === "FAIL"
          ? await findAffectedExportsForLot(tx, lotId)
          : [];

      return { created, affectedExports };
    });

    return NextResponse.json(
      {
        decision: {
          ...result.created,
          decidedAt: result.created.decidedAt.toISOString(),
        },
        affectedExports: result.affectedExports,
      },
      { status: 201 }
    );
  } catch (e) {
    if (e instanceof ReleaseRuleError) {
      return NextResponse.json(
        { code: e.code, message: e.message },
        { status: e.status }
      );
    }
    return toM7Response(e);
  }
}
