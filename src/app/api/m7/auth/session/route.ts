import { NextResponse } from "next/server";
import {
  buildM7SessionClearCookieHeader,
  buildM7SessionSetCookieHeader,
  createM7SessionToken,
  isDemoLoginEnabled,
  M7_DEMO_ACCOUNTS,
  verifyM7RequestSession,
} from "@/lib/m7-session";

export async function GET(req: Request) {
  const session = verifyM7RequestSession(req);
  return NextResponse.json({
    authenticated: Boolean(session),
    userId: session?.userId ?? null,
    role: session?.role ?? null,
    demoLoginEnabled: isDemoLoginEnabled(),
    accounts: isDemoLoginEnabled() ? M7_DEMO_ACCOUNTS : [],
  });
}

export async function POST(req: Request) {
  if (!isDemoLoginEnabled()) {
    return NextResponse.json(
      {
        code: "DEMO_LOGIN_DISABLED",
        message: "운영 환경에서는 SSO 인증을 통해서만 세션을 발급할 수 있습니다.",
      },
      { status: 403 }
    );
  }

  const body = (await req.json().catch(() => ({}))) as { userId?: string };
  const requestedId = (body.userId || "").trim();
  const account = M7_DEMO_ACCOUNTS.find((a) => a.userId === requestedId);
  if (!account) {
    return NextResponse.json(
      {
        code: "INVALID_ACCOUNT",
        message: "허용되지 않은 계정입니다.",
      },
      { status: 400 }
    );
  }

  const token = createM7SessionToken(account.userId, account.role);
  const res = NextResponse.json({
    ok: true,
    userId: account.userId,
    role: account.role,
  });
  res.headers.set("Set-Cookie", buildM7SessionSetCookieHeader(token));
  return res;
}

export async function DELETE() {
  const res = NextResponse.json({ ok: true });
  res.headers.set("Set-Cookie", buildM7SessionClearCookieHeader());
  return res;
}
