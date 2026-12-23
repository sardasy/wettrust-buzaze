import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

/**
 * Applies prisma/sql/m7_constraints.sql idempotently onto the target PostgreSQL schema (`public`).
 * Safe to re-run after `prisma db push`.
 */
async function main() {
  const dbUrl =
    process.env.DATABASE_URL ??
    "postgresql://postgres:postgres@localhost:5433/wettrust_buzaze";

  const client = new pg.Client({ connectionString: dbUrl });
  await client.connect();

  try {
    await client.query("BEGIN");

    // Drop existing M7 triggers/functions/indexes/checks cleanly so re-applying is 100% idempotent
    await client.query(`
      DROP INDEX IF EXISTS bom_one_effective;
      DROP INDEX IF EXISTS bom_one_pending;
      DROP INDEX IF EXISTS snapshot_one_active;

      DROP TRIGGER IF EXISTS bom_line_lock ON "BomLine";
      DROP FUNCTION IF EXISTS bom_line_lock();

      DROP TRIGGER IF EXISTS prod_line_requires_snapshot ON "ProductionOrderLine";
      DROP TRIGGER IF EXISTS snapshot_keeps_line_valid ON "RequirementSnapshot";
      DROP FUNCTION IF EXISTS prod_line_requires_snapshot();

      DROP TRIGGER IF EXISTS snapshot_immutable ON "RequirementSnapshot";
      DROP FUNCTION IF EXISTS snapshot_immutable();

      DROP TRIGGER IF EXISTS completion_append_only ON "ProductionCompletion";
      DROP TRIGGER IF EXISTS requirement_line_lock ON "RequirementLine";
      DROP TRIGGER IF EXISTS release_decision_append_only ON "ReleaseDecision";
      DROP TRIGGER IF EXISTS lot_evidence_append_only ON "LotEvidence";
      DROP TRIGGER IF EXISTS shipment_export_log_append_only ON "ShipmentExportLog";
      DROP TRIGGER IF EXISTS shipment_export_line_append_only ON "ShipmentExportLine";
      DROP TRIGGER IF EXISTS shipment_batch_split_log_append_only ON "ShipmentBatchSplitLog";
      DROP TRIGGER IF EXISTS recall_run_append_only ON "RecallRun";
      DROP TRIGGER IF EXISTS recall_target_line_append_only ON "RecallTargetLine";
      DROP TRIGGER IF EXISTS quality_incident_event_append_only ON "QualityIncidentEvent";
      DROP TRIGGER IF EXISTS actual_recall_event_append_only ON "ActualRecallEvent";
      DROP TRIGGER IF EXISTS actual_recall_receipt_append_only ON "ActualRecallReceipt";
      DROP TRIGGER IF EXISTS actual_recall_scope_change_append_only ON "ActualRecallScopeChange";
      DROP TRIGGER IF EXISTS mfds_report_review_append_only ON "MfdsReportReview";
      DROP TRIGGER IF EXISTS mfds_report_snapshot_append_only ON "MfdsReportSnapshot";
      DROP TRIGGER IF EXISTS mfds_submission_record_append_only ON "MfdsSubmissionRecord";
      DROP FUNCTION IF EXISTS append_only();

      DROP TRIGGER IF EXISTS posting_append_only ON "ConsumptionPosting";
      DROP FUNCTION IF EXISTS posting_append_only();

      ALTER TABLE "ProductionCompletion" DROP CONSTRAINT IF EXISTS completion_cumulative_nonneg;
      ALTER TABLE "ProductionCompletion" DROP CONSTRAINT IF EXISTS completion_qty_nonzero;
    `);

    const constraintsSql = readFileSync(
      join(process.cwd(), "prisma", "sql", "m7_constraints.sql"),
      "utf8"
    );
    await client.query(constraintsSql);

    await client.query("COMMIT");

    const { rows: triggers } = await client.query(`
      SELECT tgname, tgrelid::regclass::text AS table_name
      FROM pg_trigger
      WHERE NOT tgisinternal
        AND tgname IN (
          'bom_line_lock',
          'prod_line_requires_snapshot',
          'snapshot_keeps_line_valid',
          'snapshot_immutable',
          'completion_append_only',
          'requirement_line_lock',
          'posting_append_only',
          'release_decision_append_only',
          'lot_evidence_append_only',
          'shipment_export_log_append_only',
          'shipment_export_line_append_only',
          'shipment_batch_split_log_append_only',
          'recall_run_append_only',
          'recall_target_line_append_only',
          'quality_incident_event_append_only',
          'actual_recall_event_append_only',
          'actual_recall_receipt_append_only',
          'actual_recall_scope_change_append_only',
          'mfds_report_review_append_only',
          'mfds_report_snapshot_append_only',
          'mfds_submission_record_append_only'
        )
      ORDER BY tgname;
    `);

    const { rows: indexes } = await client.query(`
      SELECT indexname, tablename
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND indexname IN ('bom_one_effective', 'bom_one_pending', 'snapshot_one_active')
      ORDER BY indexname;
    `);

    console.log(
      `[m7-constraints] Applied cleanly to public schema: ${triggers.length} triggers, ${indexes.length} partial unique indexes.`
    );
    if (triggers.length !== 21 || indexes.length !== 3) {
      throw new Error(
        `Expected 21 triggers and 3 partial unique indexes, got ${triggers.length} / ${indexes.length}`
      );
    }
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error("[m7-constraints] FAILED:", err);
  process.exit(1);
});
