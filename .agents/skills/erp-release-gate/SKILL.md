---
name: erp-release-gate
description: >-
  Runs the full Wettrust SCM pre-commit and pre-release verification gate: PostgreSQL
  readiness, TypeScript typecheck, dependency-cruiser boundary check, full Vitest suite,
  concurrency repeatability checks, Next.js production build, and git hygiene audit.
  Use before committing, merging PRs, or releasing changes in wettrust-buzaze.
---

# Wettrust ERP Release Gate

Run this checklist before committing, pushing, or merging any non-trivial change
in `wettrust-buzaze`.

## Gate Criteria (All Must Pass)

- `tsc --noEmit`: **0 errors**
- `depcruise src --config .dependency-cruiser.cjs`: **0 violations**
- `vitest run`: **0 failed, 0 skipped**
- `next build`: **exit code 0**
- Concurrency tests: **2 consecutive passes** with zero `25P02` or race flakes
- Git staging hygiene: `.claude/`, `fixtures/test-kit-2026-11/`, `.storage/` excluded

## Steps (Windows PowerShell 5.1)

1. **Ensure local PostgreSQL is running on port 5433**
   If not running, start `npm run db:start` as a background daemon first.

2. **Run `npm run verify` against the isolated test DB target**
   ```powershell
   $env:DATABASE_URL="postgresql://postgres:postgres@localhost:5433/wettrust_test_nov2026";
   npm run verify
   ```
   This executes `require-test-db` → `tsc --noEmit` → `depcruise` → full `vitest run`.
   Fix every reported failure before continuing.

3. **Run concurrency repeatability check (2x back-to-back)**
   ```powershell
   $env:DATABASE_URL="postgresql://postgres:postgres@localhost:5433/wettrust_test_nov2026";
   npx vitest run tests/m7-order-intake-queue.test.ts tests/m7/db/order-delivery-edit.test.ts;
   if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE };
   npx vitest run tests/m7-order-intake-queue.test.ts tests/m7/db/order-delivery-edit.test.ts
   ```

4. **Run Next.js production build**
   Ensure `next dev` is not running, then execute:
   ```powershell
   npm run build
   ```

5. **Final static & git hygiene check**
   Confirm `git status --short` contains no unintended untracked artifacts (`.claude/`,
   `fixtures/test-kit-2026-11/`, `.storage/`) and verify key `AGENTS.md` invariants:
   - All non-login GET/POST routes enforce `requireSessionUser` or `requireM7User`
   - No `new Date().toISOString().slice(0, 7|10)` or `At.slice(0, 10|16)` UTC slicing in `src/`
   - No floating-point math (`Number(`, `parseFloat`, `Math.round`) in `src/modules/m7/{mrp,consumption,production-order}`
   - Inline error feedback appears directly below the triggering button/card in UI changes
