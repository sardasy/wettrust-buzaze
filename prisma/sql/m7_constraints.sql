-- M7-1·M7-2 DB 제약. Prisma 스키마로 표현할 수 없는 부분입니다.
-- 사용자 프로젝트에서는 `prisma migrate dev --create-only`로 만든 마이그레이션 SQL 끝에 이 내용을 붙입니다.

-- ── M7-1 (설계 그대로) ─────────────────────────────────────
-- FF-03: 완제품당 적용 중 버전 1개, 진행 중(초안·적용 대기) 버전 1개
CREATE UNIQUE INDEX bom_one_effective ON "BomVersion"("finishedItemId") WHERE status = 'EFFECTIVE';
CREATE UNIQUE INDEX bom_one_pending ON "BomVersion"("finishedItemId") WHERE status IN ('DRAFT', 'APPROVED');

-- FF-01: 승인 뒤 BOM 줄 변경 금지
CREATE FUNCTION bom_line_lock() RETURNS trigger AS $$
BEGIN
  IF (SELECT status FROM "BomVersion" WHERE id = COALESCE(NEW."versionId", OLD."versionId")) <> 'DRAFT' THEN
    RAISE EXCEPTION 'BOM line is locked after approval';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$ LANGUAGE plpgsql;
CREATE TRIGGER bom_line_lock BEFORE INSERT OR UPDATE OR DELETE ON "BomLine"
  FOR EACH ROW EXECUTE FUNCTION bom_line_lock();

-- ── M7-2 ───────────────────────────────────────────────────
-- 라인당 ACTIVE 스냅숏은 하나
CREATE UNIQUE INDEX snapshot_one_active ON "RequirementSnapshot"("poLineId") WHERE status = 'ACTIVE';

-- FF-13: 확정 이후 상태의 라인은 ACTIVE 스냅숏이 정확히 하나 있어야 함(커밋 때 검사하는 지연 제약 트리거)
CREATE FUNCTION prod_line_requires_snapshot() RETURNS trigger AS $$
DECLARE
  line_id text;
  line_status "ProdLineStatus";
BEGIN
  IF TG_TABLE_NAME = 'ProductionOrderLine' THEN
    line_id := NEW.id;
  ELSE
    line_id := COALESCE(NEW."poLineId", OLD."poLineId");
  END IF;
  SELECT status INTO line_status FROM "ProductionOrderLine" WHERE id = line_id;
  IF line_status IN ('CONFIRMED', 'IN_PRODUCTION', 'COMPLETED', 'CLOSED_SHORT')
     AND (SELECT count(*) FROM "RequirementSnapshot" WHERE "poLineId" = line_id AND status = 'ACTIVE') <> 1 THEN
    RAISE EXCEPTION 'production order line % requires exactly one ACTIVE requirement snapshot', line_id;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER prod_line_requires_snapshot AFTER INSERT OR UPDATE OF status ON "ProductionOrderLine"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION prod_line_requires_snapshot();
CREATE CONSTRAINT TRIGGER snapshot_keeps_line_valid AFTER UPDATE OR DELETE ON "RequirementSnapshot"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION prod_line_requires_snapshot();

-- 스냅숏 내용 변경 금지: 상태(ACTIVE→SUPERSEDED)만 바꿀 수 있음
CREATE FUNCTION snapshot_immutable() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'requirement snapshot is append-only'; END IF;
  IF (to_jsonb(NEW) - 'status') <> (to_jsonb(OLD) - 'status') OR NOT (OLD.status = 'ACTIVE' AND NEW.status = 'SUPERSEDED') THEN
    RAISE EXCEPTION 'requirement snapshot is append-only (only ACTIVE -> SUPERSEDED allowed)';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER snapshot_immutable BEFORE UPDATE OR DELETE ON "RequirementSnapshot"
  FOR EACH ROW EXECUTE FUNCTION snapshot_immutable();

-- FF-24: 완료·소요 줄은 append-only, 전기는 status·exportBatchId만 바꿀 수 있음(A29)
CREATE FUNCTION append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER completion_append_only BEFORE UPDATE OR DELETE ON "ProductionCompletion"
  FOR EACH ROW EXECUTE FUNCTION append_only();
CREATE TRIGGER requirement_line_lock BEFORE UPDATE OR DELETE ON "RequirementLine"
  FOR EACH ROW EXECUTE FUNCTION append_only();

CREATE FUNCTION posting_append_only() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ConsumptionPosting is append-only'; END IF;
  IF (to_jsonb(NEW) - 'status' - 'exportBatchId') <> (to_jsonb(OLD) - 'status' - 'exportBatchId') THEN
    RAISE EXCEPTION 'ConsumptionPosting is append-only (only status and exportBatchId may change)';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER posting_append_only BEFORE UPDATE OR DELETE ON "ConsumptionPosting"
  FOR EACH ROW EXECUTE FUNCTION posting_append_only();

-- 완료 수량 범위(A15): 누적 0 이상. 110% 상한은 라인 수량이 필요해 서비스에서 검사
ALTER TABLE "ProductionCompletion" ADD CONSTRAINT completion_cumulative_nonneg CHECK ("cumulativeQty" >= 0);
ALTER TABLE "ProductionCompletion" ADD CONSTRAINT completion_qty_nonzero CHECK (qty <> 0);

-- ── WP-08A 시장출하 판정·증빙·내보내기·분리 이력 불변성 (M-2, AC-10) ──
DO $$
BEGIN
  IF to_regclass('"ReleaseDecision"') IS NOT NULL THEN
    CREATE TRIGGER release_decision_append_only BEFORE UPDATE OR DELETE ON "ReleaseDecision"
      FOR EACH ROW EXECUTE FUNCTION append_only();
  END IF;
  IF to_regclass('"LotEvidence"') IS NOT NULL THEN
    CREATE TRIGGER lot_evidence_append_only BEFORE UPDATE OR DELETE ON "LotEvidence"
      FOR EACH ROW EXECUTE FUNCTION append_only();
  END IF;
  IF to_regclass('"ShipmentExportLog"') IS NOT NULL THEN
    CREATE TRIGGER shipment_export_log_append_only BEFORE UPDATE OR DELETE ON "ShipmentExportLog"
      FOR EACH ROW EXECUTE FUNCTION append_only();
  END IF;
  IF to_regclass('"ShipmentExportLine"') IS NOT NULL THEN
    CREATE TRIGGER shipment_export_line_append_only BEFORE UPDATE OR DELETE ON "ShipmentExportLine"
      FOR EACH ROW EXECUTE FUNCTION append_only();
  END IF;
  IF to_regclass('"ShipmentBatchSplitLog"') IS NOT NULL THEN
    CREATE TRIGGER shipment_batch_split_log_append_only BEFORE UPDATE OR DELETE ON "ShipmentBatchSplitLog"
      FOR EACH ROW EXECUTE FUNCTION append_only();
  END IF;
  -- WP-09: 모의회수·실제회수 결과 불변성 (재계산 시 새 실행으로 기록)
  IF to_regclass('"RecallRun"') IS NOT NULL THEN
    CREATE TRIGGER recall_run_append_only BEFORE UPDATE OR DELETE ON "RecallRun"
      FOR EACH ROW EXECUTE FUNCTION append_only();
  END IF;
  IF to_regclass('"RecallTargetLine"') IS NOT NULL THEN
    CREATE TRIGGER recall_target_line_append_only BEFORE UPDATE OR DELETE ON "RecallTargetLine"
      FOR EACH ROW EXECUTE FUNCTION append_only();
  END IF;
  -- WP-09 2차: 품질사건 이력 · 실제 회수 이력/입고/범위변경 · 식약처 보고 검토/확정본/제출 증빙 불변성
  IF to_regclass('"QualityIncidentEvent"') IS NOT NULL THEN
    CREATE TRIGGER quality_incident_event_append_only BEFORE UPDATE OR DELETE ON "QualityIncidentEvent"
      FOR EACH ROW EXECUTE FUNCTION append_only();
  END IF;
  IF to_regclass('"ActualRecallEvent"') IS NOT NULL THEN
    CREATE TRIGGER actual_recall_event_append_only BEFORE UPDATE OR DELETE ON "ActualRecallEvent"
      FOR EACH ROW EXECUTE FUNCTION append_only();
  END IF;
  IF to_regclass('"ActualRecallReceipt"') IS NOT NULL THEN
    CREATE TRIGGER actual_recall_receipt_append_only BEFORE UPDATE OR DELETE ON "ActualRecallReceipt"
      FOR EACH ROW EXECUTE FUNCTION append_only();
  END IF;
  IF to_regclass('"ActualRecallScopeChange"') IS NOT NULL THEN
    CREATE TRIGGER actual_recall_scope_change_append_only BEFORE UPDATE OR DELETE ON "ActualRecallScopeChange"
      FOR EACH ROW EXECUTE FUNCTION append_only();
  END IF;
  IF to_regclass('"MfdsReportReview"') IS NOT NULL THEN
    CREATE TRIGGER mfds_report_review_append_only BEFORE UPDATE OR DELETE ON "MfdsReportReview"
      FOR EACH ROW EXECUTE FUNCTION append_only();
  END IF;
  IF to_regclass('"MfdsReportSnapshot"') IS NOT NULL THEN
    CREATE TRIGGER mfds_report_snapshot_append_only BEFORE UPDATE OR DELETE ON "MfdsReportSnapshot"
      FOR EACH ROW EXECUTE FUNCTION append_only();
  END IF;
  IF to_regclass('"MfdsSubmissionRecord"') IS NOT NULL THEN
    CREATE TRIGGER mfds_submission_record_append_only BEFORE UPDATE OR DELETE ON "MfdsSubmissionRecord"
      FOR EACH ROW EXECUTE FUNCTION append_only();
  END IF;
END $$;
