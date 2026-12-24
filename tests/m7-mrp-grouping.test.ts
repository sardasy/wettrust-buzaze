import { describe, expect, it } from "vitest";
import {
  classifyMrpUrgency,
  filterMrpLines,
  groupMrpLinesByOrder,
  type MrpLineView,
} from "@/components/m7/mrp-grouping";

function makeLine(over: Partial<MrpLineView>): MrpLineView {
  return {
    id: over.id ?? "l1",
    materialItemCode: over.materialItemCode ?? "SBX-MKRIA006-01",
    materialItemName: over.materialItemName ?? "인클리어 VA 6P 단상자",
    manufacturerId: over.manufacturerId ?? "mfr-dia",
    grossOpen: over.grossOpen ?? "1000",
    projectedStock: over.projectedStock ?? "0",
    openPurchase: over.openPurchase ?? "0",
    netRequirement: over.netRequirement ?? "1000",
    sejongUsableQty: over.sejongUsableQty ?? "0",
    transferSuggestedQty: over.transferSuggestedQty ?? "0",
    suggestedQty: over.suggestedQty ?? "1000",
    needDate: over.needDate ?? "2027-01-20",
    orderByDate: over.orderByDate ?? "2027-01-06",
    urgent: over.urgent ?? false,
    vendorId: over.vendorId !== undefined ? over.vendorId : "v-box",
    vendorName: over.vendorName !== undefined ? over.vendorName : "좋은상자",
    adoptedPo: over.adoptedPo ?? null,
    sources: over.sources ?? [
      {
        finishedItemCode: "MKRIA00601A0",
        finishedItemName: "INCLEAR VA",
        finishedItemSpec: "6PCS",
        orderNo: "novels-23-1212-01",
        orderQty: 5760,
        grossQty: "5760",
      },
    ],
  };
}

describe("m7/mrp-grouping (grouped view, filters, bulk split, vendor warnings, urgency tiers)", () => {
  it("groups HMS vs Novels lines cleanly, separates shared materials & bulk content, and computes conversion rates", () => {
    const lines: MrpLineView[] = [
      makeLine({
        id: "n1",
        materialItemCode: "SBX-NOV-01",
        adoptedPo: { id: "po1", poNumber: "MRP-001" },
        sources: [{ finishedItemCode: "MKRIA00601A0", finishedItemName: "VA 6P", finishedItemSpec: "6PCS", orderNo: "novels-01", orderQty: 5760, grossQty: "5760" }],
      }),
      makeLine({
        id: "n2",
        materialItemCode: "PKG-NOV-01",
        vendorId: null,
        vendorName: null,
        sources: [{ finishedItemCode: "MKRIA00601A0", finishedItemName: "VA 6P", finishedItemSpec: "6PCS", orderNo: "novels-01", orderQty: 5760, grossQty: "34560" }],
      }),
      makeLine({
        id: "h1",
        materialItemCode: "SBX-HMS-01",
        sources: [{ finishedItemCode: "MJPI000301C1", finishedItemName: "INCLEAR 3P", finishedItemSpec: "3PCS", orderNo: "HMS-01", orderQty: 1000, grossQty: "1000" }],
      }),
      makeLine({
        id: "shared1",
        materialItemCode: "WT0001",
        materialItemName: "어플리케이터 용기",
        sources: [
          { finishedItemCode: "MKRIA00601A0", finishedItemName: "VA 6P", finishedItemSpec: "6PCS", orderNo: "novels-01", orderQty: 5760, grossQty: "34560" },
          { finishedItemCode: "MJPI000301C1", finishedItemName: "INCLEAR 3P", finishedItemSpec: "3PCS", orderNo: "HMS-01", orderQty: 1000, grossQty: "3000" },
        ],
      }),
      makeLine({
        id: "blk1",
        materialItemCode: "BLK-GEL-01",
        materialItemName: "인클리어 젤 내용물(벌크)",
        vendorId: null,
        vendorName: null,
        sources: [{ finishedItemCode: "MJPI000301C1", finishedItemName: "INCLEAR 3P", finishedItemSpec: "3PCS", orderNo: "HMS-01", orderQty: 1000, grossQty: "5000" }],
      }),
    ];

    const grouped = groupMrpLinesByOrder(lines, {});
    expect(grouped.bulkLines).toHaveLength(1);
    expect(grouped.bulkLines[0].materialItemCode).toBe("BLK-GEL-01");
    // Bulk is excluded from unassigned sub-material vendor warning!
    expect(grouped.unassignedVendorLines.map((l) => l.materialItemCode)).toEqual(["PKG-NOV-01"]);

    expect(grouped.orderGroups.map((g) => g.groupKey)).toEqual(["HMS-01", "novels-01", "__SHARED__"]);
    const novelsGrp = grouped.orderGroups.find((g) => g.groupKey === "novels-01")!;
    expect(novelsGrp.adoptedCount).toBe(1);
    expect(novelsGrp.actionableCount).toBe(2);
    expect(novelsGrp.conversionPct).toBe(50);
  });

  it("filters MRP lines by orderNo search, manufacturer, vendor/unassigned, and adoption status", () => {
    const lines = [
      makeLine({ id: "a", materialItemCode: "SBX-01", manufacturerId: "m1", vendorId: "v1", adoptedPo: null }),
      makeLine({
        id: "b",
        materialItemCode: "PKG-02",
        manufacturerId: "m2",
        vendorId: null,
        vendorName: null,
        adoptedPo: null,
        sources: [{ finishedItemCode: "MJPI000301C1", finishedItemName: "INCLEAR 3P", finishedItemSpec: "3PCS", orderNo: "HMS-2026", orderQty: 100, grossQty: "100" }],
      }),
    ];

    expect(
      filterMrpLines(lines, { search: "HMS-2026", manufacturerId: "", vendorFilter: "", adoptionFilter: "ALL" }, {})
    ).toHaveLength(1);
    expect(
      filterMrpLines(lines, { search: "", manufacturerId: "", vendorFilter: "__UNASSIGNED__", adoptionFilter: "PENDING" }, {})
    ).toHaveLength(1);
  });

  it("classifies urgency into OVERDUE, DEADLINE_PASSED, IMMINENT, and NORMAL using stage lead times", () => {
    const today = "2026-12-24";
    // Label (5d lead): needDate 2026-12-20 -> OVERDUE
    expect(classifyMrpUrgency(makeLine({ materialItemCode: "STK-01", needDate: "2026-12-20" }), today).tier).toBe("OVERDUE");
    // Label (5d lead): needDate 2026-12-31 -> deadline 2026-12-26 (D-2) -> IMMINENT (NOT urgent red!)
    expect(classifyMrpUrgency(makeLine({ materialItemCode: "STK-01", needDate: "2026-12-31" }), today).tier).toBe("IMMINENT");
    // Box (7d lead): needDate 2027-01-15 -> deadline 2027-01-08 (D-15) -> NORMAL
    expect(classifyMrpUrgency(makeLine({ materialItemCode: "SBX-01", needDate: "2027-01-15" }), today).tier).toBe("NORMAL");
  });
});
