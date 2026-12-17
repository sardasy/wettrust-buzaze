/**
 * DB 제약 통과 기준(FF-01, FF-03, FF-13, FF-16, FF-24).
 * DATABASE_URL(PostgreSQL)이 있을 때만 돕니다. 실행할 때마다 새 스키마를 만들어
 * prisma/sql/m7_tables.sql + m7_constraints.sql을 적용하고, 끝나면 지웁니다.
 * SQLite 같은 대체 DB로는 돌리지 않습니다(부분 유니크 인덱스·지연 트리거가 다름).
 */
import { readFileSync } from "node:fs";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";

const DB_URL = process.env.DATABASE_URL;
const SCHEMA = `m7_ff_${process.pid}`;
const sql = (f: string) => readFileSync(new URL(`../../../prisma/sql/${f}`, import.meta.url), "utf8");

describe.skipIf(!DB_URL)("DB 제약 (PostgreSQL)", () => {
  let c: pg.Client;

  /** 실패를 기대하는 문장: SAVEPOINT로 감싸 트랜잭션을 살려 둡니다. */
  async function rejects(text: string, params: unknown[] = [], pattern?: RegExp) {
    await c.query("SAVEPOINT sp");
    try {
      await c.query(text, params);
    } catch (e) {
      await c.query("ROLLBACK TO SAVEPOINT sp");
      if (pattern) expect(String((e as Error).message)).toMatch(pattern);
      return;
    }
    await c.query("RELEASE SAVEPOINT sp");
    throw new Error(`거부돼야 하는데 통과함: ${text}`);
  }

  beforeAll(async () => {
    c = new pg.Client({ connectionString: DB_URL });
    await c.connect();
    await c.query(`CREATE SCHEMA ${SCHEMA}`);
    await c.query(`SET search_path TO ${SCHEMA}`);
    await c.query(sql("m7_tables.sql").replace('CREATE SCHEMA IF NOT EXISTS "public";', ""));
    await c.query(sql("m7_constraints.sql"));
    // 공통 기준 데이터
    await c.query(`INSERT INTO "ItemMasterImport"(id,"fileName","fileSha256","rowCount","importedBy") VALUES ('imp1','e.xlsx','sha-imp',2,'u')`);
    await c.query(`INSERT INTO "Item"(id,"ecountCode",kind,category,name,"importId","updatedAt") VALUES
      ('fg1','MJPI000301C1','FINISHED','완제품','FG','imp1',now()),
      ('m1','WT0001','MATERIAL','부자재','M','imp1',now())`);
    await c.query(`INSERT INTO "BomUploadBatch"(id,"fileName","fileSha256","fileBlobKey","templateVersion",status,header,"uploadedBy")
      VALUES ('b1','v2.xlsx','sha-b1','k','v2','VALIDATED','{}','u')`);
    await c.query(`INSERT INTO "Manufacturer"(id,code,name,kind,"ecountWarehouseCode") VALUES ('mf1','M-DIA','제조사','CONTRACT','W-DIA')`);
    await c.query(`INSERT INTO "SupplyRuleSet"(id,"manufacturerId","versionNo",status,"createdBy") VALUES ('rs1','mf1',1,'EFFECTIVE','u')`);
    await c.query(`INSERT INTO "ProductionOrder"(id,"orderNo","manufacturerId","orderedOn","createdBy") VALUES ('po1','PO-1','mf1','2026-12-17','u')`);
  });

  afterAll(async () => {
    if (!c) return;
    await c.query("ROLLBACK").catch(() => {});
    await c.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await c.end();
  });

  const version = (id: string, no: number, status: string) =>
    c.query(`INSERT INTO "BomVersion"(id,"finishedItemId","versionNo",status,"baseQty","contentHash","sourceDoc","batchId","createdBy")
             VALUES ($1,'fg1',$2,$3,240,'h','v2','b1','u')`, [id, no, status]);

  it("FF-01: 승인된 버전의 BOM 줄은 INSERT/UPDATE/DELETE가 거부되고, DRAFT 줄은 바뀐다", async () => {
    await c.query("BEGIN");
    await version("v1", 1, "DRAFT");
    await c.query(`INSERT INTO "BomLine"(id,"versionId","lineNo",stage,"materialItemId","qtyPerBase",unit) VALUES ('l1','v1','1','PRIMARY','m1',240,'EA')`);
    await c.query(`UPDATE "BomLine" SET "qtyPerBase"=241 WHERE id='l1'`);
    await c.query(`UPDATE "BomVersion" SET status='APPROVED' WHERE id='v1'`);
    await rejects(`UPDATE "BomLine" SET "qtyPerBase"=999 WHERE id='l1'`, [], /locked/);
    await rejects(`DELETE FROM "BomLine" WHERE id='l1'`, [], /locked/);
    await rejects(`INSERT INTO "BomLine"(id,"versionId","lineNo",stage,"materialItemId","qtyPerBase",unit) VALUES ('l2','v1','2','PRIMARY','fg1',1,'EA')`, [], /locked/);
    await c.query("ROLLBACK");
  });

  it("FF-03: 완제품당 EFFECTIVE 1개, 진행 중(DRAFT·APPROVED) 1개만 허용", async () => {
    await c.query("BEGIN");
    await version("e1", 1, "EFFECTIVE");
    await rejects(`INSERT INTO "BomVersion"(id,"finishedItemId","versionNo",status,"baseQty","contentHash","sourceDoc","batchId","createdBy") VALUES ('e2','fg1',2,'EFFECTIVE',240,'h','v2','b1','u')`, [], /bom_one_effective/);
    await version("d1", 3, "DRAFT");
    await rejects(`INSERT INTO "BomVersion"(id,"finishedItemId","versionNo",status,"baseQty","contentHash","sourceDoc","batchId","createdBy") VALUES ('a1','fg1',4,'APPROVED',240,'h','v2','b1','u')`, [], /bom_one_pending/);
    await version("s1", 5, "SUPERSEDED"); // 지난 버전은 몇 개든 됨
    await version("s2", 6, "SUPERSEDED");
    await c.query("ROLLBACK");
  });

  async function line(id: string, lineNo: number, status = "DRAFT") {
    await c.query(`INSERT INTO "ProductionOrderLine"(id,"orderId","lineNo","finishedItemId","orderQty","dueDate",status) VALUES ($1,'po1',$2,'fg1',1000,'2027-01-31',$3)`, [id, lineNo, status]);
  }
  async function snapshot(id: string, lineId: string, status = "ACTIVE") {
    await c.query(`INSERT INTO "RequirementSnapshot"(id,"poLineId","bomVersionId","supplyRuleSetId","orderQty","baseQty","fixedBy",status) VALUES ($1,$2,'v1','rs1',1000,240,'u',$3)`, [id, lineId, status]);
  }

  it("FF-13: 스냅숏 없이 확정하면 커밋에서 거부, 스냅숏과 함께면 통과", async () => {
    await c.query("BEGIN");
    await line("pl1", 1);
    await c.query(`UPDATE "ProductionOrderLine" SET status='CONFIRMED' WHERE id='pl1'`);
    await expect(c.query("COMMIT")).rejects.toThrow(/requires exactly one ACTIVE/);

    await c.query("BEGIN");
    await line("pl1", 1);
    await snapshot("sn1", "pl1");
    await c.query(`UPDATE "ProductionOrderLine" SET status='CONFIRMED' WHERE id='pl1'`);
    await c.query("COMMIT");

    // 확정 라인의 ACTIVE 스냅숏을 새 것 없이 내리면 커밋에서 거부(재확정은 새 스냅숏과 한 트랜잭션)
    await c.query("BEGIN");
    await c.query(`UPDATE "RequirementSnapshot" SET status='SUPERSEDED' WHERE id='sn1'`);
    await expect(c.query("COMMIT")).rejects.toThrow(/requires exactly one ACTIVE/);

    await c.query("BEGIN");
    await c.query(`UPDATE "RequirementSnapshot" SET status='SUPERSEDED' WHERE id='sn1'`);
    await snapshot("sn2", "pl1");
    await c.query("COMMIT");

    // 라인당 ACTIVE 2개는 바로 거부
    await c.query("BEGIN");
    await rejects(`INSERT INTO "RequirementSnapshot"(id,"poLineId","bomVersionId","supplyRuleSetId","orderQty","baseQty","fixedBy") VALUES ('sn3','pl1','v1','rs1',1000,240,'u')`, [], /snapshot_one_active/);
    // 스냅숏 내용 변경·삭제 거부
    await rejects(`UPDATE "RequirementSnapshot" SET "orderQty"=1 WHERE id='sn2'`, [], /append-only/);
    await rejects(`DELETE FROM "RequirementSnapshot" WHERE id='sn1'`, [], /append-only/);
    await c.query("ROLLBACK");
  });

  it("FF-24: 완료·소요 줄은 append-only, 전기는 status·exportBatchId만 바뀜", async () => {
    await c.query("BEGIN");
    await c.query(`INSERT INTO "RequirementLine"(id,"snapshotId","bomLineNo","materialItemId",stage,"procurementType","bomUnit","qtyPerBase","lossRatePct","containerRule","stockUnit","conversionFactor","grossStockQty",tracked)
      VALUES ('rl1','sn2','1','m1','PRIMARY','WT_CONSIGNED','EA',240,0,'PROPORTIONAL','EA',1,1000,true)`);
    await c.query(`INSERT INTO "ProductionCompletion"(id,"poLineId",seq,qty,"cumulativeQty","completedOn","sourceKey","enteredBy") VALUES ('c1','pl1',1,600,600,'2026-12-20','k1','u')`);
    await c.query(`INSERT INTO "EcountExportBatch"(id,"fileSha256","blobKey","rowCount","createdBy") VALUES ('x1','sha-x1','k',1,'u')`);
    await c.query(`INSERT INTO "ConsumptionPosting"(id,"completionId","requirementLineId","materialItemId","manufacturerId","warehouseCode","qtyStockUnit",unit,"postedOn") VALUES ('cp1','c1','rl1','m1','mf1','W-DIA',600,'EA','2026-12-20')`);

    await rejects(`UPDATE "ProductionCompletion" SET qty=1 WHERE id='c1'`, [], /append-only/);
    await rejects(`DELETE FROM "ProductionCompletion" WHERE id='c1'`, [], /append-only/);
    await rejects(`UPDATE "RequirementLine" SET "grossStockQty"=1 WHERE id='rl1'`, [], /append-only/);
    await rejects(`DELETE FROM "RequirementLine" WHERE id='rl1'`, [], /append-only/);
    await rejects(`UPDATE "ConsumptionPosting" SET "qtyStockUnit"=1 WHERE id='cp1'`, [], /append-only/);
    await rejects(`DELETE FROM "ConsumptionPosting" WHERE id='cp1'`, [], /append-only/);
    await c.query(`UPDATE "ConsumptionPosting" SET status='EXPORTED', "exportBatchId"='x1' WHERE id='cp1'`);
    // 정정은 역분개로만: 음수 수량 행 추가는 됨, 0은 거부, 누적 음수는 거부
    await c.query(`INSERT INTO "ProductionCompletion"(id,"poLineId",seq,qty,"cumulativeQty","completedOn","sourceKey","reversalOfId","enteredBy") VALUES ('c2','pl1',2,-600,0,'2026-12-21','k2','c1','u')`);
    await rejects(`INSERT INTO "ProductionCompletion"(id,"poLineId",seq,qty,"cumulativeQty","completedOn","sourceKey","enteredBy") VALUES ('c3','pl1',3,0,0,'2026-12-21','k3','u')`, [], /completion_qty_nonzero/);
    await rejects(`INSERT INTO "ProductionCompletion"(id,"poLineId",seq,qty,"cumulativeQty","completedOn","sourceKey","enteredBy") VALUES ('c4','pl1',4,-1,-1,'2026-12-21','k4','u')`, [], /completion_cumulative_nonneg/);
    await c.query("ROLLBACK");
  });

  it("FF-16: 같은 sourceKey 완료·같은 파일 재고 스냅숏·같은 BOM 파일은 두 번 들어가지 않음", async () => {
    await c.query("BEGIN");
    await c.query(`INSERT INTO "ProductionCompletion"(id,"poLineId",seq,qty,"cumulativeQty","completedOn","sourceKey","enteredBy") VALUES ('c1','pl1',1,600,600,'2026-12-20','k1','u')`);
    await rejects(`INSERT INTO "ProductionCompletion"(id,"poLineId",seq,qty,"cumulativeQty","completedOn","sourceKey","enteredBy") VALUES ('c9','pl1',9,600,1200,'2026-12-20','k1','u')`, [], /sourceKey/);
    await c.query(`INSERT INTO "StockSnapshotImport"(id,"fileSha256","asOf","importedBy") VALUES ('s1','sha-s',now(),'u')`);
    await rejects(`INSERT INTO "StockSnapshotImport"(id,"fileSha256","asOf","importedBy") VALUES ('s2','sha-s',now(),'u')`, [], /fileSha256/);
    await rejects(`INSERT INTO "BomUploadBatch"(id,"fileName","fileSha256","fileBlobKey","templateVersion",status,header,"uploadedBy") VALUES ('b2','v2.xlsx','sha-b1','k','v2','VALIDATED','{}','u')`, [], /fileSha256/);
    await c.query("ROLLBACK");
  });
});
