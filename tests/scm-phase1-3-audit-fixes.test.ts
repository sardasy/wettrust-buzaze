import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { GET as getAllocations } from "../src/app/api/allocations/route";
import { GET as getClosingPeriod } from "../src/app/api/closing/periods/[id]/route";
import { traceLotLineage, UNIMPLEMENTED_TRACE_STAGES } from "../src/modules/m7/release";

function walkRoutes(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkRoutes(full));
    else if (entry.name === "route.ts") out.push(full);
  }
  return out;
}

describe("01~03단계 갭 수정 검증 (01-02 · 03-03 T08)", () => {
  it("01-02 (정적 검사): 로그인 API를 제외한 모든 API GET 핸들러는 requireSessionUser 또는 requireM7User를 호출한다", () => {
    const ALLOWLIST = new Set(["src/app/api/m7/auth/session/route.ts"]);
    const missing: string[] = [];

    for (const file of walkRoutes(join(process.cwd(), "src", "app", "api"))) {
      const rel = file.slice(process.cwd().length + 1).replace(/\\/g, "/");
      if (ALLOWLIST.has(rel)) continue;
      const content = readFileSync(file, "utf8");
      const getIdx = content.search(/export\s+async\s+function\s+GET\b/);
      if (getIdx < 0) continue;
      const rest = content.slice(getIdx);
      const nextExport = rest.slice(20).search(/\nexport\s+(async\s+)?function\b/);
      const getBody = nextExport >= 0 ? rest.slice(0, nextExport + 20) : rest;
      if (!/requireSessionUser|requireM7User/.test(getBody)) {
        missing.push(rel);
      }
    }

    expect(missing).toEqual([]);
  });

  it("01-02: GET /api/allocations 및 GET /api/closing/periods/[id]는 서버 세션 없이 401을 반환한다", async () => {
    const req1 = new NextRequest("http://localhost:3001/api/allocations?yearMonth=2026-11");
    const res1 = await getAllocations(req1);
    expect(res1.status).toBe(401);

    const req2 = new NextRequest("http://localhost:3001/api/closing/periods/test-period-id");
    const res2 = await getClosingPeriod(req2, { params: Promise.resolve({ id: "test-period-id" }) });
    expect(res2.status).toBe(401);
  });

  it("03-03 (T08): 공통 용기 CT-007은 A·B 완제품과 양쪽 출하처를 모두 찾고, 벌크 BK-01은 A만 찾으며 순환·중복집계를 차단한다", () => {
    const activities = [
      {
        id: "ACT-FILL-A",
        companyId: "WT",
        kind: "FILLING",
        occurredAt: "2026-12-10T09:00:00Z",
        hasEvidence: true,
        lines: [
          { lotId: "CT-007", direction: "IN" as const, qty: 600, uom: "EA" },
          { lotId: "BK-01", direction: "IN" as const, qty: 600, uom: "EA" },
          { lotId: "FG-A", direction: "OUT" as const, qty: 600, uom: "EA" },
        ],
      },
      {
        id: "ACT-FILL-B",
        companyId: "WT",
        kind: "FILLING",
        occurredAt: "2026-12-11T09:00:00Z",
        hasEvidence: false, // 근거 미연결
        lines: [
          { lotId: "CT-007", direction: "IN" as const, qty: 400, uom: "EA" },
          { lotId: "BK-02", direction: "IN" as const, qty: 400, uom: "EA" },
          { lotId: "FG-B", direction: "OUT" as const, qty: 400, uom: "EA" },
        ],
      },
      // 타 법인 활동은 격리
      {
        id: "ACT-OTHER-CO",
        companyId: "OTHER",
        kind: "FILLING",
        occurredAt: "2026-12-11T09:00:00Z",
        lines: [
          { lotId: "CT-007", direction: "IN" as const, qty: 100, uom: "EA" },
          { lotId: "FG-OTHER", direction: "OUT" as const, qty: 100, uom: "EA" },
        ],
      },
    ];

    const shipments = [
      { shipmentLineId: "SH-1", lotId: "FG-A", customerCode: "CUST-A", customerName: "고객A", qty: 500, uom: "EA", shipDate: "2026-12-15" },
      // 동일 shipmentLineId 중복 입력 방어 검증
      { shipmentLineId: "SH-1", lotId: "FG-A", customerCode: "CUST-A", customerName: "고객A", qty: 500, uom: "EA", shipDate: "2026-12-15" },
      { shipmentLineId: "SH-2", lotId: "FG-B", customerCode: "CUST-B", customerName: "고객B", qty: 300, uom: "EA", shipDate: "2026-12-16" },
    ];

    // 1) 공통 용기 CT-007 정방향 추적 → FG-A, FG-B 모두 도달, 타법인 제외, 출하행 중복 제거
    const ctForward = traceLotLineage({
      startLotId: "CT-007",
      companyId: "WT",
      direction: "forward",
      activities,
      shipments,
    });
    expect(ctForward.reachedLotIds).toEqual(expect.arrayContaining(["CT-007", "FG-A", "FG-B"]));
    expect(ctForward.reachedLotIds).not.toContain("FG-OTHER");
    expect(ctForward.cycleDetected).toBe(false);
    expect(ctForward.unlinkedEvidenceCount).toBe(1);
    expect(ctForward.shipments).toHaveLength(2);
    expect(ctForward.shipmentsByCustomer).toEqual([
      { customerCode: "CUST-A", customerName: "고객A", uom: "EA", totalQty: 500, shipmentLineIds: ["SH-1"] },
      { customerCode: "CUST-B", customerName: "고객B", uom: "EA", totalQty: 300, shipmentLineIds: ["SH-2"] },
    ]);

    // 2) 벌크 BK-01 정방향 추적 → FG-A만 도달 (공통 용기 CT-007을 거쳐 FG-B로 역혼입 금지!)
    const bkForward = traceLotLineage({
      startLotId: "BK-01",
      companyId: "WT",
      direction: "forward",
      activities,
      shipments,
    });
    expect(bkForward.reachedLotIds).toContain("FG-A");
    expect(bkForward.reachedLotIds).not.toContain("FG-B");
    expect(bkForward.shipmentsByCustomer).toEqual([
      { customerCode: "CUST-A", customerName: "고객A", uom: "EA", totalQty: 500, shipmentLineIds: ["SH-1"] },
    ]);

    // 3) FG-B 역추적 → CT-007과 BK-02만 도달 (BK-01 혼입 금지)
    const fgBackward = traceLotLineage({
      startLotId: "FG-B",
      companyId: "WT",
      direction: "backward",
      activities,
      shipments,
    });
    expect(fgBackward.reachedLotIds).toEqual(expect.arrayContaining(["FG-B", "CT-007", "BK-02"]));
    expect(fgBackward.reachedLotIds).not.toContain("BK-01");

    // 4) 순환 경로(A -> B -> A)는 무한 루프 없이 차단되고 cycleDetected=true를 반환한다
    const cyclic = traceLotLineage({
      startLotId: "LOT-1",
      companyId: "WT",
      direction: "forward",
      activities: [
        {
          id: "C1",
          companyId: "WT",
          kind: "FILL",
          occurredAt: "2026-12-10T00:00:00Z",
          lines: [
            { lotId: "LOT-1", direction: "IN", qty: 10, uom: "EA" },
            { lotId: "LOT-2", direction: "OUT", qty: 10, uom: "EA" },
          ],
        },
        {
          id: "C2",
          companyId: "WT",
          kind: "REWORK",
          occurredAt: "2026-12-11T00:00:00Z",
          lines: [
            { lotId: "LOT-2", direction: "IN", qty: 10, uom: "EA" },
            { lotId: "LOT-1", direction: "OUT", qty: 10, uom: "EA" },
          ],
        },
      ],
    });
    expect(cyclic.cycleDetected).toBe(true);
    expect(cyclic.reachedLotIds).toEqual(["LOT-1", "LOT-2"]);

    // 5) 구식 RECALL 미구현 표기가 정리되었는지 확인
    expect(UNIMPLEMENTED_TRACE_STAGES.some((s) => (s.stage as string) === "RECALL")).toBe(false);
  });
});
