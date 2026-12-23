import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import {
  endOfKstMonth,
  isValidIsoDate,
  isValidYearMonth,
  zodIsoDate,
} from "../src/lib/date-validation";
import { parseInternalPurchaseExcel } from "../src/modules/closing";
import { ItemDuplicateError } from "../src/modules/master";

describe("입력 검증 및 월말 재고대조 기준시각 회귀 테스트", () => {
  it("2026-13-45, 2026-02-30 같은 잘못된 날짜를 거부하고 유효한 날짜만 허용한다", () => {
    expect(isValidIsoDate("2026-13-45")).toBe(false);
    expect(isValidIsoDate("2026-02-30")).toBe(false);
    expect(isValidIsoDate("2026-00-10")).toBe(false);
    expect(isValidIsoDate("2026-11-31")).toBe(false);
    expect(isValidIsoDate("2026-11-30")).toBe(true);
    expect(isValidIsoDate("2024-02-29")).toBe(true);
    expect(isValidIsoDate("2026-02-29")).toBe(false);

    expect(zodIsoDate.safeParse("2026-13-45").success).toBe(false);
    expect(zodIsoDate.safeParse("2026-12-21").success).toBe(true);
  });

  it("월말 재고대조 기준월 검증 및 KST 말일 컷오프 시각을 정확히 계산한다", () => {
    expect(isValidYearMonth("2026-11")).toBe(true);
    expect(isValidYearMonth("2026-13")).toBe(false);
    expect(isValidYearMonth("2026-00")).toBe(false);

    const novCutoff = endOfKstMonth("2026-11");
    expect(novCutoff.toISOString()).toBe("2026-11-30T14:59:59.999Z");
    // 12월 5일 스냅숏은 11월 컷오프 이후이므로 제외됨
    const dec5 = new Date("2026-12-05T09:00:00+09:00");
    expect(dec5.getTime() > novCutoff.getTime()).toBe(true);
    // 11월 30일 스냅숏은 11월 컷오프 이내이므로 포함됨
    const nov30 = new Date("2026-11-30T18:00:00+09:00");
    expect(nov30.getTime() <= novCutoff.getTime()).toBe(true);
  });

  it("품목코드 중복 시 내부 Prisma 문구 대신 ItemDuplicateError(409) 메시지를 생성한다", () => {
    const err = new ItemDuplicateError("WT0001", "어플리케이터 용기");
    expect(err.code).toBe("ITEM_DUPLICATE");
    expect(err.message).toBe("이미 등록된 품목코드입니다: WT0001 (어플리케이터 용기)");
  });

  it("내부 매입 명세 파서: 하단 '< 총수량: ... >' 합계 행을 제외하고 당사((주)웨트러스트) 대신 공급자(유림산업)로 치환한다", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("거래내역");
    ws.addRow(["거래처", "품명", "수량", "공급가액", "세액", "합계"]);
    ws.addRow(["(주)웨트러스트", "웨트러스트 1번공용 아웃박스", 1280, 1692160, 169216, 1861376]);
    ws.addRow(["(주)웨트러스트", "웨트러스트 1번공용 아웃박스", 320, 423040, 42304, 465344]);
    ws.addRow(["(주)웨트러스트", "웨트러스트 1번 패드(공용)", 960, 172800, 17280, 190080]);
    ws.addRow(["(주)웨트러스트", "웨트러스트 1번공용 아웃박스", 640, 846080, 84608, 930688]);
    ws.addRow([
      "< 총수량: 3,200 >   < 공급가액: 3,134,080 >   < 세액: 313,408 >   < 합계: 3,447,488 >",
      "< 총수량: 3,200 >   < 공급가액: 3,134,080 >   < 세액: 313,408 >   < 합계: 3,447,488 >",
      0,
      0,
      0,
      0,
    ]);
    const buf = new Uint8Array(await wb.xlsx.writeBuffer());
    const parsed = await parseInternalPurchaseExcel({
      buffer: buf,
      fileName: "유림산업_2026-11_거래명세서.xlsx",
    });
    expect(parsed.rows).toHaveLength(4);
    expect(parsed.rows.every((r) => r.vendorNameRaw === "유림산업")).toBe(true);
    const total = parsed.rows.reduce((s, r) => s + r.totalAmount, 0n);
    expect(total).toBe(3_447_488n);
  });
});
