import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PrismaClient } from "@prisma/client";
import ExcelJS from "exceljs";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createM7SessionToken, M7_SESSION_COOKIE } from "@/lib/m7-session";
import { runMrp } from "@/modules/m7/mrp";
import { dec } from "@/modules/m7/shared/decimal";

const baseUrl = process.env.DATABASE_URL;
const schema = `m7_direct_logi_${process.pid}`;

async function makeXlsxFile(sheetName: string, rows: (string | number)[][], fileName: string): Promise<File> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheetName);
  for (const r of rows) ws.addRow(r);
  const buf = new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
  return new File([buf], fileName, {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
}

describe("MRP 세종 보유재고(사용가능분) → 이동 권고 → 신규 발주 권고 순수 검증", () => {
  it("합격 기준 1: 세종 가용재고로 충족 가능한 부족분은 신규 발주 권고 0, 구버전·보류 재고는 이동 권고에서 제외", () => {
    const res = runMrp({
      today: "2026-12-18",
      stockSnapshotId: "snap-1",
      warehouseOf: { mfrNN: "W-NN", mfrSJ: "W-SJ" },
      storageWarehouseCode: "W-SJ",
      stock: [
        // WT0001: 세종 가용재고 1,200 → 뉴앤뉴 부족 1,000 전량 이동 권고, 신규 발주 0!
        { warehouseCode: "W-SJ", itemCode: "WT0001", qty: dec("1200"), usable: true },
        // WT0002: 세종 가용 600 + 보류/구버전 500(제외!) → 이동 권고 600, 신규 발주 400!
        { warehouseCode: "W-SJ", itemCode: "WT0002", qty: dec("600"), usable: true },
        { warehouseCode: "W-SJ", itemCode: "WT0002", qty: dec("500"), usable: false },
      ],
      unpostedPostings: [],
      openPurchases: [],
      demands: [
        {
          poLineId: "line-1",
          manufacturerId: "mfrNN",
          dueDate: "2026-12-31",
          status: "CONFIRMED",
          orderQty: 1000,
          completedQty: 0,
          lines: [
            {
              id: "r1",
              bomLineNo: "3.1",
              stage: "PRIMARY",
              materialItemCode: "WT0001",
              procurementType: "WT_CONSIGNED",
              tracked: true,
              baseQty: 1,
              qtyPerBase: dec("1"),
              lossRatePct: dec("0"),
              bomUnit: "EA",
              conversionFactor: dec("1"),
              containerRule: "PROPORTIONAL",
              innerPerCarton: null,
              stockUnit: "EA",
              grossStockQty: dec("1000"),
            },
            {
              id: "r2",
              bomLineNo: "3.2",
              stage: "PRIMARY",
              materialItemCode: "WT0002",
              procurementType: "WT_CONSIGNED",
              tracked: true,
              baseQty: 1,
              qtyPerBase: dec("1"),
              lossRatePct: dec("0"),
              bomUnit: "EA",
              conversionFactor: dec("1"),
              containerRule: "PROPORTIONAL",
              innerPerCarton: null,
              stockUnit: "EA",
              grossStockQty: dec("1000"),
            },
          ],
        },
      ],
    });

    const wt1 = res.lines.find((l) => l.materialItemCode === "WT0001")!;
    expect(wt1.sejongUsableQty.toNumber()).toBe(1200);
    expect(wt1.transferSuggestedQty.toNumber()).toBe(1000);
    expect(wt1.netRequirement.toNumber()).toBe(0);
    expect(wt1.suggestedQty.toNumber()).toBe(0);

    const wt2 = res.lines.find((l) => l.materialItemCode === "WT0002")!;
    expect(wt2.sejongUsableQty.toNumber()).toBe(600);
    expect(wt2.transferSuggestedQty.toNumber()).toBe(600);
    expect(wt2.netRequirement.toNumber()).toBe(400);
    expect(wt2.suggestedQty.toNumber()).toBe(400);
  });
});

describe.skipIf(!baseUrl)("직납·직출하 물류 · 창고이동 · 출하보고 · 월말재고대조 · 품질기록 PostgreSQL 통합 테스트", () => {
  let db: PrismaClient;
  let admin: pg.Client;
  let cookie: string;
  let transfersRoute: typeof import("@/app/api/m7/transfers/route");
  let transfersExportRoute: typeof import("@/app/api/m7/transfers/export/route");
  let shipmentsRoute: typeof import("@/app/api/m7/shipments/route");
  let shipmentsExportRoute: typeof import("@/app/api/m7/shipments/[id]/export/route");
  let monthlyReconRoute: typeof import("@/app/api/m7/stock/monthly-recon/route");
  let qualityRoute: typeof import("@/app/api/m7/quality-records/route");
  let nnMfrId: string;

  const authed = (url: string, init: RequestInit = {}) =>
    new Request(url, { ...init, headers: { ...(init.headers ?? {}), cookie } });

  beforeAll(async () => {
    const url = new URL(baseUrl!);
    url.searchParams.set("schema", schema);
    admin = new pg.Client({ connectionString: baseUrl });
    await admin.connect();
    execFileSync(
      process.execPath,
      [join(process.cwd(), "node_modules/prisma/build/index.js"), "db", "push", "--skip-generate"],
      { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: "pipe" }
    );
    await admin.query(`SET search_path TO "${schema}"`);
    await admin.query(readFileSync(join(process.cwd(), "prisma/sql/m7_constraints.sql"), "utf8"));

    process.env.DATABASE_URL = url.toString();
    ({ prisma: db } = await import("@/lib/prisma"));
    [
      transfersRoute,
      transfersExportRoute,
      shipmentsRoute,
      shipmentsExportRoute,
      monthlyReconRoute,
      qualityRoute,
    ] = await Promise.all([
      import("@/app/api/m7/transfers/route"),
      import("@/app/api/m7/transfers/export/route"),
      import("@/app/api/m7/shipments/route"),
      import("@/app/api/m7/shipments/[id]/export/route"),
      import("@/app/api/m7/stock/monthly-recon/route"),
      import("@/app/api/m7/quality-records/route"),
    ]);

    vi.stubEnv("M7_USERS", "logi-tester:test-only:MASTER");
    cookie = `${M7_SESSION_COOKIE}=${createM7SessionToken("logi-tester", "MASTER")}`;

    const nn = await db.manufacturer.create({
      data: { code: "NEWNNEW", name: "뉴앤뉴", kind: "CONTRACT", ecountWarehouseCode: "W-NN", active: true },
    });
    nnMfrId = nn.id;
    await db.manufacturer.create({
      data: { code: "SEJONG", name: "세종 창고", kind: "OWN_PLANT", ecountWarehouseCode: "W-SJ", active: true },
    });
    await db.item.createMany({
      data: [
        { ecountCode: "MKRIA00601A0", ecountItemCode: "MKRIA00601A0", kind: "FINISHED", category: "제품", name: "INCLEAR VA 6P", spec: "6PCS", unit: "EA", stockUnit: "EA", isActive: true },
        { ecountCode: "WT0001", ecountItemCode: "WT0001", kind: "MATERIAL", category: "원재료", name: "어플리케이터 용기", spec: "EA", unit: "EA", stockUnit: "EA", isActive: true },
      ],
    });
    await db.stockSnapshotImport.create({
      data: {
        fileSha256: "seed-ecount-stock",
        asOf: new Date("2026-12-18T00:00:00Z"),
        importedBy: "logi-tester",
        rows: {
          create: [
            { warehouseCode: "W-NN", itemCode: "WT0001", qty: "1000", usable: true },
            { warehouseCode: "W-SJ", itemCode: "WT0001", qty: "5000", usable: true },
          ],
        },
      },
    });
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await db?.$disconnect();
    if (admin) {
      try {
        await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      } finally {
        await admin.end();
      }
    }
  });

  it("세종→제조소 창고이동 생성 및 ECOUNT 창고이동 엑셀 내보내기", async () => {
    const createRes = await transfersRoute.POST(
      authed("http://localhost/api/m7/transfers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          manual: { manufacturerId: nnMfrId, materialItemCode: "WT0001", qty: 500, transferDate: "2026-12-18" },
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const { created } = await createRes.json();
    expect(created).toHaveLength(1);
    expect(created[0].fromWarehouseCode).toBe("W-SJ");
    expect(created[0].toWarehouseCode).toBe("W-NN");

    const expRes = await transfersExportRoute.POST(
      authed("http://localhost/api/m7/transfers/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transferIds: [created[0].id] }),
      })
    );
    expect(expRes.status).toBe(200);
    expect(expRes.headers.get("content-type")).toContain("spreadsheetml");
  });

  it("합격 기준 3: 제조소 출하보고 같은 파일 재업로드 시 중복 전표 0건, 미매핑 품목 엑셀 차단, 정상 파일 ECOUNT 판매출고 생성", async () => {
    // Pre-release LOT-2612A (WP-08A: market release PASS + prior release notice required before ECOUNT sales export)
    const preLot = await db.lot.create({
      data: {
        manufacturerCode: "NEWNNEW",
        itemCode: "MKRIA00601A0",
        rawLotNo: "LOT-2612A",
        normalizedLotNo: "LOT-2612A",
        createdBy: "logi-tester",
      },
    });
    const preEv = await db.lotEvidence.create({
      data: {
        lotId: preLot.id,
        evidenceType: "COA",
        fileName: "COA_2612A.pdf",
        fileSha256: "a".repeat(64),
        fileSize: 128,
        storagePath: "/nas/qa/COA_2612A.pdf",
        uploadedBy: "logi-tester",
      },
    });
    await db.releaseDecision.create({
      data: {
        lotId: preLot.id,
        decision: "PASS",
        reason: "사전 시장출하 승인",
        decidedBy: "logi-tester",
        decidedByName: "오혁진",
        reauthenticated: true,
        evidenceCount: 1,
        evidenceIdsJson: [preEv.id],
      },
    });
    await db.releaseNotice.create({
      data: {
        noticeNo: "REL-20261217-PRE001",
        noticeKind: "RELEASE",
        manufacturerCode: "NEWNNEW",
        lotCount: 1,
        lotIdsJson: [preLot.id],
        snapshotRowsJson: [],
        fileName: "출하가능LOT목록_NEWNNEW_PRE001.xlsx",
        fileSha256: "b".repeat(64),
        generatedBy: "logi-tester",
        generatedAt: new Date("2026-12-17T01:00:00.000Z"),
      },
    });

    const goodFile = await makeXlsxFile(
      "출하보고",
      [
        ["출하일", "거래처", "주문번호", "품목코드", "품목명", "수량", "LOT"],
        ["2026-12-18", "㈜노블스", "novels-23-1212-01", "MKRIA00601A0", "INCLEAR VA 6P", 2880, "LOT-2612A"],
      ],
      "newnnew_shipment_1.xlsx"
    );

    const f1 = new FormData();
    f1.append("file", goodFile);
    f1.append("manufacturerCode", "NEWNNEW");
    const r1 = await shipmentsRoute.POST(authed("http://localhost/api/m7/shipments", { method: "POST", body: f1 }));
    expect(r1.status).toBe(201);
    const j1 = await r1.json();
    expect(j1.duplicate).toBe(false);
    expect(j1.batch.unmappedCount).toBe(0);

    // Same file re-upload -> duplicate: true, NO duplicate slips!
    const f2 = new FormData();
    f2.append("file", goodFile);
    f2.append("manufacturerCode", "NEWNNEW");
    const r2 = await shipmentsRoute.POST(authed("http://localhost/api/m7/shipments", { method: "POST", body: f2 }));
    expect(r2.status).toBe(200);
    const j2 = await r2.json();
    expect(j2.duplicate).toBe(true);
    expect(j2.batch.id).toBe(j1.batch.id);
    expect(await db.shipmentLine.count()).toBe(1);

    // Re-saved Excel copy (different fileSha256 + native Date cell + extra title row shifting row index!)
    // -> Content-based sourceKey MUST still catch it as duplicate (409 ALL_DUPLICATE, 0 duplicate slips)!
    const wbCopy = new ExcelJS.Workbook();
    const wsCopy = wbCopy.addWorksheet("출하보고");
    wsCopy.addRow(["뉴앤뉴 출하보고서 (재저장 사본)"]);
    wsCopy.addRow(["출하일", "거래처", "주문번호", "품목코드", "품목명", "수량", "LOT"]);
    wsCopy.addRow([
      new Date("2026-12-18T00:00:00.000Z"),
      "㈜노블스",
      "novels-23-1212-01",
      "MKRIA00601A0",
      "INCLEAR VA 6P",
      2880,
      "LOT-2612A",
    ]);
    const copyBytes = new Uint8Array((await wbCopy.xlsx.writeBuffer()) as ArrayBuffer);
    const copyFile = new File([copyBytes], "newnnew_shipment_resaved_copy.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    const fCopy = new FormData();
    fCopy.append("file", copyFile);
    fCopy.append("manufacturerCode", "NEWNNEW");
    const rCopy = await shipmentsRoute.POST(authed("http://localhost/api/m7/shipments", { method: "POST", body: fCopy }));
    expect(rCopy.status).toBe(409);
    expect((await rCopy.json()).code).toBe("ALL_DUPLICATE");
    expect(await db.shipmentLine.count()).toBe(1);

    const exportBatch = () => shipmentsExportRoute.GET(
      authed(`http://localhost/api/m7/shipments/${j1.batch.id}/export`),
      { params: Promise.resolve({ id: j1.batch.id }) }
    );
    const vendor = await db.vendor.create({
      data: { name: "노블스", businessRegNoDigits: "1234567890", businessRegNo: "123-45-67890", taxType: "TAXABLE" },
    });
    const missingCode = await exportBatch();
    expect(missingCode.status).toBe(400);
    expect(await missingCode.json()).toMatchObject({ code: "MISSING_ECOUNT_CUSTOMER_CODE" });

    await db.vendor.update({ where: { id: vendor.id }, data: { ecountVendorCode: "C0001" } });
    const expRes = await exportBatch();
    expect(expRes.status).toBe(200);
    const exported = new ExcelJS.Workbook();
    await exported.xlsx.load(Buffer.from(await expRes.arrayBuffer()) as unknown as Parameters<typeof exported.xlsx.load>[0]);
    expect(exported.worksheets[0].getCell("C2").value).toBe("C0001");

    // Unmapped item -> export blocked (400 UNMAPPED_ITEMS)
    const badFile = await makeXlsxFile(
      "출하보고",
      [
        ["출하일", "거래처", "품목코드", "품목명", "수량"],
        ["2026-12-18", "㈜노블스", "UNKNOWN-999", "미등록상품", 100],
      ],
      "newnnew_shipment_bad.xlsx"
    );
    const fBad = new FormData();
    fBad.append("file", badFile);
    fBad.append("manufacturerCode", "NEWNNEW");
    const rBad = await shipmentsRoute.POST(authed("http://localhost/api/m7/shipments", { method: "POST", body: fBad }));
    expect(rBad.status).toBe(201);
    const jBad = await rBad.json();
    expect(jBad.batch.unmappedCount).toBe(1);

    const expBad = await shipmentsExportRoute.GET(
      authed(`http://localhost/api/m7/shipments/${jBad.batch.id}/export`),
      { params: Promise.resolve({ id: jBad.batch.id }) }
    );
    expect(expBad.status).toBe(400);
    expect((await expBad.json()).code).toBe("UNMAPPED_ITEMS");
  });

  it("ECOUNT vs 제조소 월말 재고표 대조 및 동일 파일 재업로드 중복 방지", async () => {
    const file = await makeXlsxFile(
      "월말재고",
      [
        ["품목코드", "품목명", "기말재고"],
        ["WT0001", "어플리케이터 용기", 950],
      ],
      "newnnew_202612_stock.xlsx"
    );

    const f1 = new FormData();
    f1.append("file", file);
    f1.append("manufacturerCode", "NEWNNEW");
    f1.append("yearMonth", "2026-12");
    const r1 = await monthlyReconRoute.POST(authed("http://localhost/api/m7/stock/monthly-recon", { method: "POST", body: f1 }));
    expect(r1.status).toBe(201);
    const j1 = await r1.json();
    expect(j1.batch.lines[0]).toMatchObject({
      itemCode: "WT0001",
      ecountQty: "1000",
      mfrQty: "950",
      diffQty: "-50",
      status: "SHORTAGE",
    });

    // Re-upload same file -> duplicate: true
    const f2 = new FormData();
    f2.append("file", file);
    f2.append("manufacturerCode", "NEWNNEW");
    f2.append("yearMonth", "2026-12");
    const r2 = await monthlyReconRoute.POST(authed("http://localhost/api/m7/stock/monthly-recon", { method: "POST", body: f2 }));
    expect(r2.status).toBe(200);
    expect((await r2.json()).duplicate).toBe(true);
  });

  it("11월 재고대조는 10월·12월 재고와 대상 창고 없는 11월 파일을 거절한다", async () => {
    const snapshot = (hash: string, date: string, warehouseCode: string, qty: string) =>
      db.stockSnapshotImport.create({ data: {
        fileSha256: hash, asOf: new Date(date), importedBy: "logi-tester",
        rows: { create: { warehouseCode, itemCode: "WT0001", qty } },
      } });
    await snapshot("oct-snapshot", "2026-10-31T12:00:00Z", "W-NN", "300");
    const file = await makeXlsxFile("월말재고", [["품목코드", "기말재고"], ["WT0001", 950]], "nov-stock.xlsx");
    const compare = () => {
      const form = new FormData();
      form.append("file", file);
      form.append("manufacturerCode", "NEWNNEW");
      form.append("yearMonth", "2026-11");
      return monthlyReconRoute.POST(authed("http://localhost/api/m7/stock/monthly-recon", { method: "POST", body: form }));
    };
    expect(await (await compare()).json()).toMatchObject({ code: "NO_SNAPSHOT_FOR_MONTH" });
    await snapshot("nov-other-warehouse", "2026-11-29T12:00:00Z", "W-SJ", "750");
    expect(await (await compare()).json()).toMatchObject({ code: "NO_SNAPSHOT_FOR_MONTH" });
    await snapshot("nov-snapshot", "2026-11-30T14:59:59Z", "W-NN", "950");
    const result = await compare();
    expect(result.status).toBe(201);
    expect(await result.json()).toMatchObject({ batch: { lines: [{ ecountQty: "950", diffQty: "0", status: "MATCH" }] } });
    await snapshot("nov-snapshot-corrected", "2026-11-30T14:59:59.999Z", "W-NN", "900");
    const corrected = await compare();
    expect(corrected.status).toBe(201);
    expect(await corrected.json()).toMatchObject({ batch: { lines: [{ ecountQty: "900", diffQty: "50", status: "SURPLUS" }] } });
  });

  it("같은 요청 및 이미 등록된 발주 라인코드 충돌을 409로 반환한다", async () => {
    const { POST } = await import("@/app/api/procurement/orders/route");
    const vendor = await db.vendor.create({
      data: { name: "WP-00 테스트 공급사", businessRegNoDigits: "1112223333", businessRegNo: "111-22-23333" },
    });
    const line = {
      lineCode: "NOV-L1", itemName: "용기", orderQty: 10, unitPrice: 50,
      deliveryLocation: "뉴앤뉴", isConsigned: true,
    };
    const create = (poNumber: string, lines: typeof line[]) => POST(authed("http://localhost/api/procurement/orders", {
      method: "POST", body: JSON.stringify({ poNumber, lines, vendorId: vendor.id, orderDate: "2026-11-30" }),
    }) as Parameters<typeof POST>[0]);

    const duplicateInBody = await create("NOV-PO1", [line, { ...line, lineCode: " NOV-L1 " }]);
    expect(duplicateInBody.status).toBe(409);
    expect(await duplicateInBody.json()).toMatchObject({ code: "DUPLICATE_LINE_CODE" });
    expect((await create("NOV-PO1", [line])).status).toBe(201);
    const duplicateInDatabase = await create("NOV-PO2", [line]);
    expect(duplicateInDatabase.status).toBe(409);
    expect(await duplicateInDatabase.json()).toMatchObject({ code: "DUPLICATE_LINE_CODE" });
    expect(await db.purchaseOrder.count({ where: { poNumber: "NOV-PO2" } })).toBe(0);
  });

  it("유효하지 않은 품질 기록 및 출하보고 날짜를 저장 전에 거절한다", async () => {
    const quality = await qualityRoute.POST(authed("http://localhost/api/m7/quality-records", {
      method: "POST", body: JSON.stringify({ manufacturerCode: "NEWNNEW", itemCode: "WT0001", inspectedOn: "2026-02-30" }),
    }));
    expect(quality.status).toBe(400);

    const file = await makeXlsxFile("출하보고", [
      ["출하일", "거래처", "품목코드", "품목명", "수량"],
      ["2026-11-31", "노블스", "MKRIA00601A0", "INCLEAR VA 6P", 100],
    ], "invalid-date.xlsx");
    const form = new FormData();
    form.append("file", file);
    form.append("manufacturerCode", "NEWNNEW");
    const shipment = await shipmentsRoute.POST(authed("http://localhost/api/m7/shipments", { method: "POST", body: form }));
    expect(shipment.status).toBe(400);
    expect(await shipment.json()).toMatchObject({ code: "INVALID_SHIP_DATE" });
  });

  it("품질관리: 제조소 입고확인서·검사결과 수신 기록은 불변 등록(PATCH 제거, M-2)", async () => {
    const r1 = await qualityRoute.POST(
      authed("http://localhost/api/m7/quality-records", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recordType: "INSPECTION_RESULT",
          manufacturerCode: "NEWNNEW",
          productionOrderNo: "novels-23-1212-01",
          itemCode: "MKRIA00601A0",
          itemName: "INCLEAR VA 6P",
          lotNo: "LOT-2612A",
          qty: 5760,
          inspectedOn: "2026-12-18",
          result: "PASS",
          documentName: "뉴앤뉴_성적서_261218.pdf",
        }),
      })
    );
    expect(r1.status).toBe(201);
    const rec = await r1.json();
    expect(rec.result).toBe("PASS");
    expect("PATCH" in qualityRoute).toBe(false);
  });
});
