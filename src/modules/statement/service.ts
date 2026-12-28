import { prisma } from "@/lib/prisma";
import {
  createItemMatcher,
  createVendorMatcher,
  listItems,
  listVendors,
} from "@/modules/master";
import { parseStatementExcel, type ParsedStatementRow } from "./parser";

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

    // Replace prior statements of this yearMonth (cascades StatementLine & Allocation)
    await tx.vendorStatement.deleteMany({
      where: { yearMonth: params.yearMonth },
    });

    let statementCount = 0;
    let lineCount = 0;

    for (const group of grouped.values()) {
      await tx.vendorStatement.create({
        data: {
          yearMonth: params.yearMonth,
          vendorId: group.vendorId,
          vendorNameRaw: group.vendorNameRaw,
          sourceFileName: params.sourceFileName,
          lines: {
            create: group.rows.map((r, idx) => ({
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
              note: r.note,
              sortOrder: idx + 1,
            })),
          },
        },
      });
      statementCount += 1;
      lineCount += group.rows.length;
    }

    return {
      yearMonth: params.yearMonth,
      statementCount,
      lineCount,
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
