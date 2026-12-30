---
name: erp-schema-safe-push
description: >-
  Safely inspects, dry-runs, applies, and verifies Prisma schema changes against
  the Wettrust SCM operational PostgreSQL database (wettrust_buzaze) on Windows
  PowerShell 5.1. Use whenever pulling schema changes, merging a PR that modifies
  prisma/schema.prisma, or before running prisma db push / prisma generate.
---

# Wettrust ERP Schema Safe Push

Use this runbook before applying any `prisma/schema.prisma` change to the local
operational database (`postgresql://postgres:postgres@localhost:5433/wettrust_buzaze`).

## Safety Rules

- Never run `prisma db push --force-reset` or `--accept-data-loss` on `wettrust_buzaze`.
- Never use `&&` or `||` in Windows PowerShell 5.1; use `;` and check `$LASTEXITCODE`.
- If the dry-run SQL diff contains any `DROP TABLE`, `DROP COLUMN`, destructive
  `ALTER COLUMN`, or new `UNIQUE` index on an already-populated table, **stop and
  report the exact SQL to the user** before applying.

## Steps

1. **Check Windows Prisma DLL locks and dependencies**
   Confirm no `next dev` process is holding `node_modules/.prisma/client` open:
   ```powershell
   Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
     Where-Object { $_.CommandLine -match 'next' } |
     Select-Object ProcessId, CommandLine
   ```
   If `next dev` is running, stop it first. If `package.json` added dependencies,
   verify they exist in `node_modules` (or run `npm install`).

2. **Run read-only SQL diff dry-run against the operational DB**
   ```powershell
   npx prisma migrate diff --from-schema-datasource prisma/schema.prisma --to-schema-datamodel prisma/schema.prisma --script
   ```
   Inspect every statement:
   - Purely additive (`CREATE TABLE`, `CREATE INDEX`, nullable/defaulted `ADD COLUMN`,
     `ADD VALUE` on enums): safe to proceed.
   - Any `DROP`, type narrowing, or non-null column without default: stop and get user confirmation.

3. **Apply schema and regenerate Prisma Client**
   ```powershell
   npx prisma db push --skip-generate; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npx prisma generate
   ```
   If M7 triggers/partial unique indexes were added or modified in `prisma/sql/m7_constraints.sql`,
   verify them against an isolated schema before applying to `wettrust_buzaze`.

4. **Verify operational DB health (read-only)**
   Verify key endpoints respond `200 OK` without mutating operational data:
   - `GET /api/m7/customer-orders`
   - `GET /api/m7/intake-queue`
   - `GET /api/m7/monthly-orders?month=unassigned`
   - `GET /api/closing/periods`
   Report the exact schema changes applied, row counts observed, and confirm zero
   unintended writes occurred.
