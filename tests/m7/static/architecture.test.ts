/**
 * 정적 통과 기준: 코드와 스키마를 읽어서 검사합니다(DB·네트워크 없이 돎).
 * FF-01(정적) · FF-06/FF-20(모듈 경계) · FF-07 · FF-10/FF-19 · FF-23
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { describe, it, expect } from "vitest";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SRC = join(ROOT, "src", "modules", "m7");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : [];
  });
}
/** 주석을 뺀 소스(주석 속 단어로 오탐하지 않게). */
const code = (p: string) => readFileSync(p, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const rel = (p: string) => relative(ROOT, p);
const srcFiles = files(SRC);

function hits(paths: string[], re: RegExp) {
  return paths.flatMap((p) =>
    code(p).split("\n").flatMap((l, i) => (re.test(l) ? [`${rel(p)}:${i + 1}: ${l.trim()}`] : [])),
  );
}

describe("정적 통과 기준", () => {
  it("FF-01(정적): BOM 줄·버전을 쓰는 코드는 src/bom 안에만 있다", () => {
    const outside = srcFiles.filter((p) => !p.startsWith(join(SRC, "bom")));
    const writes = hits(outside, /BomRepository|\b(saveUpload|activate|setStatus)\s*\(|\.bomLine\.(create|update|delete|upsert)|\.bomVersion\.(create|update|delete|upsert)/);
    expect(writes).toEqual([]);
  });

  it("FF-06/FF-20: 모듈 경계·의존 방향 위반 0건(dependency-cruiser)", () => {
    let out = "";
    try {
      out = execFileSync(
        process.platform === "win32" ? "npx.cmd" : "npx",
        ["depcruise", "src", "--config", ".dependency-cruiser.cjs", "--output-type", "err"],
        { cwd: ROOT, encoding: "utf8", shell: process.platform === "win32" }
      );
    } catch (e) {
      out = String((e as { stdout?: string }).stdout ?? e);
      throw new Error(`모듈 경계 위반:\n${out}`);
    }
    expect(out).toMatch(/no dependency violations found/);
  });

  it("FF-07: BomLine 모델에 조달·공급처·단가 필드가 없다(발주 구분은 공급 규칙 소관)", () => {
    const schema = readFileSync(join(ROOT, "prisma/schema.prisma"), "utf8");
    const model = schema.match(/model BomLine \{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(model).not.toBe("");
    const fields = model.split("\n").slice(1, -1).map((l) => l.trim().split(/\s+/)[0]).filter((f) => f && !f.startsWith("@@") && !f.startsWith("//"));
    expect(fields.filter((f) => /procure|supplier|vendor|price|cost|manufacturer|turnkey|consign/i.test(f))).toEqual([]);
  });

  it("FF-10/FF-19: src 어디에도 ECOUNT API·HTTP 호출이 없다(파일 내보내기만)", () => {
    expect(hits(srcFiles, /\bfetch\s*\(|axios|node:https?|from ["']https?["']|XMLHttpRequest|ecount\.com|oapi/i)).toEqual([]);
  });

  it("FF-23: 소요량·차감 계산에 부동소수 연산이 없다(Decimal만)", () => {
    const calc = srcFiles.filter((p) => p.startsWith(join(SRC, "mrp")) || p.startsWith(join(SRC, "consumption")) || p.startsWith(join(SRC, "production-order")));
    expect(hits(calc, /parseFloat|parseInt|\bNumber\(|Math\.(ceil|floor|round)|\.toNumber\(\)/)).toEqual([]);
  });

  it("P1-6: /api/m7/** 라우트(auth/session 제외)의 모든 HTTP 핸들러는 requireM7User 세션을 확인한다", () => {
    const apiDir = join(ROOT, "src", "app", "api", "m7");
    const routeFiles = files(apiDir).filter(
      (p) => p.endsWith("route.ts") && !rel(p).replace(/\\/g, "/").endsWith("auth/session/route.ts")
    );
    expect(routeFiles.length).toBeGreaterThan(0);

    const missing: string[] = [];
    for (const f of routeFiles) {
      const src = code(f);
      const re = /export\s+async\s+function\s+(GET|POST|PUT|PATCH|DELETE)\b/g;
      const matches: Array<{ method: string; pos: number }> = [];
      let m: RegExpExecArray | null;
      while ((m = re.exec(src))) {
        matches.push({ method: m[1], pos: m.index });
      }
      for (let i = 0; i < matches.length; i++) {
        const body = src.slice(
          matches[i].pos,
          i + 1 < matches.length ? matches[i + 1].pos : src.length
        );
        const delegatesToProtectedHelper =
          /\brequireM7User\s*\(/.test(body) ||
          (/\bhandleExport\s*\(/.test(body) && /\brequireM7User\s*\(/.test(src));
        if (!delegatesToProtectedHelper) {
          missing.push(`${rel(f)}:${matches[i].method}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});
