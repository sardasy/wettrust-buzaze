#!/bin/sh
set -e

echo "[wettrust] Applying Prisma schema to PostgreSQL..."
npx prisma db push --skip-generate --accept-data-loss=false

echo "[wettrust] Applying M7 PostgreSQL triggers and constraints..."
npx tsx scripts/apply-m7-constraints.ts

echo "[wettrust] Starting Wettrust SCM Next.js server on port ${PORT:-3000}..."
exec node server.js
