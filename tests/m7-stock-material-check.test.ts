import { describe, expect, it } from "vitest";
import { warehousesWithoutMaterials } from "@/modules/m7/consumption/stock-material-check";
import { findUnmatchedStockRows } from "@/modules/m7/consumption/stock-bom-match";

const row = (warehouseCode: string, itemCode: string) => ({ warehouseCode, itemCode });
const kinds = new Map<string, "FINISHED" | "GOODS" | "MATERIAL">([["FG-1", "FINISHED"], ["FG-2", "FINISHED"], ["GD-1", "GOODS"], ["OLD-MAT", "MATERIAL"]]);
const bom = new Set(["WT0001"]);

describe("완제품 재고 파일 확인 (ADR-006)", () => {
  it("FF-FGS-1: BOM 자재가 한 행도 없는 창고만 종류별 행수와 함께 알려 준다", () => {
    const rows = [row("W-SJ", "FG-1"), row("W-SJ", "FG-2"), row("W-SJ", "GD-1"), row("W-SJ", "OLD-MAT"), row("W-SJ", "??"), row("W-NN", "FG-1"), row("W-NN", "wt0001")];
    expect(warehousesWithoutMaterials(rows, bom, kinds)).toEqual([{ warehouseCode: "W-SJ", finishedRows: 3, otherRows: 2 }]);
  });

  it("적용 중 BOM이 없으면 판단하지 않는다", () => {
    expect(warehousesWithoutMaterials([row("W-SJ", "FG-1")], new Set(), kinds)).toEqual([]);
  });
});

describe("BOM 자재 매핑 추천", () => {
  const materials = [
    { ecountCode: "PKG-VA-01", name: "Wettrust VA 개별포장지", spec: null, rawNameAliases: [] },
    { ecountCode: "WT0001", name: "어플리케이터 용기", spec: null, rawNameAliases: [] },
  ];
  const stock = (itemCode: string, itemName: string, itemKind?: "FINISHED" | "GOODS" | "MATERIAL") => ({ warehouseCode: "W-SJ", itemCode, itemName, itemKind, qty: "10", usable: true });

  it("FF-FGS-3: 완제품·상품은 매핑 목록에 나오지 않는다", () => {
    const r = findUnmatchedStockRows([stock("FG-1", "Wettrust VA", "FINISHED"), stock("GD-1", "Wettrust VA", "GOODS"), stock("OLD", "기타", "MATERIAL"), stock("NEW", "기타")], materials);
    expect(r.map((x) => x.itemCode).sort()).toEqual(["NEW", "OLD"]);
  });

  it("FF-FGS-3: 단어 하나만 겹치면 추천하지 않고, 둘 이상 겹치면 추천한다", () => {
    const one = findUnmatchedStockRows([stock("X-1", "Wettrust 봉투", "MATERIAL")], materials)[0];
    expect(one.suggestedBomCode).toBeNull();
    // 같은 단어가 코드와 품명에 두 번 나와도 하나로 셉니다.
    expect(findUnmatchedStockRows([stock("WETTRUST-9", "Wettrust 봉투", "MATERIAL")], materials)[0].suggestedBomCode).toBeNull();
    expect(findUnmatchedStockRows([stock("X-2", "Wettrust VA 파우치", "MATERIAL")], materials)[0].suggestedBomCode).toBe("PKG-VA-01");
  });
});
