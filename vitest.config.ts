import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { defineConfig } from "vitest/config";
import path from "path";

// .env의 DB 주소만 읽어 DB 테스트가 건너뛰어지지 않게 합니다. DB 테스트는 모두 임시 스키마를 씁니다.
// 외부 API 키까지 읽으면 테스트가 실제 서비스를 부를 수 있어 나머지 값은 가져오지 않습니다.
if (!process.env.DATABASE_URL && existsSync(".env")) {
  const url = parseEnv(readFileSync(".env", "utf8")).DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
}

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    testTimeout: 30000,
    hookTimeout: 60000,
    // 파일마다 임시 스키마를 만들므로 로컬 DB 연결이 몰리지 않게 제한합니다.
    maxWorkers: 4,
    minWorkers: 1,
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
});
