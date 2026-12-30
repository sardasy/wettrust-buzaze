import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { randomUUID } from "node:crypto";
import { verifyM7RequestSession } from "@/lib/m7-session";
import { type BomService } from "../../bom";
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

export function getM7(opts: { now?: () => Date; newId?: () => string; tx?: Prisma.TransactionClient } = {}): M7Runtime {
  const now = opts.now ?? (() => new Date());
  const newId = opts.newId ?? (() => randomUUID());

  const { bom, bomQuery } = createPrismaBomRuntime({
    catalog: () => loadM7CatalogFromPrisma(opts.tx),
    now,
    newId,
    tx: opts.tx,
  });
  const store = new PrismaPlanningStore(opts.tx);
  const openPurchases = new PrismaOpenPurchasePort(opts.tx);

  const planning = new PlanningApp({
    store,
    bom: bomQuery,
    ruleSets: () => loadM7RuleSetsFromPrisma(opts.tx),
    manufacturers: () => loadM7ManufacturersFromPrisma(opts.tx),
    catalog: () => loadM7CatalogFromPrisma(opts.tx),
    openPurchases,
    // The route supplies the current verified session identity.
    canConfirm: async (userId) => Boolean(userId),
    now,
    newId,
  });

  return { bom, planning };
}

/** Share the same transaction across workflow writes and their reads. */
export function withM7Transaction<T>(run: (tx: Prisma.TransactionClient) => Promise<T>) {
  return prisma.$transaction(run, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });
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
  // 40001: 직렬화 트랜잭션이 행 잠금을 기다리는 동안 다른 작업이 먼저 끝난 경우
  const isConflict = e instanceof Prisma.PrismaClientKnownRequestError &&
    (["P2002", "P2025", "P2034"].includes(e.code) || (e.code === "P2010" && e.message.includes("40001")));
  if (isConflict) {
    return Response.json({
      code: "M7_CONFLICT", message: "다른 작업에서 데이터가 변경되었습니다. 새로고침 후 다시 시도하세요.",
    }, { status: 409 });
  }
  if (e instanceof Error && "code" in e) {
    const err = e as Error & { code: string; details?: unknown };
    return Response.json(
      { code: err.code, message: err.message, details: err.details ?? null },
      { status: err.code === "NOT_FOUND" ? 404 : ["STALE_MRP", "ALREADY_ADOPTED", "EXPORT_PENDING", "STALE_BOM_PREVIEW", "ATTRIBUTION_REQUIRED"].includes(err.code) ? 409 : 400 }
    );
  }
  console.error("[m7-api-error]", e);
  const message = e instanceof Error ? e.message : "서버 오류";
  return Response.json({ code: "INTERNAL", message }, { status: 500 });
}
