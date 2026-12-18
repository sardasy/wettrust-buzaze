import type { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { verifyM7RequestSession } from "@/lib/m7-session";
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

export function getM7(opts: { now?: () => Date; newId?: () => string; mrpReader?: Prisma.TransactionClient } = {}): M7Runtime {
  const now = opts.now ?? (() => new Date());
  const newId = opts.newId ?? (() => randomUUID());

  const { bom, approvals, bomQuery } = createPrismaBomRuntime({
    catalog: loadM7CatalogFromPrisma,
    now,
    newId,
  });
  const store = new PrismaPlanningStore(opts.mrpReader);
  const openPurchases = new PrismaOpenPurchasePort(opts.mrpReader);

  const planning = new PlanningApp({
    store,
    bom: bomQuery,
    ruleSets: () => loadM7RuleSetsFromPrisma(opts.mrpReader),
    manufacturers: () => loadM7ManufacturersFromPrisma(opts.mrpReader),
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
 * Resolves the acting user ID strictly from a server-verified HMAC-signed HttpOnly session cookie
 * (or server-configured SSO proxy secret). Client-supplied headers like `x-m7-user-id` are NEVER trusted.
 */
export async function currentUserId(req: Request): Promise<string | null> {
  const session = verifyM7RequestSession(req);
  return session ? session.userId : null;
}

export async function requireM7User(req: Request): Promise<string | Response> {
  const id = await currentUserId(req);
  return (
    id ??
    Response.json(
      { code: "UNAUTHENTICATED", message: "로그인이 필요합니다 (유효한 M7 서버 세션 없음)" },
      { status: 401 }
    )
  );
}

export function toM7Response(e: unknown): Response {
  if (e instanceof Error && "code" in e) {
    const err = e as Error & { code: string; details?: unknown };
    return Response.json(
      { code: err.code, message: err.message, details: err.details ?? null },
      { status: err.code === "NOT_FOUND" ? 404 : ["STALE_MRP", "ALREADY_ADOPTED", "EXPORT_PENDING"].includes(err.code) ? 409 : 400 }
    );
  }
  console.error("[m7-api-error]", e);
  const message = e instanceof Error ? e.message : "서버 오류";
  return Response.json({ code: "INTERNAL", message }, { status: 500 });
}
