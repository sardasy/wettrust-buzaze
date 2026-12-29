import { Prisma } from "@prisma/client";
import { prisma } from "../src/lib/prisma";

/**
 * 마스터 데이터(BOM · 품목 · 제조소 · 협력업체/연락처 · 공급규칙 · 회사정보)는 보존하고
 * 매입마감 · 발주 · 생산 · MRP · 물류 · 주문 접수 · WP-07 · WP-08A · WP-09 전체 거래 데이터를 지운다.
 * 자동 테스트가 마스터에 남긴 품목·협력업체(E2E…, …AUDIT숫자, 사업자번호 999…)도 함께 지운다.
 *
 * 기본은 미리보기이며 아무것도 지우지 않는다. 실제 삭제는 DB 이름을 함께 적어야 실행된다.
 *   npx tsx scripts/reset-transactional-data.ts
 *   npx tsx scripts/reset-transactional-data.ts --delete=wettrust_buzaze
 */
const TABLES = [
  // WP-09 2차 (식약처 보고 · 실제 회수 · 품질사건 이력)
  "MfdsSubmissionRecord", "MfdsReportSnapshot", "MfdsReportReview",
  "ActualRecallScopeChange", "ActualRecallReceipt", "ActualRecallEvent", "ActualRecallCustomer", "ActualRecallCase", "QualityIncidentEvent",
  // WP-09 1차 (모의회수)
  "RecallTargetLine", "RecallRun",
  // WP-07 (ECOUNT 판매전표 대사)
  "EcountSalesReconLine", "EcountSalesReconBatch",
  // WP-08A (시장출하 · LOT · 출하보고)
  "ShipmentExportLine", "ShipmentExportLog", "ShipmentBatchSplitLog", "UnreleasedShipmentIncident", "ShipmentLine", "ShipmentReportBatch",
  "ReleaseNotice", "ReleaseDecision", "LotEvidence", "Lot",
  // 직납·직출하 물류 · 품질수신 · 재고 자료
  "QualityInspectionRecord", "MonthlyStockReconLine", "MonthlyStockReconBatch", "WarehouseTransfer", "MonthlyStockReturn",
  "StockSnapshotRow", "StockSnapshotImport", "MonthlyReviewItem", "MonthlyReview",
  // 주문 접수 (메일함 설정과 수집 위치는 보존)
  "OrderIntakeQueueItem", "CustomerOrderEditLog", "CustomerOrderLine", "CustomerOrder", "OrderIntakeDocument",
  "MailCollectorMessage", "MailCollectorRun",
  // M7 생산발주 · MRP · 사급 차감
  "SuggestionAdoption", "MrpRunLine", "MrpRun", "ReconciliationIssue", "ConsumptionPosting", "EcountExportBatch",
  "ProductionCompletion", "RequirementLine", "RequirementSnapshot", "ProductionOrderLine", "ProductionOrder",
  // 매입마감 · 부자재 발주 · 거래명세서
  "Allocation", "StatementLine", "VendorStatement", "EcountUploadBatch", "ClosingConfirmationLine", "ClosingConfirmation",
  "Receipt", "PurchaseOrderLine", "PurchaseOrder", "PurchaseExclusionLog", "ReconciliationException", "ReconciliationResult",
  "HometaxInvoice", "EcountPurchaseLine", "InternalPurchaseLine", "ClosingPeriod",
] as const;

const MASTERS = ["Manufacturer", "Vendor", "Item", "UnitConversion", "BomVersion", "BomLine", "SupplyRuleSet", "SupplyRule", "ApproverAssignment", "MailCollectorMailbox"] as const;

const TEST_NAME = /^E2E|AUDIT\d{3,}$/;

type Db = Prisma.TransactionClient;

const count = async (db: Db, table: string) =>
  Number((await db.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "${table}"`))[0].n);

async function testMasters(db: Db) {
  const vendors = (await db.vendor.findMany({ select: { id: true, name: true, businessRegNoDigits: true } }))
    .filter((v) => TEST_NAME.test(v.name) || v.businessRegNoDigits.startsWith("999"));
  const used = new Set((await db.bomLine.findMany({ select: { materialItemId: true }, distinct: ["materialItemId"] })).map((l) => l.materialItemId));
  const finished = new Set((await db.bomVersion.findMany({ select: { finishedItemId: true }, distinct: ["finishedItemId"] })).map((b) => b.finishedItemId));
  const items = (await db.item.findMany({ select: { id: true, ecountCode: true, name: true } }))
    .filter((i) => TEST_NAME.test(i.ecountCode ?? "") && !used.has(i.ecountCode!) && !finished.has(i.ecountCode!));
  return { vendors, items };
}

async function main() {
  const confirmed = process.argv.find((a) => a.startsWith("--delete="))?.slice("--delete=".length);
  const [{ name: dbName }] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database()::text AS name`;
  if (confirmed !== undefined && confirmed !== dbName) {
    throw new Error(`연결된 DB는 "${dbName}"인데 "${confirmed}"을(를) 지정했습니다. 아무것도 지우지 않았습니다.`);
  }

  const before: Record<string, number> = {};
  for (const t of TABLES) before[t] = await count(prisma, t);
  const masters: Record<string, number> = {};
  for (const t of MASTERS) masters[t] = await count(prisma, t);
  const found = await testMasters(prisma);

  console.log(`[reset] 연결된 DB: ${dbName}`);
  console.log("[reset] 지울 거래 데이터(행 수):", Object.fromEntries(Object.entries(before).filter(([, n]) => n > 0)));
  console.log("[reset] 지울 테스트 협력업체:", found.vendors.map((v) => v.name));
  console.log("[reset] 지울 테스트 품목:", found.items.map((i) => `${i.ecountCode} ${i.name}`));
  console.log("[reset] 보존할 마스터(테스트 품목·업체 포함 현재 행 수):", masters);
  if (confirmed === undefined) {
    console.log(`[reset] 미리보기입니다. 아무것도 지우지 않았습니다. 지우려면 --delete=${dbName} 을 붙여 실행하세요.`);
    return;
  }

  await prisma.$transaction(async (tx) => {
    // CASCADE를 쓰지 않습니다. 목록에 없는 테이블이 거래를 참조하면 조용히 지우지 않고 전체를 취소합니다.
    await tx.$executeRawUnsafe(`TRUNCATE TABLE ${TABLES.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY`);
    await tx.stockSnapshotImport.create({
      data: { fileSha256: "M7-INITIAL-EMPTY-STOCK-SNAPSHOT", asOf: new Date("1970-01-01T00:00:00.000Z"), importedBy: "master-demo" },
    });
    const conversions = await tx.unitConversion.deleteMany({ where: { itemId: { in: found.items.map((i) => i.id) } } });
    await tx.item.deleteMany({ where: { id: { in: found.items.map((i) => i.id) } } });
    await tx.vendor.deleteMany({ where: { id: { in: found.vendors.map((v) => v.id) } } });

    const expected: Record<string, number> = { ...masters, Item: masters.Item - found.items.length, Vendor: masters.Vendor - found.vendors.length, UnitConversion: masters.UnitConversion - conversions.count };
    for (const t of MASTERS) {
      const n = await count(tx, t);
      if (n !== expected[t]) throw new Error(`마스터 ${t}가 예상 ${expected[t]}행이 아니라 ${n}행이라 전체를 취소했습니다.`);
    }
    console.log("[reset] 남은 마스터:", expected);
  }, { timeout: 60_000 });
  console.log("[reset] 완료");
}

main()
  .catch((err) => {
    console.error("[reset] 실패 — 변경 사항은 취소되었습니다:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
