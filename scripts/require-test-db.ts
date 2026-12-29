// npm run verify가 DB 테스트를 말없이 건너뛰지 않도록, 연결이 안 되면 시작하기 전에 멈춥니다.
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import pg from "pg";

async function main() {
  const url = process.env.DATABASE_URL ?? (existsSync(".env") ? parseEnv(readFileSync(".env", "utf8")).DATABASE_URL : undefined);
  if (!url) throw new Error("DATABASE_URL이 없습니다. .env에 DB 주소를 넣거나 $env:DATABASE_URL로 지정하세요.");
  const target = new URL(url);
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 5000 });
  try {
    await client.connect();
  } catch (error) {
    throw new Error(`${target.host}${target.pathname}에 연결할 수 없습니다. 다른 창에서 npm run db:start를 먼저 실행하세요. (${(error as Error).message || (error as { code?: string }).code})`);
  }
  await client.end();
  console.log(`[verify] DB 테스트는 ${target.host}${target.pathname}의 임시 스키마에서 실행합니다.`);
}

main().catch((error) => {
  console.error(`[verify] 중단: ${error.message}`);
  process.exitCode = 1;
});
