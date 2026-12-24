import { describe, expect, it } from "vitest";
import {
  applyStockCodeAliases,
  buildStockCodeAliasMap,
  findUnmatchedStockRows,
  makeStockCodeAlias,
} from "@/modules/m7/consumption/stock-bom-match";

describe("m7/consumption/stock-bom-match (Sejong stock alias mapping & suggestions)", () => {
  const bomMaterials = [
    {
      ecountCode: "SBX-MKRIA006-01",
      name: "인클리어 VA 6P 단상자(국내)",
      spec: "EA",
      rawNameAliases: [makeStockCodeAlias("LEGACY-VA-BOX-6P")],
    },
    {
      ecountCode: "WT0001",
      name: "어플리케이터 용기",
      spec: "EA",
      rawNameAliases: [],
    },
  ];

  it("applies saved stockCode aliases and aggregates quantities with Decimal", () => {
    const aliasMap = buildStockCodeAliasMap(bomMaterials);
    expect(aliasMap.get("LEGACY-VA-BOX-6P")).toBe("SBX-MKRIA006-01");

    const applied = applyStockCodeAliases(
      [
        { warehouseCode: "W-SJ", itemCode: "LEGACY-VA-BOX-6P", qty: "1200", usable: true },
        { warehouseCode: "W-SJ", itemCode: "SBX-MKRIA006-01", qty: "300", usable: true },
      ],
      aliasMap
    );
    expect(applied.remappedCount).toBe(1);
    expect(applied.rows).toHaveLength(1);
    expect(applied.rows[0].itemCode).toBe("SBX-MKRIA006-01");
    expect(applied.rows[0].qty).toBe("1500");
  });

  it("prioritizes Sejong (W-SJ) unmatched rows and suggests matching BOM candidates by name tokens", () => {
    const unmatched = findUnmatchedStockRows(
      [
        { warehouseCode: "W-DIA", itemCode: "OLD-999", itemName: "기타 자재", qty: "50", usable: true },
        { warehouseCode: "W-SJ", itemCode: "ECOUNT-VA-6P", itemName: "인클리어 VA 6P 단상자", qty: "2400", usable: true },
        { warehouseCode: "W-SJ", itemCode: "WT0001", itemName: "어플리케이터 용기", qty: "5000", usable: true },
      ],
      bomMaterials
    );

    expect(unmatched).toHaveLength(2);
    expect(unmatched[0].warehouseCode).toBe("W-SJ");
    expect(unmatched[0].itemCode).toBe("ECOUNT-VA-6P");
    expect(unmatched[0].suggestedBomCode).toBe("SBX-MKRIA006-01");
  });
});
