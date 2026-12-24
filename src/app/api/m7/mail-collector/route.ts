import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { parseIsoDateStrict } from "@/modules/m7/order-intake/infra/service";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

function serializeMailbox(mb: {
  id: string;
  name: string;
  connectionMode: string;
  host: string;
  port: number;
  secure: boolean;
  username: string;
  passwordSecret: string | null;
  passwordEnvKey: string | null;
  folder: string;
  enabled: boolean;
  pollIntervalMinutes: number;
  startFromDate: Date | null;
  uidValidity: bigint | null;
  lastUid: bigint | null;
  rescanRequiredFrom: Date | null;
  isRunning: boolean;
  lockedAt: Date | null;
  lastPollAt: Date | null;
  lastSuccessAt: Date | null;
  lastFetchedCount: number;
  lastFailureCount: number;
  consecutiveFailures: number;
  backoffUntil: Date | null;
  lastErrorStage: string | null;
  lastErrorMessage: string | null;
  updatedBy: string;
  updatedAt: Date;
}) {
  return {
    id: mb.id,
    name: mb.name,
    connectionMode: mb.connectionMode,
    host: mb.host,
    port: mb.port,
    secure: mb.secure,
    username: mb.username,
    hasPassword: Boolean(mb.passwordSecret || (mb.passwordEnvKey && process.env[mb.passwordEnvKey])),
    passwordEnvKey: mb.passwordEnvKey,
    folder: mb.folder,
    enabled: mb.enabled,
    pollIntervalMinutes: mb.pollIntervalMinutes,
    startFromDate: mb.startFromDate ? mb.startFromDate.toISOString().slice(0, 10) : null,
    uidValidity: mb.uidValidity !== null ? mb.uidValidity.toString() : null,
    lastUid: mb.lastUid !== null ? mb.lastUid.toString() : null,
    rescanRequiredFrom: mb.rescanRequiredFrom ? mb.rescanRequiredFrom.toISOString() : null,
    isRunning: mb.isRunning,
    lockedAt: mb.lockedAt ? mb.lockedAt.toISOString() : null,
    lastPollAt: mb.lastPollAt ? mb.lastPollAt.toISOString() : null,
    lastSuccessAt: mb.lastSuccessAt ? mb.lastSuccessAt.toISOString() : null,
    lastFetchedCount: mb.lastFetchedCount,
    lastFailureCount: mb.lastFailureCount,
    consecutiveFailures: mb.consecutiveFailures,
    backoffUntil: mb.backoffUntil ? mb.backoffUntil.toISOString() : null,
    lastErrorStage: mb.lastErrorStage,
    lastErrorMessage: mb.lastErrorMessage,
    updatedBy: mb.updatedBy,
    updatedAt: mb.updatedAt.toISOString(),
  };
}

export async function GET(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const mailboxes = await prisma.mailCollectorMailbox.findMany({
      orderBy: { createdAt: "asc" },
    });
    const activeMb = mailboxes[0] ?? null;

    const [recentRuns, failedMessages] = activeMb
      ? await Promise.all([
          prisma.mailCollectorRun.findMany({
            where: { mailboxId: activeMb.id },
            orderBy: { startedAt: "desc" },
            take: 15,
          }),
          prisma.mailCollectorMessage.findMany({
            where: { mailboxId: activeMb.id, status: { in: ["PARTIAL_FAILED", "FAILED"] } },
            orderBy: { createdAt: "desc" },
            take: 20,
            select: {
              id: true,
              mailboxId: true,
              uid: true,
              fromAddress: true,
              subject: true,
              receivedAt: true,
              status: true,
              attachmentResults: true,
              errorStage: true,
              errorMessage: true,
              retryCount: true,
              lastProcessedAt: true,
            },
          }),
        ])
      : [[], []];

    return NextResponse.json({
      mailbox: activeMb ? serializeMailbox(activeMb) : null,
      mailboxes: mailboxes.map(serializeMailbox),
      recentRuns: recentRuns.map((r) => ({
        id: r.id,
        trigger: r.trigger,
        actor: r.actor,
        status: r.status,
        fetchedCount: r.fetchedCount,
        queuedCount: r.queuedCount,
        duplicateCount: r.duplicateCount,
        failedCount: r.failedCount,
        errorStage: r.errorStage,
        errorMessage: r.errorMessage,
        startedAt: r.startedAt.toISOString(),
        finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
      })),
      failedMessages: failedMessages.map((m) => ({
        id: m.id,
        uid: m.uid !== null ? m.uid.toString() : null,
        fromAddress: m.fromAddress,
        subject: m.subject,
        receivedAt: m.receivedAt ? m.receivedAt.toISOString() : null,
        status: m.status,
        attachmentResults: m.attachmentResults ?? [],
        errorStage: m.errorStage,
        errorMessage: m.errorMessage,
        retryCount: m.retryCount,
        lastProcessedAt: m.lastProcessedAt ? m.lastProcessedAt.toISOString() : null,
      })),
    });
  } catch (e) {
    return toM7Response(e);
  }
}

export async function PUT(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const body = (await req.json()) as {
      name?: string;
      connectionMode?: "ECOUNT_IMAP" | "FORWARDED_IMAP";
      host?: string;
      port?: number;
      secure?: boolean;
      username?: string;
      password?: string;
      passwordEnvKey?: string | null;
      folder?: string;
      enabled?: boolean;
      pollIntervalMinutes?: number;
      startFromDate?: string | null;
      clearRescanNotice?: boolean;
    };

    const name = (body.name ?? "default").trim() || "default";
    const host = (body.host ?? "").trim();
    const username = (body.username ?? "").trim();
    const port = Number(body.port ?? 993);
    const pollIntervalMinutes = Math.max(1, Math.min(60, Math.floor(Number(body.pollIntervalMinutes ?? 5))));
    const connectionMode = body.connectionMode === "FORWARDED_IMAP" ? "FORWARDED_IMAP" : "ECOUNT_IMAP";

    if (!host || !username) {
      return NextResponse.json(
        { code: "INVALID_INPUT", message: "IMAP 서버 주소(host)와 계정(username)은 필수입니다." },
        { status: 400 }
      );
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return NextResponse.json({ code: "INVALID_PORT", message: "유효한 포트 번호(1~65535)를 입력하세요." }, { status: 400 });
    }

    let startFromDate: Date | null | undefined = undefined;
    if (body.startFromDate !== undefined) {
      if (!body.startFromDate) {
        startFromDate = null;
      } else {
        const parsed = parseIsoDateStrict(body.startFromDate);
        if (!parsed) {
          return NextResponse.json(
            { code: "INVALID_DATE", message: "수집 시작일 형식이 올바르지 않습니다(YYYY-MM-DD)." },
            { status: 400 }
          );
        }
        startFromDate = parsed;
      }
    }

    const existing = await prisma.mailCollectorMailbox.findUnique({ where: { name } });

    // If connection target (host/username/folder/connectionMode) changes, reset UID checkpoint so overlap rescan triggers safely
    const targetChanged =
      existing !== null &&
      (existing.host !== host ||
        existing.username !== username ||
        existing.folder !== (body.folder?.trim() || "INBOX") ||
        existing.connectionMode !== connectionMode);

    const saved = existing
      ? await prisma.mailCollectorMailbox.update({
          where: { id: existing.id },
          data: {
            connectionMode,
            host,
            port,
            secure: body.secure !== false,
            username,
            ...(body.password ? { passwordSecret: body.password } : {}),
            ...(body.passwordEnvKey !== undefined ? { passwordEnvKey: body.passwordEnvKey?.trim() || null } : {}),
            folder: body.folder?.trim() || "INBOX",
            enabled: Boolean(body.enabled),
            pollIntervalMinutes,
            ...(startFromDate !== undefined ? { startFromDate } : {}),
            ...(targetChanged
              ? {
                  uidValidity: null,
                  lastUid: null,
                  rescanRequiredFrom: existing.lastSuccessAt
                    ? new Date(existing.lastSuccessAt.getTime() - 24 * 60 * 60 * 1000)
                    : new Date(),
                }
              : {}),
            ...(body.clearRescanNotice ? { rescanRequiredFrom: null } : {}),
            updatedBy: user,
          },
        })
      : await prisma.mailCollectorMailbox.create({
          data: {
            name,
            connectionMode,
            host,
            port,
            secure: body.secure !== false,
            username,
            passwordSecret: body.password || null,
            passwordEnvKey: body.passwordEnvKey?.trim() || null,
            folder: body.folder?.trim() || "INBOX",
            enabled: Boolean(body.enabled),
            pollIntervalMinutes,
            startFromDate: startFromDate ?? new Date(),
            updatedBy: user,
          },
        });

    return NextResponse.json({ mailbox: serializeMailbox(saved) });
  } catch (e) {
    return toM7Response(e);
  }
}
