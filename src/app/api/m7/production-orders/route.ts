import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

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
    };

    const orderNo = (body.orderNo || "").trim();
    const manufacturerId = (body.manufacturerId || "").trim();
    const finishedItemCode = (body.finishedItemCode || "").trim();
    const orderQty = Number(body.orderQty);
    const dueDate = (body.dueDate || "").trim();
    const orderedOn = (body.orderedOn || new Date().toISOString().slice(0, 10)).trim();

    if (!orderNo || !manufacturerId || !finishedItemCode || !Number.isInteger(orderQty) || orderQty <= 0 || !dueDate) {
      return NextResponse.json(
        { code: "INVALID_INPUT", message: "생산발주번호, 제조소, 완제품 품번, 발주수량(양의 정수), 납기일을 모두 입력하세요." },
        { status: 400 }
      );
    }

    const created = await prisma.productionOrder.create({
      data: {
        orderNo,
        manufacturerId,
        orderedOn: new Date(`${orderedOn}T00:00:00.000Z`),
        createdBy: user,
        lines: {
          create: [
            {
              lineNo: 1,
              finishedItemId: finishedItemCode,
              orderQty,
              dueDate: new Date(`${dueDate}T00:00:00.000Z`),
              status: "DRAFT",
            },
          ],
        },
      },
      include: { lines: true },
    });

    return NextResponse.json(created, { status: 201 });
  } catch (e) {
    return toM7Response(e);
  }
}
