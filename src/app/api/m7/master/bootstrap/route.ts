import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { readWorkbook } from "@/modules/m7/excel-io";
import { parseEcountItems } from "@/modules/m7/item-master";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const now = new Date();
    const summary = {
      manufacturersUpserted: 0,
      ruleSetsEnsured: 0,
      approverEnsured: false,
      itemsUpserted: 0,
      stockSnapshotEnsured: false,
    };

    // 1. Manufacturers (WETTRUST real contract manufacturers & own plant)
    const mfrSeeds = [
      { code: "NEWNNEW", name: "뉴앤뉴", kind: "CONTRACT" as const, ecountWarehouseCode: "W-NN" },
      { code: "DIA", name: "다이아", kind: "CONTRACT" as const, ecountWarehouseCode: "W-DIA" },
      { code: "SEJONG", name: "세종 제조소", kind: "OWN_PLANT" as const, ecountWarehouseCode: "W-SJ" },
    ];

    for (const m of mfrSeeds) {
      const mfr = await prisma.manufacturer.upsert({
        where: { code: m.code },
        update: { name: m.name, kind: m.kind, ecountWarehouseCode: m.ecountWarehouseCode, active: true },
        create: { ...m, active: true },
      });
      summary.manufacturersUpserted++;

      const existingRule = await prisma.supplyRuleSet.findFirst({
        where: { manufacturerId: mfr.id, status: "EFFECTIVE" },
      });
      if (!existingRule) {
        await prisma.supplyRuleSet.create({
          data: {
            manufacturerId: mfr.id,
            versionNo: 1,
            status: "EFFECTIVE",
            effectiveAt: new Date("2026-01-01T00:00:00.000Z"),
            defaultType: "WT_CONSIGNED",
            sourceDoc: "M7 초기 기준정보",
            createdBy: user,
          },
        });
        summary.ruleSetsEnsured++;
      }
    }

    // 2. Approver Assignment (scope = M7)
    const existingApprover = await prisma.approverAssignment.findFirst({
      where: { scope: "M7", validTo: null },
    });
    if (!existingApprover) {
      await prisma.approverAssignment.create({
        data: {
          scope: "M7",
          approverId: "scm-lead",
          deputyId: "scm-deputy",
          reviewerId: "ceo",
          validFrom: new Date("2026-01-01T00:00:00.000Z"),
        },
      });
      summary.approverEnsured = true;
    }

    // 3. Load real ECOUNT item master fixtures (base TXT + new items XLSX + category changes)
    const fixturesDir = join(process.cwd(), "fixtures", "m7");
    const byCode = new Map<string, ReturnType<typeof parseEcountItems>["items"][number]>();

    try {
      const txtRaw = await readFile(join(fixturesDir, "Ecount_품목등록_2026-12-11.txt"), "utf8");
      const lines = txtRaw.split(/\r?\n/);
      const h = lines.findIndex((l) => l.startsWith("품목구분\t"));
      if (h >= 0) {
        const header = lines[h].split("\t");
        const rows = lines
          .slice(h + 1)
          .filter((l) => l.trim() !== "")
          .map((l) => l.split("\t").map((x) => (x.trim() === "" ? null : x)));
        const res = parseEcountItems(header, rows);
        for (const it of res.items) byCode.set(it.ecountCode, it);
      }
    } catch {
      // Optional fixture
    }

    for (const newItemsFile of [
      "ECOUNT_신규품목등록_일본BOM_1217.xlsx",
      "ECOUNT_신규품목등록_중국BOM.xlsx",
      "ECOUNT_신규품목등록_해외BOM.xlsx",
      "ECOUNT_신규품목등록_국내BOM.xlsx",
    ]) {
      try {
        const xlsxBuf = await readFile(join(fixturesDir, newItemsFile));
        const sheetMap = await readWorkbook(new Uint8Array(xlsxBuf));
        const reg = sheetMap["품목등록"];
        if (reg && reg.rows.length > 0) {
          const res = parseEcountItems(
            reg.header,
            reg.rows.map((r) => r.cells)
          );
          for (const it of res.items) byCode.set(it.ecountCode, it);
        }
        const ch = sheetMap["구분변경"];
        if (ch) {
          for (const r of ch.rows) {
            const code = r.cells[0] ? String(r.cells[0]).trim() : "";
            const to = r.cells[3] ? String(r.cells[3]).trim() : "";
            const existing = code ? byCode.get(code) : undefined;
            if (existing && to === "제품") {
              byCode.set(code, { ...existing, kind: "FINISHED", category: "제품" });
            }
          }
        }
      } catch {
        // Optional fixture
      }
    }

    // Fast bulk upsert: createMany for new codes + update for existing codes
    const existingRows = await prisma.item.findMany({
      where: { ecountCode: { not: null } },
      select: { ecountCode: true },
    });
    const existingCodes = new Set(existingRows.map((r) => r.ecountCode!));
    const toCreate = [...byCode.values()].filter((it) => !existingCodes.has(it.ecountCode));
    const toUpdate = [...byCode.values()].filter((it) => existingCodes.has(it.ecountCode));

    if (toCreate.length > 0) {
      await prisma.item.createMany({
        data: toCreate.map((it) => ({
          ecountCode: it.ecountCode,
          ecountItemCode: it.ecountCode,
          kind: it.kind,
          category: it.category,
          name: it.name,
          spec: it.spec,
          stockUnit: it.stockUnit,
          unit: it.stockUnit ?? "EA",
          inventoryTracked: it.inventoryTracked,
          isActive: it.active,
        })),
        skipDuplicates: true,
      });
    }

    for (const it of toUpdate) {
      await prisma.item.update({
        where: { ecountCode: it.ecountCode },
        data: {
          ecountItemCode: it.ecountCode,
          kind: it.kind,
          category: it.category,
          name: it.name,
          spec: it.spec,
          stockUnit: it.stockUnit,
          unit: it.stockUnit ?? "EA",
          inventoryTracked: it.inventoryTracked,
          isActive: it.active,
        },
      });
    }
    summary.itemsUpserted = byCode.size;

    // Clear previously REJECTED BOM upload batches (with 0 created versions) so users can re-upload after catalog load
    const rejectedBatches = await prisma.bomUploadBatch.findMany({
      where: { status: "REJECTED" },
      include: { _count: { select: { versions: true } } },
    });
    const emptyRejectedIds = rejectedBatches
      .filter((b) => b._count.versions === 0)
      .map((b) => b.id);
    if (emptyRejectedIds.length > 0) {
      await prisma.bomValidationIssue.deleteMany({ where: { batchId: { in: emptyRejectedIds } } });
      await prisma.bomStagingRow.deleteMany({ where: { batchId: { in: emptyRejectedIds } } });
      await prisma.bomUploadBatch.deleteMany({ where: { id: { in: emptyRejectedIds } } });
    }

    // 4. Ensure at least one initial StockSnapshotImport exists
    const stockCount = await prisma.stockSnapshotImport.count();
    if (stockCount === 0) {
      await prisma.stockSnapshotImport.create({
        data: {
          fileSha256: "M7-INITIAL-EMPTY-STOCK-SNAPSHOT",
          asOf: now,
          importedBy: user,
        },
      });
      summary.stockSnapshotEnsured = true;
    }

    return NextResponse.json({ ok: true, summary });
  } catch (e) {
    return toM7Response(e);
  }
}
