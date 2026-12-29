// DB를 쓰는 테스트가 업무 데이터를 건드리지 않도록, 파일마다 임시 스키마를 만들어 쓰고 지웁니다.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import pg from "pg";

export interface TempSchema { url: string; schema: string; drop: () => Promise<void> }

/** @/lib/prisma를 import하기 전에 vi.hoisted 안에서 부르세요. DATABASE_URL이 없으면 null을 돌려줍니다. */
export async function createTempSchema(prefix: string): Promise<TempSchema | null> {
  const baseUrl = process.env.DATABASE_URL;
  if (!baseUrl) return null;
  const schema = `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const url = new URL(baseUrl);
  url.searchParams.set("schema", schema);
  const admin = new pg.Client({ connectionString: baseUrl });
  await admin.connect();
  const drop = async () => {
    try { await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await admin.end(); }
    process.env.DATABASE_URL = baseUrl;
  };
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    execFileSync(process.execPath, [join(process.cwd(), "node_modules/prisma/build/index.js"), "db", "push", "--skip-generate"], {
      env: { ...process.env, DATABASE_URL: url.toString() }, stdio: "pipe",
    });
    await admin.query(`SET search_path TO "${schema}"`);
    await admin.query(readFileSync(join(process.cwd(), "prisma/sql/m7_constraints.sql"), "utf8"));
  } catch (error) {
    await drop();
    throw error;
  }
  process.env.DATABASE_URL = url.toString();
  return { url: url.toString(), schema, drop };
}
