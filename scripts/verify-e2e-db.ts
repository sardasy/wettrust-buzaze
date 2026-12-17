import fs from "fs";
import path from "path";
import { prisma } from "../src/lib/prisma";
import {
  createOrGetClosingPeriod,
  exportPeriodDraftExcel,
  getClosingPeriodDetail,
  ingestEcountPurchaseReport,
  ingestHometaxPurchaseExcel,
  ingestInternalPurchaseExcel,
  recordExclusionLogs,
  runPeriodReconciliation,
  type ExclusionLogInput,
} from "../src/modules/closing";

const CNM_33_FREE_MOVEMENTS: { date: string; item: string; qty: number; row: number }[] = [
  { date: "2026-11-12", item: "일반용기(백색1.7G)-B형", qty: 60000, row: 1 },
  { date: "2026-11-12", item: "일반용기(백색1.7G)-C형", qty: 10000, row: 2 },
  { date: "2026-11-12", item: "밀대(백색 1.7G)-B형", qty: 70000, row: 3 },
  { date: "2026-11-12", item: "가스켓 1.7G", qty: 70000, row: 4 },
  { date: "2026-11-12", item: "팁캡(공용)", qty: 70000, row: 5 },
  { date: "2026-11-13", item: "일반용기(백색1.7G)-B형", qty: 20000, row: 6 },
  { date: "2026-11-13", item: "일반용기(핑크1.7G)-B형", qty: 200000, row: 7 },
  { date: "2026-11-13", item: "밀대(백색 1.7G)-A형", qty: 20000, row: 8 },
  { date: "2026-11-13", item: "밀대(백색 1.7G)-B형", qty: 200000, row: 9 },
  { date: "2026-11-13", item: "가스켓 1.7G", qty: 220000, row: 10 },
  { date: "2026-11-13", item: "팁캡(공용)", qty: 220000, row: 11 },
  { date: "2026-11-17", item: "일반용기(백색1.7G)-C형", qty: 48000, row: 12 },
  { date: "2026-11-17", item: "밀대(백색 1.7G)-A형", qty: 20000, row: 13 },
  { date: "2026-11-17", item: "가스켓 1.7G", qty: 100000, row: 14 },
  { date: "2026-11-17", item: "팁캡(공용)", qty: 100000, row: 15 },
  { date: "2026-11-20", item: "일반용기(백색1.7G)-B형", qty: 96000, row: 16 },
  { date: "2026-11-20", item: "밀대(백색 1.7G)-B형", qty: 96000, row: 17 },
  { date: "2026-11-20", item: "가스켓 1.7G", qty: 100000, row: 18 },
  { date: "2026-11-20", item: "팁캡(공용)", qty: 100000, row: 19 },
  { date: "2026-11-24", item: "일반용기(백색1.7G)-B형", qty: 96000, row: 20 },
  { date: "2026-11-24", item: "밀대(백색 1.7G)-B형", qty: 96000, row: 21 },
  { date: "2026-11-24", item: "가스켓 1.7G", qty: 120000, row: 22 },
  { date: "2026-11-24", item: "팁캡(공용)", qty: 120000, row: 23 },
  { date: "2026-11-27", item: "밀대(백색 1.7G)-B형", qty: 96000, row: 24 },
  { date: "2026-11-27", item: "가스켓 1.7G", qty: 100000, row: 25 },
  { date: "2026-11-27", item: "팁캡(공용)", qty: 100000, row: 26 },
  { date: "2026-11-30", item: "일반용기(백색1.7G)-B형", qty: 96000, row: 27 },
  { date: "2026-11-30", item: "일반용기(핑크1.7G)-B형", qty: 265000, row: 28 },
  { date: "2026-11-30", item: "일반용기(핑크1.7G)-C형", qty: 75000, row: 29 },
  { date: "2026-11-30", item: "밀대(핑크 1.7G)-A형", qty: 340000, row: 30 },
  { date: "2026-11-30", item: "밀대(핑크 1.7G)-B형", qty: 96000, row: 31 },
  { date: "2026-11-30", item: "가스켓 1.7G", qty: 440000, row: 32 },
  { date: "2026-11-30", item: "팁캡(공용)", qty: 440000, row: 33 },
];

async function main() {
  const fixturesDir = path.resolve(process.cwd(), "fixtures/2026-11");
  const period = await createOrGetClosingPeriod("2026-11");

  const internalRes = await ingestInternalPurchaseExcel({
    periodId: period.id,
    fileName: "internal-list-2026-11.xlsx",
    buffer: fs.readFileSync(path.join(fixturesDir, "internal-list-2026-11.xlsx")),
  });

  const ecountRes = await ingestEcountPurchaseReport({
    periodId: period.id,
    fileName: "ecount-purchase-2026-11.xlsx",
    buffer: fs.readFileSync(path.join(fixturesDir, "ecount-purchase-2026-11.xlsx")),
  });

  const hometaxRes = await ingestHometaxPurchaseExcel({
    periodId: period.id,
    fileName: "hometax-purchase-2026-11.xlsx",
    buffer: fs.readFileSync(path.join(fixturesDir, "hometax-purchase-2026-11.xlsx")),
  });

  // Record November documented non-purchase exclusions row-by-row (1 비타네이쳐 + 33 씨엔엠테크)
  await recordExclusionLogs(
    period.id,
    [
      {
        sourceType: "statement",
        vendorName: "비타네이쳐",
        itemName: "히카리 하나미수이 비타세럼 15ml",
        quantity: 3072,
        supplyAmount: 6_291_456n,
        reasonCode: "DUPLICATE_PRINT",
        reasonText: "중복 인쇄 1회 제외",
        evidenceNote: "비타네이쳐 마감내역서 p.1 상하 2부 동일 일련번호(2026/11/23-1)",
        sourceRef: "명세_2026-11_비타네이쳐.pdf#p1-row2",
      },
    ],
    "statement"
  );

  const cnmLogs: ExclusionLogInput[] = CNM_33_FREE_MOVEMENTS.map((m) => ({
    sourceType: "closing",
    vendorName: "씨엔엠테크",
    itemName: m.item,
    quantity: m.qty,
    supplyAmount: 0n,
    reasonCode: "FREE_COMPONENT_MOVEMENT",
    reasonText: "무상 수불 · 매입 제외",
    evidenceNote: `${m.date} 씨엔엠테크 11월 마감표 부품 수불 — 유상 완제품(백색/핑크)만 계상`,
    sourceRef: `마감_2026-11_씨엔엠테크.pdf#p1-row${m.row}`,
  }));
  await recordExclusionLogs(period.id, cnmLogs, "closing");

  const summary = await runPeriodReconciliation(period.id);
  const detail = await getClosingPeriodDetail(period.id);
  const draft = await exportPeriodDraftExcel(period.id);

  const paidCount = detail!.internalLines.filter((l) => l.paymentType === "PAID").length;
  const freeCount = detail!.internalLines.filter((l) => l.paymentType === "FREE").length;
  const errors = summary.exceptions.filter((e) => e.severity === "ERROR");
  const warnings = summary.exceptions.filter((e) => e.severity === "WARNING");
  const infos = summary.exceptions.filter((e) => e.severity === "INFO");

  console.log("=== PostgreSQL E2E Verification (2026-11, Slice 1 Enhanced) ===");
  console.log(
    `Ingested: internal=${internalRes.rowCount} (PAID=${paidCount}, FREE=${freeCount}, unmapped=${internalRes.unmappedCount}), ecount=${ecountRes.rowCount}, hometax=${hometaxRes.rowCount}`
  );
  console.log(
    `Reconciled: vendors=${summary.vendorCount}, matched=${summary.matchedCount}, ERROR=${errors.length}, WARNING=${warnings.length}, INFO=${infos.length}`
  );
  console.log(
    `Exclusion Audit Logs: ${detail!.exclusionLogs.length} entries (FREE pads=6, duplicate print=1, CNM component movements=33)`
  );
  console.log(
    `Totals (KRW): supply=${summary.hometaxSupplyTotal.toLocaleString()}, vat=${summary.hometaxVatTotal.toLocaleString()}, grandTotal=${summary.hometaxGrandTotal.toLocaleString()}`
  );
  console.log(`Draft Excel generated: ${draft.fileName} (${draft.buffer.length} bytes)`);

  if (paidCount !== 47 || freeCount !== 6) {
    throw new Error(`Item 1 failed: expected 47 PAID + 6 FREE, got ${paidCount}/${freeCount}`);
  }
  if (detail!.exclusionLogs.length !== 40) {
    throw new Error(`Expected 40 individual exclusion audit logs (6+1+33), got ${detail!.exclusionLogs.length}`);
  }
  if (internalRes.unmappedCount !== 0) {
    throw new Error(`Item 2 failed: expected 0 unmapped items, got ${internalRes.unmappedCount}`);
  }
  if (summary.vendorCount !== 10 || summary.matchedCount !== 10 || errors.length !== 0 || warnings.length !== 0) {
    throw new Error("Item 3/Reconciliation failed: unexpected error/warning");
  }
  if (infos.length !== 3) {
    throw new Error(`Item 4 failed: expected 3 INFO legacy address notices, got ${infos.length}`);
  }
  if (summary.hometaxGrandTotal !== 138_955_482n) {
    throw new Error(`Fitness check failed: expected 138,955,482 got ${summary.hometaxGrandTotal}`);
  }
  console.log("ALL SLICE-1 FITNESS + 40 EXCLUSION LOGS CHECKS PASSED!");
}

main()
  .catch((err) => {
    console.error("[verify-e2e-db] FAILED:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
