---
name: erp-real-fixture-check
description: >-
  Validates real Wettrust operational Excel and PDF files (monthly customer order
  ledgers, vendor statements, Hometax invoices, monthly stock reports, buyer PO PDFs)
  in read-only preview mode or isolated temporary PostgreSQL schemas before importing
  into the operational database. Use when the user asks to verify, preview, or
  reconcile real business files.
---

# Wettrust ERP Real-File Verification

Use this runbook whenever verifying real operational files (`.xlsx`, `.pdf`, `.eml`)
against the SCM parsers and reconciliation engines.

## Core Invariants

- **Zero operational DB pollution**: Always use read-only preview endpoints
  (`action=preview`) or isolated temporary schemas (`tests/support/temp-schema.ts`)
  against `wettrust_test_nov2026`. Never write test rows to `wettrust_buzaze`.
- **Unit safety**: Never auto-convert `PCS` (낱개) or unlabeled quantities into `EA`
  (단상자), and never auto-convert ledger `개` to order `EA`.
- **Exact reconciliation**: Report row counts, included/excluded quantities,
  original-vs-parsed difference (must be `0`), and grouped subtotals in a Markdown table.

## Procedures by File Type

### 1. Monthly Customer Order Ledger (`수주관리대장.xlsx`)
- Call `POST /api/m7/monthly-orders` with `FormData` (`month=YYYY-MM`, `action=preview`, `file`).
- Verify:
  - `errors` is empty (`0건`)
  - `summary.difference === 0` (`includedQty === expectedQty`)
  - Regional breakdown (`국내`, `일본`, `베트남`, `중국`) matches spec (`docs/specs/m7-monthly-orders.md`)
  - Operational DB `MonthlyOrderRow` and `MonthlyOrderSource` counts are unchanged after preview.
- For full DB lifecycle verification (import → export → close/reopen), run in an isolated temp schema:
  ```powershell
  $env:DATABASE_URL="postgresql://postgres:postgres@localhost:5433/wettrust_test_nov2026";
  $env:MONTHLY_ORDER_LEDGER_PATH="<absolute-xlsx-path>";
  npx vitest run tests/m7-monthly-orders.test.ts tests/m7/db/monthly-orders.test.ts
  ```

### 2. Vendor Statements & Closing Files (거래명세서 · 홈택스)
- Reject purchase-order list templates uploaded as vendor statements.
- Prefer explicit VAT on statements; only compute `floor(taxableSupplySum * 0.1)` per vendor
  when VAT is blank (distinguish explicit `0` zero-rated vs blank).
- Confirm `TWO_WAY` reconciliation stability regardless of reference `EcountPurchaseLine` rows,
  and verify `PAID` vs `FREE` exclusion totals match the reference sheet.

### 3. Monthly Stock Reports (제조소 월말 재고표 · ECOUNT 재고현황)
- Verify multi-sheet aggregation (`제품(포장실)` + `제품(창고)`) and `EA ↔ PCS` conversion.
- Confirm `W-SJ` / `W-NN` / `W-DIA` warehouse code mapping and unusable/hold stock exclusion.

### 4. Buyer Purchase Order PDFs & EMLs
- Verify coordinate-based (`xCenter`) table extraction without column shift or premature
  termination at per-page subtotals (`합계`/`소계`).
- Confirm explicit unit priority (`PCS`, `CT`, `EA`) and zero auto-order creation before MASTER review.
