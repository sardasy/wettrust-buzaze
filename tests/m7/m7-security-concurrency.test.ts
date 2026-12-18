import { describe, expect, it } from "vitest";
import {
  buildM7SessionSetCookieHeader,
  createM7SessionToken,
  M7_SESSION_COOKIE,
  verifyConfiguredUserPassword,
  verifyM7RequestSession,
} from "../../src/lib/m7-session";
import { dec } from "../../src/modules/m7/shared/decimal";
import { MemoryPlanningStore } from "../../src/modules/m7/planning-app/infra/memory";
import { PlanningApp } from "../../src/modules/m7/planning-app";

describe("M7 보안 및 동시성 회귀 테스트", () => {
  it("[P1] 클라이언트 위조 x-m7-user-id 헤더는 거절하고, 서버 서명 HttpOnly 쿠키만 인정한다", () => {
    const spoofedReq = new Request("http://localhost:3000/api/m7/bom/versions/1/approve", {
      method: "POST",
      headers: { "x-m7-user-id": "scm-lead" },
    });
    expect(verifyM7RequestSession(spoofedReq)).toBeNull();

    const validToken = createM7SessionToken("scm-lead", "APPROVER");
    const authedReq = new Request("http://localhost:3000/api/m7/bom/versions/1/approve", {
      method: "POST",
      headers: { cookie: `${M7_SESSION_COOKIE}=${encodeURIComponent(validToken)}` },
    });
    const session = verifyM7RequestSession(authedReq);
    expect(session).not.toBeNull();
    expect(session?.userId).toBe("scm-lead");
    expect(session?.role).toBe("APPROVER");

    // Tampered token must fail verification
    const tamperedReq = new Request("http://localhost:3000/api/m7/bom/versions/1/approve", {
      method: "POST",
      headers: { cookie: `${M7_SESSION_COOKIE}=${encodeURIComponent(validToken + "x")}` },
    });
    expect(verifyM7RequestSession(tamperedReq)).toBeNull();
  });

  it("[P1] 차감 엑셀 동시 내보내기 시 동일한 전기는 단 하나의 배치에만 포함된다", async () => {
    const store = new MemoryPlanningStore();
    store.postingList.push(
      {
        id: "post-1",
        completionId: "comp-1",
        requirementLineId: "req-1",
        materialItemCode: "WT0001",
        warehouseCode: "W-DIA",
        qty: dec("576"),
        unit: "EA",
        postingDate: "2026-12-18",
        status: "PENDING_EXPORT",
        exportBatchId: null,
      },
      {
        id: "post-2",
        completionId: "comp-1",
        requirementLineId: "req-2",
        materialItemCode: "WT0002",
        warehouseCode: "W-DIA",
        qty: dec("576"),
        unit: "EA",
        postingDate: "2026-12-18",
        status: "PENDING_EXPORT",
        exportBatchId: null,
      }
    );

    let seq = 0;
    const app = new PlanningApp({
      store,
      bom: { getEffectiveBom: async () => null },
      ruleSets: async () => [],
      manufacturers: async () => [],
      catalog: async () => ({ get: () => undefined, conversion: () => undefined }),
      openPurchases: { listOpen: async () => [] },
      canConfirm: async () => true,
      now: () => new Date("2026-12-18T00:00:00.000Z"),
      newId: () => `batch-${++seq}`,
    });

    const [b1, b2] = await Promise.all([
      app.exportDeductions("scm-staff"),
      app.exportDeductions("scm-staff"),
    ]);

    const nonNull = [b1, b2].filter((b) => b !== null);
    expect(nonNull).toHaveLength(1);
    expect(nonNull[0]!.postingIds.sort()).toEqual(["post-1", "post-2"]);
    expect(store.exportList).toHaveLength(1);
  });

  it("운영 환경 비밀번호 로그인(M7_USERS) 검증 및 사내 HTTP 쿠키 옵션을 확인한다", () => {
    const prevUsers = process.env.M7_USERS;
    const prevSecure = process.env.M7_COOKIE_SECURE;
    try {
      process.env.M7_USERS = "scm-staff:wt-pass-123:STAFF,admin:wt-admin-999:ADMIN";
      expect(verifyConfiguredUserPassword("scm-staff", "wt-pass-123")).toEqual({
        userId: "scm-staff",
        role: "STAFF",
      });
      expect(verifyConfiguredUserPassword("admin", "wt-admin-999")).toEqual({
        userId: "admin",
        role: "ADMIN",
      });
      expect(verifyConfiguredUserPassword("scm-staff", "wrong-pass")).toBeNull();
      expect(verifyConfiguredUserPassword("unknown", "wt-pass-123")).toBeNull();

      process.env.M7_COOKIE_SECURE = "false";
      const cookieHeader = buildM7SessionSetCookieHeader("tok");
      expect(cookieHeader).toContain("HttpOnly");
      expect(cookieHeader).not.toContain("; Secure");
    } finally {
      if (prevUsers === undefined) delete process.env.M7_USERS;
      else process.env.M7_USERS = prevUsers;
      if (prevSecure === undefined) delete process.env.M7_COOKIE_SECURE;
      else process.env.M7_COOKIE_SECURE = prevSecure;
    }
  });
});
