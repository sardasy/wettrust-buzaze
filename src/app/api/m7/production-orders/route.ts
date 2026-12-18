import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

interface LineInput {
  finishedItemCode?: string;
  orderQty?: number;
  dueDate?: string;
}

export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const body = (await req.json()) as {
      orderNo?: string;
      manufacturerId?: string;
      finishedItemCode?: string;
      orderQty?: number;
      dueDate?: string;
      orderedOn?: string;
      lines?: LineInput[];
    };

    const orderNo = (body.orderNo || "").trim();
    const manufacturerId = (body.manufacturerId || "").trim();
    const orderedOn = (body.orderedOn || new Date().toISOString().slice(0, 10)).trim();

    const rawLines: LineInput[] =
      Array.isArray(body.lines) && body.lines.length > 0
        ? body.lines
        : [
            {
              finishedItemCode: body.finishedItemCode,
              orderQty: body.orderQty,
              dueDate: body.dueDate,
            },
          ];

    const normalizedLines = rawLines.map((l, idx) => ({
      lineNo: idx + 1,
      finishedItemId: (l.finishedItemCode || "").trim(),
      orderQty: Number(l.orderQty),
      dueDateStr: (l.dueDate || body.dueDate || "").trim(),
    }));

    if (
      !orderNo ||
      !manufacturerId ||
      normalizedLines.length === 0 ||
      normalizedLines.some(
        (l) => !l.finishedItemId || !Number.isInteger(l.orderQty) || l.orderQty <= 0 || !l.dueDateStr
      )
    ) {
      return NextResponse.json(
        {
          code: "INVALID_INPUT",
          message: "생산발주번호, 제조소, 각 라인의 완제품 품번·발주수량(양의 정수)·납기일을 모두 입력하세요.",
        },
        { status: 400 }
      );
    }

    const existing = await prisma.productionOrder.findUnique({ where: { orderNo } });
    if (existing) {
      return NextResponse.json(
        { code: "DUPLICATE_ORDER_NO", message: `이미 등록된 생산발주번호(${orderNo})입니다.` },
        { status: 409 }
      );
    }

    const created = await prisma.productionOrder.create({
      data: {
        orderNo,
        manufacturerId,
        orderedOn: new Date(`${orderedOn}T00:00:00.000Z`),
        createdBy: user,
        lines: {
          create: normalizedLines.map((l) => ({
            lineNo: l.lineNo,
            finishedItemId: l.finishedItemId,
            orderQty: l.orderQty,
            dueDate: new Date(`${l.dueDateStr}T00:00:00.000Z`),
            status: "DRAFT",
          })),
        },
      },
      include: { lines: true },
    });

    return NextResponse.json(created, { status: 201 });
  } catch (e) {
    return toM7Response(e);
  }
}
