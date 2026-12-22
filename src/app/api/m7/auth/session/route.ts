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
  const body: unknown = req.body === null ? {} : await req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ code: "INVALID_INPUT", message: "로그인 입력을 확인하세요." }, { status: 400 });
  }
  const { userId, password } = body as { userId?: unknown; password?: unknown };

  if (isPasswordLoginEnabled()) {
    const matched = verifyConfiguredUserPassword(
      typeof userId === "string" ? userId : "",
      typeof password === "string" ? password : ""
    );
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
        message: "M7_USERS에 MASTER 계정 한 개를 설정하세요.",
      },
      { status: 403 }
    );
  }

  const account = M7_DEMO_ACCOUNT;
  if (userId !== undefined && userId !== account.userId) {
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
