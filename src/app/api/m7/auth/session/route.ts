import { NextResponse } from "next/server";
import {
  buildM7SessionClearCookieHeader,
  buildM7SessionSetCookieHeader,
  createM7SessionToken,
  isDemoLoginEnabled,
  isPasswordLoginEnabled,
  M7_DEMO_ACCOUNT,
  verifyConfiguredUserPassword,
  verifyM7RequestSession,
} from "@/lib/m7-session";

export async function GET(req: Request) {
  const session = verifyM7RequestSession(req);
  return NextResponse.json({
    authenticated: Boolean(session),
    userId: session?.userId ?? null,
    role: session?.role ?? null,
    demoLoginEnabled: isDemoLoginEnabled(),
    passwordLoginEnabled: isPasswordLoginEnabled(),
  });
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as {
    userId?: string;
    password?: string;
  };

  // 1. Production / configured username+password login (M7_USERS)
  if (isPasswordLoginEnabled() && (typeof body.password === "string" || !isDemoLoginEnabled())) {
    const matched = verifyConfiguredUserPassword(body.userId ?? "", body.password ?? "");
    if (!matched) {
      return NextResponse.json(
        {
          code: "INVALID_CREDENTIALS",
          message: "아이디 또는 비밀번호가 올바르지 않습니다.",
        },
        { status: 401 }
      );
    }
    const token = createM7SessionToken(matched.userId, matched.role);
    const res = NextResponse.json({
      ok: true,
      userId: matched.userId,
      role: matched.role,
    });
    res.headers.set("Set-Cookie", buildM7SessionSetCookieHeader(token));
    return res;
  }

  // 2. Local development demo login (disabled in NODE_ENV=production unless explicitly enabled)
  if (!isDemoLoginEnabled()) {
    return NextResponse.json(
      {
        code: "DEMO_LOGIN_DISABLED",
        message: "운영 환경에서는 계정 로그인(M7_USERS) 또는 SSO 인증을 통해서만 세션을 발급할 수 있습니다.",
      },
      { status: 403 }
    );
  }

  const account = M7_DEMO_ACCOUNT;
  if (body.userId !== undefined && body.userId !== account.userId) {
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
