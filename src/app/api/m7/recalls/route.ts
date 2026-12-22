import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import {
  computeRecallTargets,
  type EcountVendorContact,
  type RecallType,
} from "@/modules/m7/recall";

function serializeRun(r: {
  id: string;
  recallNo: string;
  recallType: string;
  lotId: string;
  manufacturerCode: string;
  itemCode: string;
  normalizedLotNo: string;
  asOfAt: Date;
  startedAt: Date;
  completedAt: Date;
  elapsedMs: number;
  totalShippedQty: { toString(): string } | number;
  confirmedShippedQty: { toString(): string } | number;
  traceCompletenessPct: { toString(): string } | number;
  unconfirmedLineCount: number;
  totalCustomerCount: number;
  contactableCustomerCount: number;
  scopeLimitationsJson: unknown;
  reason: string;
  executedBy: string;
  createdAt: Date;
  targets: Array<{
    id: string;
    customerCode: string | null;
    customerName: string;
    customerNameAliasesJson: unknown;
    shipmentLineCount: number;
    shippedQty: { toString(): string } | number;
    confirmed: boolean;
    contactable: boolean;
    contactSource: string;
    contactSummary: string | null;
  }>;
}) {
  return {
    id: r.id,
    recallNo: r.recallNo,
    recallType: r.recallType,
    lotId: r.lotId,
    manufacturerCode: r.manufacturerCode,
    itemCode: r.itemCode,
    normalizedLotNo: r.normalizedLotNo,
    asOfAt: r.asOfAt.toISOString(),
    startedAt: r.startedAt.toISOString(),
    completedAt: r.completedAt.toISOString(),
    elapsedMs: r.elapsedMs,
    totalShippedQty: Number(r.totalShippedQty),
    confirmedShippedQty: Number(r.confirmedShippedQty),
    traceCompletenessPct: Number(r.traceCompletenessPct),
    unconfirmedLineCount: r.unconfirmedLineCount,
    totalCustomerCount: r.totalCustomerCount,
    contactableCustomerCount: r.contactableCustomerCount,
    scopeLimitations: Array.isArray(r.scopeLimitationsJson)
      ? (r.scopeLimitationsJson as string[])
      : [],
    reason: r.reason,
    executedBy: r.executedBy,
    createdAt: r.createdAt.toISOString(),
    targets: r.targets.map((t) => ({
      id: t.id,
      customerCode: t.customerCode,
      customerName: t.customerName,
      customerNameAliases: Array.isArray(t.customerNameAliasesJson)
        ? (t.customerNameAliasesJson as string[])
        : [],
      shipmentLineCount: t.shipmentLineCount,
      shippedQty: Number(t.shippedQty),
      confirmed: t.confirmed,
      contactable: t.contactable,
      contactSource: t.contactSource,
      contactSummary: t.contactSummary,
    })),
  };
}

export async function GET(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const url = new URL(req.url);
    const lotId = url.searchParams.get("lotId")?.trim() || "";
    const recallType = url.searchParams.get("recallType")?.trim().toUpperCase() || "";

    const runs = await prisma.recallRun.findMany({
      where: {
        ...(lotId ? { lotId } : {}),
        ...(recallType === "MOCK" || recallType === "ACTUAL" ? { recallType } : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 50,
      include: { targets: { orderBy: { shippedQty: "desc" } } },
    });

    return NextResponse.json({
      runs: runs.map(serializeRun),
    });
  } catch (e) {
    return toM7Response(e);
  }
}

export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  const serverStartedAt = new Date();

  try {
    const body = (await req.json()) as {
      lotId?: string;
      recallType?: string;
      reason?: string;
      asOfAt?: string;
      startedAt?: string;
    };

    const lotId = (body.lotId ?? "").trim();
    const recallType: RecallType =
      body.recallType?.trim().toUpperCase() === "ACTUAL" ? "ACTUAL" : "MOCK";
    const reason =
      (body.reason ?? "").trim() ||
      (recallType === "MOCK" ? "정기 모의회수 훈련" : "실제 회수 개시");

    if (!lotId) {
      return NextResponse.json(
        { code: "INVALID_INPUT", message: "회수 대상 LOT를 선택하세요." },
        { status: 400 }
      );
    }

    const asOfAt =
      body.asOfAt && !Number.isNaN(Date.parse(body.asOfAt))
        ? new Date(body.asOfAt)
        : new Date();
    const startedAt =
      body.startedAt && !Number.isNaN(Date.parse(body.startedAt))
        ? new Date(body.startedAt)
        : serverStartedAt;

    const lot = await prisma.lot.findUnique({ where: { id: lotId } });
    if (!lot) {
      return NextResponse.json(
        { code: "LOT_NOT_FOUND", message: "LOT를 찾을 수 없습니다." },
        { status: 404 }
      );
    }

    // Fetch ONLY shipments uploaded at or before asOfAt (기준 시점 이후 출하는 절대 섞이지 않음)
    const [shipmentLines, vendors] = await Promise.all([
      prisma.shipmentLine.findMany({
        where: {
          batch: {
            manufacturerCode: lot.manufacturerCode,
            uploadedAt: { lte: asOfAt },
          },
          OR: [
            { lotId: lot.id },
            {
              lotId: null,
              ecountItemCode: lot.itemCode,
              lotNo: { equals: lot.normalizedLotNo, mode: "insensitive" },
            },
          ],
        },
        select: {
          id: true,
          lotId: true,
          lotNo: true,
          customerCode: true,
          customerName: true,
          qty: true,
        },
      }),
      prisma.vendor.findMany({
        where: { ecountVendorCode: { not: null } },
        select: {
          ecountVendorCode: true,
          name: true,
          contactPhone: true,
          contactEmail: true,
        },
      }),
    ]);

    const vendorsByEcountCode = new Map<string, EcountVendorContact>();
    for (const v of vendors) {
      if (v.ecountVendorCode) {
        vendorsByEcountCode.set(v.ecountVendorCode.trim(), {
          ecountVendorCode: v.ecountVendorCode.trim(),
          name: v.name,
          contactPhone: v.contactPhone,
          contactEmail: v.contactEmail,
        });
      }
    }

    const computed = computeRecallTargets({
      lotId: lot.id,
      normalizedLotNo: lot.normalizedLotNo,
      shipments: shipmentLines.map((s) => ({
        shipmentLineId: s.id,
        lotId: s.lotId,
        lotNo: s.lotNo,
        customerCode: s.customerCode,
        customerName: s.customerName,
        shippedQty: Number(s.qty),
      })),
      vendorsByEcountCode,
    });

    const completedAt = new Date();
    const elapsedMs = Math.max(0, completedAt.getTime() - startedAt.getTime());

    const dateTag = completedAt.toISOString().slice(0, 10).replace(/-/g, "");
    const suffix = createHash("sha256")
      .update(`${recallType}:${lot.id}:${completedAt.getTime()}:${Math.random()}`)
      .digest("hex")
      .slice(0, 6)
      .toUpperCase();
    const recallNo = `${recallType === "ACTUAL" ? "RECALL" : "MOCK"}-${dateTag}-${suffix}`;

    const created = await prisma.recallRun.create({
      data: {
        recallNo,
        recallType,
        lotId: lot.id,
        manufacturerCode: lot.manufacturerCode,
        itemCode: lot.itemCode,
        normalizedLotNo: lot.normalizedLotNo,
        asOfAt,
        startedAt,
        completedAt,
        elapsedMs,
        totalShippedQty: String(computed.totalShippedQty),
        confirmedShippedQty: String(computed.confirmedShippedQty),
        traceCompletenessPct: String(computed.traceCompletenessPct),
        unconfirmedLineCount: computed.unconfirmedLineCount,
        totalCustomerCount: computed.totalCustomerCount,
        contactableCustomerCount: computed.contactableCustomerCount,
        scopeLimitationsJson: computed.scopeLimitations,
        reason,
        executedBy: user,
        targets: {
          create: computed.targets.map((t) => ({
            customerCode: t.customerCode,
            customerName: t.customerName,
            customerNameAliasesJson: t.customerNameAliases,
            shipmentLineCount: t.shipmentLineCount,
            shippedQty: String(t.shippedQty),
            confirmed: t.confirmed,
            contactable: t.contactable,
            contactSource: t.contactSource,
            contactSummary: t.contactSummary,
          })),
        },
      },
      include: { targets: { orderBy: { shippedQty: "desc" } } },
    });

    return NextResponse.json({ run: serializeRun(created) }, { status: 201 });
  } catch (e) {
    return toM7Response(e);
  }
}
