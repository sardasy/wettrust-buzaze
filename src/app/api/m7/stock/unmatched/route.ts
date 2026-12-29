import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  findUnmatchedStockRows,
  makeStockCodeAlias,
} from "@/modules/m7/consumption/stock-bom-match";
import { isSalesItem } from "@/modules/m7/consumption/stock-material-check";
import { dec } from "@/modules/m7/shared/decimal";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

// GET /api/m7/stock/unmatched -> 최신 현재고 스냅숏의 BOM 미매칭 재고 목록 및 매핑 후보 제안
export async function GET(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const [latest, bomLines] = await Promise.all([
      prisma.stockSnapshotImport.findFirst({
        where: { fileSha256: { not: "M7-INITIAL-EMPTY-STOCK-SNAPSHOT" } },
        orderBy: [{ asOf: "desc" }, { id: "desc" }],
        include: { rows: true },
      }),
      prisma.bomLine.findMany({
        where: { version: { status: "EFFECTIVE" } },
        select: { materialItemId: true },
        distinct: ["materialItemId"],
      }),
    ]);

    const bomMatCodes = bomLines.map((b) => b.materialItemId);
    const bomItems =
      bomMatCodes.length > 0
        ? await prisma.item.findMany({
            where: { ecountCode: { in: bomMatCodes }, isActive: true },
            orderBy: { ecountCode: "asc" },
            select: { ecountCode: true, name: true, spec: true, rawNameAliases: true },
          })
        : [];

    if (!latest) {
      return NextResponse.json({
        snapshotId: null,
        asOf: null,
        unmatchedCount: 0,
        sejongUnmatchedCount: 0,
        excludedFinishedCount: 0,
        unmatchedRows: [],
        bomMaterials: bomItems.map((i) => ({
          ecountCode: i.ecountCode!,
          name: i.name,
          spec: i.spec,
        })),
      });
    }

    // Look up item names for stock row codes if present in Item catalog
    const rowCodes = [...new Set(latest.rows.map((r) => r.itemCode))];
    const stockCatalogItems =
      rowCodes.length > 0
        ? await prisma.item.findMany({
            where: { ecountCode: { in: rowCodes } },
            select: { ecountCode: true, name: true, kind: true },
          })
        : [];
    const itemByCode = new Map(stockCatalogItems.map((i) => [i.ecountCode!, i]));

    const unmatched = findUnmatchedStockRows(
      latest.rows.map((r) => ({
        warehouseCode: r.warehouseCode,
        itemCode: r.itemCode,
        itemName: itemByCode.get(r.itemCode)?.name ?? null,
        itemKind: itemByCode.get(r.itemCode)?.kind ?? null,
        qty: String(r.qty),
        usable: r.usable,
      })),
      bomItems.map((i) => ({
        ecountCode: i.ecountCode!,
        name: i.name,
        spec: i.spec,
        rawNameAliases: i.rawNameAliases,
      }))
    );

    const bomCodes = new Set(bomMatCodes);
    const excludedFinishedCount = latest.rows.filter(
      (r) => Number(r.qty) > 0 && !bomCodes.has(r.itemCode) && isSalesItem(itemByCode.get(r.itemCode)?.kind)
    ).length;

    const sejongUnmatchedCount = unmatched.filter((u) => u.warehouseCode === "W-SJ").length;

    return NextResponse.json({
      snapshotId: latest.id,
      asOf: latest.asOf.toISOString(),
      unmatchedCount: unmatched.length,
      sejongUnmatchedCount,
      excludedFinishedCount,
      unmatchedRows: unmatched.slice(0, 100),
      bomMaterials: bomItems.map((i) => ({
        ecountCode: i.ecountCode!,
        name: i.name,
        spec: i.spec,
      })),
    });
  } catch (e) {
    return toM7Response(e);
  }
}

// POST /api/m7/stock/unmatched -> 1클릭 매핑 저장(Item.rawNameAliases) + 최신 스냅숏 즉시 치환
export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const body = (await req.json()) as {
      sourceItemCode?: string;
      targetBomMaterialCode?: string;
    };
    const sourceItemCode = (body.sourceItemCode ?? "").trim();
    const targetBomMaterialCode = (body.targetBomMaterialCode ?? "").trim();

    if (!sourceItemCode || !targetBomMaterialCode) {
      return NextResponse.json(
        { code: "INVALID_INPUT", message: "원본 재고 품목코드와 매핑할 BOM 자재 품번을 모두 선택하세요." },
        { status: 400 }
      );
    }

    const sourceItem = await prisma.item.findUnique({ where: { ecountCode: sourceItemCode }, select: { kind: true, name: true } });
    if (isSalesItem(sourceItem?.kind)) {
      return NextResponse.json(
        { code: "FINISHED_SOURCE", message: `${sourceItemCode}(${sourceItem!.name})은 완제품·상품이라 BOM 자재로 매핑할 수 없습니다.` },
        { status: 400 }
      );
    }

    const targetItem = await prisma.item.findUnique({
      where: { ecountCode: targetBomMaterialCode },
      select: { id: true, ecountCode: true, name: true, rawNameAliases: true },
    });
    if (!targetItem) {
      return NextResponse.json(
        { code: "TARGET_NOT_FOUND", message: `BOM 자재 품번(${targetBomMaterialCode})을 찾을 수 없습니다.` },
        { status: 404 }
      );
    }

    const aliasToken = makeStockCodeAlias(sourceItemCode);

    const result = await prisma.$transaction(async (tx) => {
      // 1. Persist alias on target BOM Item so all future stock uploads auto-map it
      const nextAliases = targetItem.rawNameAliases.includes(aliasToken)
        ? targetItem.rawNameAliases
        : [...targetItem.rawNameAliases, aliasToken];

      await tx.item.update({
        where: { id: targetItem.id },
        data: { rawNameAliases: nextAliases },
      });

      // 2. Immediately remap rows in the latest real stock snapshot (merging qty with Decimal if target row exists)
      const latest = await tx.stockSnapshotImport.findFirst({
        where: { fileSha256: { not: "M7-INITIAL-EMPTY-STOCK-SNAPSHOT" } },
        orderBy: [{ asOf: "desc" }, { id: "desc" }],
        select: { id: true },
      });

      let remappedRows = 0;
      if (latest) {
        const srcRows = await tx.stockSnapshotRow.findMany({
          where: { importId: latest.id, itemCode: sourceItemCode },
        });
        for (const sr of srcRows) {
          const existingTarget = await tx.stockSnapshotRow.findFirst({
            where: {
              importId: latest.id,
              warehouseCode: sr.warehouseCode,
              itemCode: targetBomMaterialCode,
              usable: sr.usable,
            },
          });
          if (existingTarget) {
            const mergedQty = dec(String(existingTarget.qty)).plus(dec(String(sr.qty))).toString();
            await tx.stockSnapshotRow.update({
              where: { id: existingTarget.id },
              data: { qty: new Prisma.Decimal(mergedQty) },
            });
            await tx.stockSnapshotRow.delete({ where: { id: sr.id } });
          } else {
            await tx.stockSnapshotRow.update({
              where: { id: sr.id },
              data: { itemCode: targetBomMaterialCode },
            });
          }
          remappedRows++;
        }
      }

      return { remappedRows, aliasToken, targetName: targetItem.name };
    });

    return NextResponse.json({
      ok: true,
      sourceItemCode,
      targetBomMaterialCode,
      targetName: result.targetName,
      remappedRows: result.remappedRows,
      mappedBy: user,
    });
  } catch (e) {
    return toM7Response(e);
  }
}
