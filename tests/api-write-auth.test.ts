import { describe, expect, it, vi } from "vitest";

// 세션 검사보다 먼저 DB에 닿으면 실패하도록 Prisma 전체를 막는다.
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    {
      get() {
        throw new Error("DB에 접근하기 전에 401로 차단되어야 합니다");
      },
    }
  ),
}));

type Handler = (req: never, ctx: never) => Promise<Response>;
const ctx = { params: Promise.resolve({ id: "period-1" }) };

// BR-01: M7 외 모든 쓰기 API도 서버 서명 세션(m7_session) 없이는 401.
const WRITE_ROUTES: [string, () => Promise<{ POST: unknown }>][] = [
  ["POST /api/master/items", () => import("@/app/api/master/items/route")],
  ["POST /api/master/vendors", () => import("@/app/api/master/vendors/route")],
  ["POST /api/procurement/orders", () => import("@/app/api/procurement/orders/route")],
  ["POST /api/procurement/orders/import-excel", () => import("@/app/api/procurement/orders/import-excel/route")],
  ["POST /api/procurement/receipts", () => import("@/app/api/procurement/receipts/route")],
  ["POST /api/procurement/confirmations", () => import("@/app/api/procurement/confirmations/route")],
  ["POST /api/procurement/ecount-export", () => import("@/app/api/procurement/ecount-export/route")],
  ["POST /api/statements", () => import("@/app/api/statements/route")],
  ["POST /api/allocations", () => import("@/app/api/allocations/route")],
  ["POST /api/allocations/writeback-excel", () => import("@/app/api/allocations/writeback-excel/route")],
  ["POST /api/closing/periods", () => import("@/app/api/closing/periods/route")],
  ["POST /api/closing/periods/[id]/upload-internal", () => import("@/app/api/closing/periods/[id]/upload-internal/route")],
  ["POST /api/closing/periods/[id]/upload-ecount", () => import("@/app/api/closing/periods/[id]/upload-ecount/route")],
  ["POST /api/closing/periods/[id]/upload-hometax", () => import("@/app/api/closing/periods/[id]/upload-hometax/route")],
  ["POST /api/closing/periods/[id]/reconcile", () => import("@/app/api/closing/periods/[id]/reconcile/route")],
  ["POST /api/closing/periods/[id]/confirm", () => import("@/app/api/closing/periods/[id]/confirm/route")],
  ["POST /api/closing/periods/[id]/erp-draft", () => import("@/app/api/closing/periods/[id]/erp-draft/route")],
  ["POST /api/evidence", () => import("@/app/api/evidence/route")],
  ["POST /api/billing-requests", () => import("@/app/api/billing-requests/route")],
  ["POST /api/billing-requests/[id]/verify-invoice", () => import("@/app/api/billing-requests/[id]/verify-invoice/route")],
];

function request(headers: Record<string, string> = {}) {
  return new Request("http://localhost/api/x", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({}),
  });
}

describe("BR-01 비M7 쓰기 API 세션 필수", () => {
  it.each(WRITE_ROUTES)("%s: 세션 없으면 401", async (_name, load) => {
    const mod = (await load()) as { POST: Handler };
    const res = await mod.POST(request() as never, ctx as never);
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: "UNAUTHENTICATED" });
  });

  it.each(WRITE_ROUTES)("%s: 위조 x-m7-user-id 헤더는 무시하고 401", async (_name, load) => {
    const mod = (await load()) as { POST: Handler };
    const res = await mod.POST(request({ "x-m7-user-id": "scm-staff" }) as never, ctx as never);
    expect(res.status).toBe(401);
  });

  it.each(WRITE_ROUTES)("%s: 변조된 세션 쿠키는 401", async (_name, load) => {
    const mod = (await load()) as { POST: Handler };
    const res = await mod.POST(request({ cookie: "m7_session=eyJ1c2VySWQiOiJ4In0.forged" }) as never, ctx as never);
    expect(res.status).toBe(401);
  });
});
