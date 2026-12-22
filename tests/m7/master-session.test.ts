import { afterEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/m7/auth/session/route";
import { createM7SessionToken, verifyM7RequestSession } from "@/lib/m7-session";

const url = "http://localhost/api/m7/auth/session";
const login = (body: unknown) => POST(new Request(url, { method: "POST", body: JSON.stringify(body) }));

afterEach(() => vi.unstubAllEnvs());

describe("MASTER 1인 운영", () => {
  it("설정된 한 계정만 로그인하고 감사용 사용자 ID를 유지한다", async () => {
    vi.stubEnv("M7_USERS", "operator:test-password:MASTER");
    const response = await login({ userId: "operator", password: "test-password" });
    expect(response.status).toBe(200);
    const cookie = response.headers.get("set-cookie")!;
    expect(cookie).toContain("HttpOnly");
    expect(await response.json()).toMatchObject({ userId: "operator", role: "MASTER" });
    expect(await (await GET(new Request(url, { headers: { cookie } }))).json())
      .toMatchObject({ authenticated: true, userId: "operator", role: "MASTER" });
    expect((await login({ userId: "other", password: "test-password" })).status).toBe(401);
    expect((await login({})).status).toBe(401);
    expect((await login(null)).status).toBe(400);
  });

  it("로컬 데모의 기존 빈 POST 호출을 허용한다", async () => {
    vi.stubEnv("M7_USERS", "");
    vi.stubEnv("M7_ENABLE_DEMO_LOGIN", "true");
    const response = await POST(new Request(url, { method: "POST" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ userId: "master-demo", role: "MASTER" });
  });

  it("복수 계정 또는 이전 역할 설정은 인증을 닫고 데모로 우회할 수 없다", async () => {
    for (const users of ["one:pass:MASTER,two:pass:MASTER", "one:pass:STAFF"]) {
      vi.stubEnv("M7_USERS", users);
      vi.stubEnv("M7_ENABLE_DEMO_LOGIN", "true");
      expect((await login({ userId: "one", password: "pass" })).status).toBe(403);
      expect((await login({})).status).toBe(403);
    }
  });

  it("이전 역할, 다른 사용자, 잘못 인코딩된 쿠키를 거절한다", () => {
    vi.stubEnv("M7_USERS", "operator:test-password:MASTER");
    for (const token of [createM7SessionToken("operator", "STAFF"), createM7SessionToken("other", "MASTER"), "%XX"]) {
      expect(verifyM7RequestSession(new Request(url, { headers: { cookie: "m7_session=" + token } }))).toBeNull();
    }
  });

  it("SSO도 설정된 동일 MASTER 계정만 허용한다", () => {
    vi.stubEnv("M7_USERS", "operator:test-password:MASTER");
    vi.stubEnv("M7_SSO_SHARED_SECRET", "test-only-shared-secret");
    const request = (userId: string) => new Request(url, { headers: {
      "x-m7-sso-user": userId, "x-m7-sso-secret": "test-only-shared-secret", "x-m7-sso-role": "STAFF",
    } });
    expect(verifyM7RequestSession(request("other"))).toBeNull();
    expect(verifyM7RequestSession(request("operator"))).toMatchObject({ userId: "operator", role: "MASTER" });
  });
});
