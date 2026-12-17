import { randomUUID } from "node:crypto";
import { APPROVAL_SCOPE, type BomService } from "../../bom";
import { createPrismaBomRuntime } from "../../bom/infra/prisma";
import { PlanningApp } from "..";
import { PrismaOpenPurchasePort } from "./open-purchases-prisma";
import {
  loadM7CatalogFromPrisma,
  loadM7ManufacturersFromPrisma,
  loadM7RuleSetsFromPrisma,
  PrismaPlanningStore,
} from "./prisma";

export interface M7Runtime {
  bom: BomService;
  planning: PlanningApp;
}

export function getM7(opts: { now?: () => Date; newId?: () => string } = {}): M7Runtime {
  const now = opts.now ?? (() => new Date());
  const newId = opts.newId ?? (() => randomUUID());

  const { bom, approvals, bomQuery } = createPrismaBomRuntime({
    catalog: loadM7CatalogFromPrisma,
    now,
    newId,
  });
  const store = new PrismaPlanningStore();
  const openPurchases = new PrismaOpenPurchasePort();

  const planning = new PlanningApp({
    store,
    bom: bomQuery,
    ruleSets: loadM7RuleSetsFromPrisma,
    manufacturers: loadM7ManufacturersFromPrisma,
    catalog: loadM7CatalogFromPrisma,
    openPurchases,
    canConfirm: async (actorId, at) => {
      const a = await approvals.activeAssignment(APPROVAL_SCOPE, at);
      if (!a) return false;
      return actorId === a.approverId || (a.deputyId !== null && actorId === a.deputyId);
    },
    now,
    newId,
  });

  return { bom, planning };
}

/**
 * Resolves the acting user ID from `x-m7-user-id` header (for role-based approval separation FF-02).
 * Replace with SSO/session lookup when authentication is connected.
 */
export async function currentUserId(req: Request): Promise<string | null> {
  const fromHeader = req.headers.get("x-m7-user-id")?.trim();
  return fromHeader ? fromHeader : null;
}

export async function requireM7User(req: Request): Promise<string | Response> {
  const id = await currentUserId(req);
  return (
    id ??
    Response.json(
      { code: "UNAUTHENTICATED", message: "로그인이 필요합니다 (x-m7-user-id 헤더 누락)" },
      { status: 401 }
    )
  );
}

export function toM7Response(e: unknown): Response {
  if (e instanceof Error && "code" in e) {
    const err = e as Error & { code: string; details?: unknown };
    return Response.json(
      { code: err.code, message: err.message, details: err.details ?? null },
      { status: err.code === "NOT_FOUND" ? 404 : 400 }
    );
  }
  console.error("[m7-api-error]", e);
  const message = e instanceof Error ? e.message : "서버 오류";
  return Response.json({ code: "INTERNAL", message }, { status: 500 });
}
