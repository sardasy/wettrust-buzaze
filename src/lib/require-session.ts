import { verifyM7RequestSession } from "@/lib/m7-session";

/**
 * BR-01: 쓰기 API 공통 인증 가드.
 * 서버 서명 HttpOnly 세션 쿠키(m7_session) 또는 서버에 설정된 SSO 비밀키만 인정하며,
 * 클라이언트 헤더(x-m7-user-id)는 절대 신뢰하지 않는다.
 * 인증되면 userId(감사 기록용)를, 아니면 401 Response를 돌려준다.
 */
export function requireSessionUser(req: Request): string | Response {
  const session = verifyM7RequestSession(req);
  if (session) return session.userId;
  const message = "로그인이 필요합니다 (유효한 서버 세션 없음)";
  // 기존 화면은 data.error, M7 화면은 data.message를 읽으므로 둘 다 채운다.
  return Response.json({ code: "UNAUTHENTICATED", message, error: message }, { status: 401 });
}
