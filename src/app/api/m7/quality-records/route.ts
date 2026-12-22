import { isValidIsoDate } from "@/lib/date-validation";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import { kstDate } from "@/modules/m7/shared/time";

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const type = url.searchParams.get("recordType");
    const [records, manufacturers, prodLines] = await Promise.all([
      prisma.qualityInspectionRecord.findMany({
        where:
          type === "RECEIPT_CONFIRMATION" || type === "INSPECTION_RESULT"
            ? { recordType: type }
            : undefined,
        orderBy: [{ inspectedOn: "desc" }, { recordedAt: "desc" }],
        take: 100,
      }),
      prisma.manufacturer.findMany({
        where: { active: true, code: { not: "SEJONG" } },
        orderBy: { code: "asc" },
        select: { id: true, code: true, name: true, ecountWarehouseCode: true },
      }),
      prisma.productionOrderLine.findMany({
        where: { status: { in: ["CONFIRMED", "IN_PRODUCTION", "COMPLETED"] } },
        orderBy: [{ dueDate: "desc" }, { id: "desc" }],
        take: 40,
        include: {
          order: {
            select: {
              orderNo: true,
              manufacturer: { select: { code: true, name: true } },
            },
          },
          completions: {
            orderBy: { completedOn: "desc" },
            select: { qty: true, lotNo: true },
          },
        },
      }),
    ]);

    const fgCodes = Array.from(new Set(prodLines.map((l) => l.finishedItemId)));
    const fgItems = fgCodes.length
      ? await prisma.item.findMany({
          where: { ecountCode: { in: fgCodes } },
          select: { ecountCode: true, name: true, spec: true },
        })
      : [];
    const fgByCode = new Map(fgItems.map((i) => [i.ecountCode!, i]));

    const presets = prodLines.map((l) => {
      const completedQty = l.completions.reduce((s, c) => s + Number(c.qty), 0);
      const latestLot = l.completions.find((c) => c.lotNo)?.lotNo ?? "";
      const item = fgByCode.get(l.finishedItemId);
      const itemName = item ? `${item.name}${item.spec ? ` (${item.spec})` : ""}` : l.finishedItemId;
      return {
        id: l.id,
        label: `${l.order.orderNo} · ${l.order.manufacturer.name} · ${itemName} (${completedQty > 0 ? `완료 ${completedQty.toLocaleString()} / ` : ""}발주 ${Number(l.orderQty).toLocaleString()} EA)`,
        manufacturerCode: l.order.manufacturer.code,
        productionOrderNo: l.order.orderNo,
        itemCode: l.finishedItemId,
        itemName,
        qty: completedQty > 0 ? completedQty : Number(l.orderQty),
        lotNo: latestLot,
      };
    });

    return NextResponse.json({
      records: records.map((r) => ({
        ...r,
        qty: r.qty !== null ? String(r.qty) : null,
        inspectedOn: r.inspectedOn.toISOString().slice(0, 10),
        recordedAt: r.recordedAt.toISOString(),
      })),
      manufacturers,
      presets,
    });
  } catch (e) {
    return toM7Response(e);
  }
}

export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const body = (await req.json()) as {
      recordType?: "RECEIPT_CONFIRMATION" | "INSPECTION_RESULT";
      manufacturerCode?: string;
      productionOrderNo?: string | null;
      itemCode?: string;
      itemName?: string;
      lotNo?: string | null;
      qty?: number | null;
      unit?: string | null;
      inspectedOn?: string;
      result?: "PENDING" | "PASS" | "HOLD" | "FAIL";
      documentName?: string | null;
      note?: string | null;
    };

    const recordType = body.recordType === "INSPECTION_RESULT" ? "INSPECTION_RESULT" : "RECEIPT_CONFIRMATION";
    const manufacturerCode = (body.manufacturerCode || "").trim();
    const itemCode = (body.itemCode || "").trim();
    const itemName = (body.itemName || "").trim() || itemCode;
    const inspectedOn = (body.inspectedOn || kstDate(new Date())).trim();
    const result =
      body.result === "PASS" || body.result === "HOLD" || body.result === "FAIL" ? body.result : "PENDING";

    if (!manufacturerCode || !itemCode || !isValidIsoDate(inspectedOn)) {
      return NextResponse.json(
        { code: "INVALID_INPUT", message: "제조소, 품목코드, 유효한 일자(YYYY-MM-DD)를 입력하세요." },
        { status: 400 }
      );
    }

    const created = await prisma.qualityInspectionRecord.create({
      data: {
        recordType,
        manufacturerCode,
        productionOrderNo: body.productionOrderNo?.trim() || null,
        itemCode,
        itemName,
        lotNo: body.lotNo?.trim() || null,
        qty: body.qty !== undefined && body.qty !== null && Number.isFinite(Number(body.qty)) ? String(body.qty) : null,
        unit: body.unit?.trim() || "EA",
        inspectedOn: new Date(`${inspectedOn}T00:00:00.000Z`),
        result,
        documentName: body.documentName?.trim() || null,
        note: body.note?.trim() || null,
        recordedBy: user,
      },
    });

    return NextResponse.json(
      {
        ...created,
        qty: created.qty !== null ? String(created.qty) : null,
        inspectedOn: created.inspectedOn.toISOString().slice(0, 10),
        recordedAt: created.recordedAt.toISOString(),
      },
      { status: 201 }
    );
  } catch (e) {
    return toM7Response(e);
  }
}

export async function PATCH(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const body = (await req.json()) as {
      id?: string;
      result?: "PENDING" | "PASS" | "HOLD" | "FAIL";
      note?: string | null;
    };
    if (!body.id || !body.result) {
      return NextResponse.json({ code: "INVALID_INPUT", message: "레코드 ID와 판정 결과를 입력하세요." }, { status: 400 });
    }
    const updated = await prisma.qualityInspectionRecord.update({
      where: { id: body.id },
      data: {
        result: body.result,
        ...(body.note !== undefined ? { note: body.note } : {}),
        recordedBy: user,
      },
    });
    return NextResponse.json(updated);
  } catch (e) {
    return toM7Response(e);
  }
}
