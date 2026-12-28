import { prisma } from "@/lib/prisma";
import {
  createItemMatcher,
  createVendorMatcher,
  listItems,
  listVendors,
} from "@/modules/master";
import { computeStatementLineFingerprint, normalizeAliasKey } from "./fingerprint";
import { parseStatementExcel, type ParsedStatementRow } from "./parser";

export interface RemovedStatementLineInfo {
  id: string;
  vendorNameRaw: string;
  rawItemName: string;
  billedQty: number;
  billedUnitPrice: number;
  billedSupplyAmount: bigint;
  hadConfirmedAllocation: boolean;
}

export class StatementPeriodLockedError extends Error {
  readonly code = "PERIOD_LOCKED" as const;
  readonly status = 409 as const;
  constructor(yearMonth: string, status: string) {
    super(`확정 잠금된 마감 회차(${yearMonth}, 상태: ${status})의 명세서는 재업로드할 수 없습니다.`);
    this.name = "StatementPeriodLockedError";
  }
}

export async function ingestStatementRows(params: {
  yearMonth: string;
  sourceFileName: string;
  rows: ParsedStatementRow[];
}) {
  const [vendors, items] = await Promise.all([listVendors(), listItems()]);
  const vendorMatcher = createVendorMatcher(vendors);
  const itemMatcher = createItemMatcher(
    items.map((it) => ({ ...it, vendorName: it.vendor?.name ?? null }))
  );

  // Group rows by matched vendor (or raw vendor name)
  const grouped = new Map<
    string,
    {
      vendorId: string | null;
      vendorNameRaw: string;
      rows: (ParsedStatementRow & {
        itemId: string | null;
        standardItemName: string | null;
        itemCode: string | null;
      })[];
    }
  >();

  for (const r of params.rows) {
    const matchedVendor = vendorMatcher.match({
      businessRegNo: r.businessRegNoRaw,
      vendorName: r.vendorNameRaw,
    });
    const matchedItem = itemMatcher.match({
      vendorId: matchedVendor?.id ?? null,
      vendorName: matchedVendor?.name ?? r.vendorNameRaw,
      rawItemName: r.rawItemName,
    });

    const key = matchedVendor ? `ID:${matchedVendor.id}` : `RAW:${r.vendorNameRaw}`;
    let bucket = grouped.get(key);
    if (!bucket) {
      bucket = {
        vendorId: matchedVendor?.id ?? null,
        vendorNameRaw: matchedVendor?.name ?? r.vendorNameRaw,
        rows: [],
      };
      grouped.set(key, bucket);
    }
    bucket.rows.push({
      ...r,
      itemId: matchedItem?.id ?? null,
      standardItemName: matchedItem?.name ?? null,
      itemCode: matchedItem?.vendorItemCode ?? matchedItem?.ecountItemCode ?? null,
    });
  }

  return prisma.$transaction(async (tx) => {
    // 항목 1: 기존 명세서를 삭제하기 전에 같은 트랜잭션에서 마감 회차 잠금 상태를 검사한다.
    const period = await tx.closingPeriod.findUnique({
      where: { yearMonth: params.yearMonth },
      select: { status: true },
    });
    if (period && (period.status === "APPROVED" || period.status === "CLOSED")) {
      throw new StatementPeriodLockedError(params.yearMonth, period.status);
    }

    // 조각 1 #8: 명세서 재업로드 시 내용이 같은 줄(및 확정·거절 배분)은 유지하고,
    // 바뀌거나 새로 생긴 줄만 추가하며, 빠진 줄은 목록으로 반환한다.
    const existingStatements = await tx.vendorStatement.findMany({
      where: { yearMonth: params.yearMonth },
      include: {
        lines: {
          include: {
            allocations: {
              select: { id: true, status: true },
            },
          },
          orderBy: { sortOrder: "asc" },
        },
      },
    });

    const existingStmtByKey = new Map<string, string>();
    const existingByFingerprint = new Map<
      string,
      Array<{
        id: string;
        statementId: string;
        vendorKey: string;
        vendorNameRaw: string;
        rawItemName: string;
        billedQty: number;
        billedUnitPrice: number;
        billedSupplyAmount: bigint;
        hadConfirmedAllocation: boolean;
      }>
    >();

    for (const st of existingStatements) {
      const key = st.vendorId ? `ID:${st.vendorId}` : `RAW:${st.vendorNameRaw}`;
      if (!existingStmtByKey.has(key)) {
        existingStmtByKey.set(key, st.id);
      }
      for (const line of st.lines) {
        const fp = computeStatementLineFingerprint({
          vendorId: line.vendorId,
          vendorNameRaw: line.vendorNameRaw,
          itemId: line.itemId,
          rawItemName: line.rawItemName,
          unit: line.unit,
          billedQty: Number(line.billedQty),
          billedUnitPrice: Number(line.billedUnitPrice),
          billedSupplyAmount: line.billedSupplyAmount,
          paymentType: line.paymentType,
          unitPriceBlank: line.unitPriceBlank,
          paymentTypeExplicit: line.paymentTypeExplicit,
        });
        const queue = existingByFingerprint.get(fp) ?? [];
        queue.push({
          id: line.id,
          statementId: st.id,
          vendorKey: key,
          vendorNameRaw: line.vendorNameRaw,
          rawItemName: line.rawItemName,
          billedQty: Number(line.billedQty),
          billedUnitPrice: Number(line.billedUnitPrice),
          billedSupplyAmount: line.billedSupplyAmount,
          hadConfirmedAllocation: line.allocations.some(
            (a) => a.status === "CONFIRMED" || a.status === "REJECTED"
          ),
        });
        existingByFingerprint.set(fp, queue);
      }
    }

    let statementCount = 0;
    let lineCount = 0;
    let preservedCount = 0;
    let addedCount = 0;
    const activeStatementIds = new Set<string>();

    for (const [key, group] of grouped.entries()) {
      let statementId = existingStmtByKey.get(key);
      if (statementId) {
        await tx.vendorStatement.update({
          where: { id: statementId },
          data: {
            vendorId: group.vendorId,
            vendorNameRaw: group.vendorNameRaw,
            sourceFileName: params.sourceFileName,
            uploadedAt: new Date(),
          },
        });
      } else {
        const created = await tx.vendorStatement.create({
          data: {
            yearMonth: params.yearMonth,
            vendorId: group.vendorId,
            vendorNameRaw: group.vendorNameRaw,
            sourceFileName: params.sourceFileName,
          },
        });
        statementId = created.id;
      }
      activeStatementIds.add(statementId);

      for (let idx = 0; idx < group.rows.length; idx++) {
        const r = group.rows[idx];
        const unitPriceBlank = Boolean(r.unitPriceBlank);
        const paymentTypeExplicit = Boolean(r.paymentTypeExplicit);
        const fp = computeStatementLineFingerprint({
          vendorId: group.vendorId,
          vendorNameRaw: group.vendorNameRaw,
          itemId: r.itemId,
          rawItemName: r.rawItemName,
          unit: r.unit,
          billedQty: r.billedQty,
          billedUnitPrice: r.billedUnitPrice,
          billedSupplyAmount: r.billedSupplyAmount,
          paymentType: r.paymentType,
          unitPriceBlank,
          paymentTypeExplicit,
        });

        const queue = existingByFingerprint.get(fp);
        const matched = queue && queue.length > 0 ? queue.shift() : undefined;
        if (matched) {
          await tx.statementLine.update({
            where: { id: matched.id },
            data: {
              statementId,
              sortOrder: idx + 1,
              note: r.note,
            },
          });
          preservedCount += 1;
        } else {
          await tx.statementLine.create({
            data: {
              statementId,
              yearMonth: params.yearMonth,
              vendorId: group.vendorId,
              vendorNameRaw: group.vendorNameRaw,
              itemId: r.itemId,
              standardItemName: r.standardItemName,
              rawItemName: r.rawItemName,
              itemCode: r.itemCode,
              spec: r.spec,
              unit: r.unit,
              billedQty: r.billedQty,
              billedUnitPrice: r.billedUnitPrice,
              billedSupplyAmount: r.billedSupplyAmount,
              billedVatAmount: r.billedVatAmount,
              billedTotalAmount: r.billedTotalAmount,
              taxType: r.taxType,
              paymentType: r.paymentType,
              unitPriceBlank,
              paymentTypeExplicit,
              note: r.note,
              sortOrder: idx + 1,
            },
          });
          addedCount += 1;
        }
      }

      statementCount += 1;
      lineCount += group.rows.length;
    }

    // Collect lines that disappeared vs lines that merely changed qty/price
    const addedItemCounts = new Map<string, number>();
    for (const [key, group] of grouped.entries()) {
      for (const r of group.rows) {
        const unitPriceBlank = Boolean(r.unitPriceBlank);
        const paymentTypeExplicit = Boolean(r.paymentTypeExplicit);
        const fp = computeStatementLineFingerprint({
          vendorId: group.vendorId,
          vendorNameRaw: group.vendorNameRaw,
          itemId: r.itemId,
          rawItemName: r.rawItemName,
          unit: r.unit,
          billedQty: r.billedQty,
          billedUnitPrice: r.billedUnitPrice,
          billedSupplyAmount: r.billedSupplyAmount,
          paymentType: r.paymentType,
          unitPriceBlank,
          paymentTypeExplicit,
        });
        if (!existingByFingerprint.has(fp)) {
          const itemKey = `${key}|${normalizeAliasKey(r.rawItemName)}`;
          addedItemCounts.set(itemKey, (addedItemCounts.get(itemKey) ?? 0) + 1);
        }
      }
    }

    const removedLines: RemovedStatementLineInfo[] = [];
    const removedIds: string[] = [];
    let changedCount = 0;
    for (const queue of existingByFingerprint.values()) {
      for (const rem of queue) {
        removedIds.push(rem.id);
        const remKey = `${rem.vendorKey}|${normalizeAliasKey(rem.rawItemName)}`;
        const remAdded = addedItemCounts.get(remKey) ?? 0;
        if (remAdded > 0) {
          addedItemCounts.set(remKey, remAdded - 1);
          changedCount += 1;
        } else {
          removedLines.push({
            id: rem.id,
            vendorNameRaw: rem.vendorNameRaw,
            rawItemName: rem.rawItemName,
            billedQty: rem.billedQty,
            billedUnitPrice: rem.billedUnitPrice,
            billedSupplyAmount: rem.billedSupplyAmount,
            hadConfirmedAllocation: rem.hadConfirmedAllocation,
          });
        }
      }
    }
    if (removedIds.length > 0) {
      await tx.statementLine.deleteMany({
        where: { id: { in: removedIds } },
      });
    }

    // Clean up VendorStatements that no longer have any lines
    const emptyStatementIds = existingStatements
      .map((s) => s.id)
      .filter((id) => !activeStatementIds.has(id));
    if (emptyStatementIds.length > 0) {
      await tx.vendorStatement.deleteMany({
        where: { id: { in: emptyStatementIds } },
      });
    }

    return {
      yearMonth: params.yearMonth,
      statementCount,
      lineCount,
      preservedCount,
      addedCount: Math.max(0, addedCount - changedCount),
      changedCount,
      removedLines,
    };
  });
}

export async function ingestStatementExcel(params: {
  yearMonth: string;
  fileName: string;
  buffer: Buffer | Uint8Array;
  sheetName?: string;
}) {
  const parsed = await parseStatementExcel({
    buffer: params.buffer,
    yearMonth: params.yearMonth,
    sheetName: params.sheetName,
  });
  return ingestStatementRows({
    yearMonth: params.yearMonth,
    sourceFileName: params.fileName,
    rows: parsed.rows,
  });
}

export async function listStatementLines(yearMonth: string) {
  return prisma.statementLine.findMany({
    where: { yearMonth },
    include: {
      statement: {
        include: { vendor: true },
      },
    },
    orderBy: [{ vendorNameRaw: "asc" }, { sortOrder: "asc" }],
  });
}
