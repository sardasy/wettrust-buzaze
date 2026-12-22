import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const M7_SESSION_COOKIE = "m7_session";
const SESSION_TTL_SECONDS = 8 * 60 * 60; // 8 hours

export interface M7SessionPayload {
  userId: string;
  role: string;
  exp: number;
}

const MASTER_ROLE = "MASTER";
export const M7_DEMO_ACCOUNT = { userId: "master-demo", role: MASTER_ROLE } as const;

// Ephemeral per-process fallback secret ONLY for non-production local development/test.
// In production, M7_SESSION_SECRET must be set explicitly (fail-closed if missing).
const globalForM7Secret = globalThis as unknown as { __m7DevSessionSecret?: string };

function getSessionSecret(): string | null {
  const configured = process.env.M7_SESSION_SECRET?.trim();
  if (configured && configured.length >= 16) return configured;
  if (process.env.NODE_ENV === "production") return null;
  if (!globalForM7Secret.__m7DevSessionSecret) {
    globalForM7Secret.__m7DevSessionSecret = randomBytes(32).toString("hex");
  }
  return globalForM7Secret.__m7DevSessionSecret;
}

function getConfiguredMaster(): { userId: string; password: string; role: typeof MASTER_ROLE } | null {
  const raw = process.env.M7_USERS?.trim();
  if (!raw || raw.includes(",")) return null;
  const parts = raw.split(":");
  const [id, password, role] = parts;
  const userId = id.trim();
  if (parts.length !== 3 || !userId || !password || role.trim() !== MASTER_ROLE) return null;
  return { userId, password, role: MASTER_ROLE };
}

export function isPasswordLoginEnabled(): boolean {
  return getConfiguredMaster() !== null;
}

export function verifyConfiguredUserPassword(
  userId: string,
  password: string
): { userId: string; role: string } | null {
  const account = getConfiguredMaster();
  if (!account || account.userId !== userId.trim() || !safeEqualStr(password, account.password)) return null;
  return { userId: account.userId, role: account.role };
}

export function isDemoLoginEnabled(): boolean {
  return !process.env.M7_USERS?.trim() &&
    process.env.NODE_ENV !== "production" &&
    process.env.M7_ENABLE_DEMO_LOGIN !== "false";
}

function signPayload(encodedPayload: string, secret: string): string {
  return createHmac("sha256", secret).update(encodedPayload).digest("base64url");
}

function safeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function createM7SessionToken(userId: string, role: string, nowSec = Math.floor(Date.now() / 1000)): string {
  const secret = getSessionSecret();
  if (!secret) {
    throw new Error("M7_SESSION_SECRET is required in production");
  }
  const payload: M7SessionPayload = {
    userId,
    role,
    exp: nowSec + SESSION_TTL_SECONDS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = signPayload(encoded, secret);
  return `${encoded}.${sig}`;
}

export function verifyM7SessionToken(token: string, nowSec = Math.floor(Date.now() / 1000)): M7SessionPayload | null {
  const secret = getSessionSecret();
  if (!secret) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) return null;

  const expectedSig = signPayload(encoded, secret);
  if (!safeEqualStr(providedSig, expectedSig)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as Partial<M7SessionPayload>;
    if (
      typeof parsed.userId !== "string" ||
      !parsed.userId.trim() ||
      typeof parsed.role !== "string" ||
      typeof parsed.exp !== "number" ||
      parsed.exp <= nowSec
    ) {
      return null;
    }
    return {
      userId: parsed.userId.trim(),
      role: parsed.role,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

export function readCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function verifyM7RequestSession(req: Request): M7SessionPayload | null {
  const master = getConfiguredMaster();
  const account = master ?? (isDemoLoginEnabled() ? M7_DEMO_ACCOUNT : null);
  if (!account) return null;

  // 1. Primary path: server-signed HttpOnly session cookie
  const cookieToken = readCookieValue(req.headers.get("cookie"), M7_SESSION_COOKIE);
  if (cookieToken) {
    const verified = verifyM7SessionToken(cookieToken);
    if (verified?.userId === account.userId && verified.role === account.role) return verified;
  }

  // 2. Optional enterprise SSO proxy path (ONLY when server has explicitly configured M7_SSO_SHARED_SECRET)
  const ssoSecret = process.env.M7_SSO_SHARED_SECRET?.trim();
  if (master && ssoSecret && ssoSecret.length >= 16) {
    const providedSecret = req.headers.get("x-m7-sso-secret")?.trim() ?? "";
    const ssoUser = req.headers.get("x-m7-sso-user")?.trim() ?? "";
    if (providedSecret && ssoUser === master.userId && safeEqualStr(providedSecret, ssoSecret)) {
      return {
        userId: ssoUser,
        role: master.role,
        exp: Math.floor(Date.now() / 1000) + 60,
      };
    }
  }

  // Client-supplied `x-m7-user-id` is NEVER trusted.
  return null;
}

export function buildM7SessionSetCookieHeader(token: string): string {
  const attrs = [
    `${M7_SESSION_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (process.env.NODE_ENV === "production" && process.env.M7_COOKIE_SECURE !== "false") {
    attrs.push("Secure");
  }
  return attrs.join("; ");
}

export function buildM7SessionClearCookieHeader(): string {
  return `${M7_SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}
