import { NextResponse } from "next/server";
import { getM7, requireM7User, toM7Response, withM7Transaction } from "@/modules/m7/planning-app/infra/runtime";
import { kstDate } from "@/modules/m7/shared/time";

interface LineInput {
  finishedItemCode?: string;
  orderQty?: number;
  dueDate?: string;
}

function parseIsoDateStrict(value: string): Date | null {
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== mo - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return dt;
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
      mode?: "DRAFT" | "CONFIRM";
    };

    if (body.mode !== undefined && body.mode !== "DRAFT" && body.mode !== "CONFIRM") {
      return NextResponse.json({ code: "INVALID_MODE", message: "초안 저장 또는 즉시 확정을 선택하세요." }, { status: 400 });
    }
    const orderNo = (body.orderNo || "").trim();
    const manufacturerId = (body.manufacturerId || "").trim();
    const orderedOnStr = (body.orderedOn || kstDate(new Date())).trim();
    const orderedOnDate = parseIsoDateStrict(orderedOnStr);

    if (!orderedOnDate) {
      return NextResponse.json(
        { code: "INVALID_DATE", message: `발주일 형식이 올바르지 않습니다(${orderedOnStr}). YYYY-MM-DD 형식으로 입력하세요.` },
        { status: 400 }
      );
    }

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

    const normalizedLines = rawLines.map((l, idx) => {
      const dueDateStr = (l.dueDate || body.dueDate || "").trim();
      return {
        lineNo: idx + 1,
        finishedItemId: (l.finishedItemCode || "").trim(),
        orderQty: Number(l.orderQty),
        dueDateStr,
        dueDate: parseIsoDateStrict(dueDateStr),
      };
    });

    if (
      !orderNo ||
      !manufacturerId ||
      normalizedLines.length === 0 ||
      normalizedLines.some(
        (l) => !l.finishedItemId || !Number.isInteger(l.orderQty) || l.orderQty <= 0 || !l.dueDate
      )
    ) {
      return NextResponse.json(
        {
          code: "INVALID_INPUT",
          message: "생산발주번호, 제조소, 각 라인의 완제품 품번·발주수량(양의 정수)·유효한 납기일(YYYY-MM-DD)을 모두 입력하세요.",
        },
        { status: 400 }
      );
    }

    return await withM7Transaction(async (tx) => {
      const mfr = await tx.manufacturer.findUnique({ where: { id: manufacturerId, active: true } });
      if (!mfr) {
        return NextResponse.json(
          { code: "INVALID_MANUFACTURER", message: "존재하지 않는 제조소입니다." },
          { status: 400 }
        );
      }

      const uniqueFgCodes = [...new Set(normalizedLines.map((l) => l.finishedItemId))];
      const validItems = await tx.item.findMany({
        where: { ecountCode: { in: uniqueFgCodes }, isActive: true, kind: "FINISHED" },
        select: { ecountCode: true },
      });
      const validCodeSet = new Set(validItems.map((i) => i.ecountCode!));
      const missingCodes = uniqueFgCodes.filter((c) => !validCodeSet.has(c));
      if (missingCodes.length > 0) {
        return NextResponse.json(
          {
            code: "INVALID_FINISHED_ITEM",
            message: `등록되지 않았거나 완제품(FINISHED)이 아닌 품번이 포함되어 있습니다: ${missingCodes.join(", ")}`,
          },
          { status: 400 }
        );
      }

      const existing = await tx.productionOrder.findUnique({ where: { orderNo } });
      if (existing) {
        return NextResponse.json(
          { code: "DUPLICATE_ORDER_NO", message: `이미 등록된 생산발주번호(${orderNo})입니다.` },
          { status: 409 }
        );
      }

      const created = await tx.productionOrder.create({
        data: {
          orderNo,
          manufacturerId,
          orderedOn: orderedOnDate,
          createdBy: user,
          lines: {
            create: normalizedLines.map((l) => ({
              lineNo: l.lineNo,
              finishedItemId: l.finishedItemId,
              orderQty: l.orderQty,
              dueDate: l.dueDate!,
              status: "DRAFT",
            })),
          },
        },
        include: { lines: true },
      });

      if (body.mode !== "CONFIRM") return NextResponse.json(created, { status: 201 });

      const { planning } = getM7({ tx });
      for (const line of created.lines) await planning.confirmLine(line.id, user);
      const mrp = await planning.runMrp(user);
      const confirmed = await tx.productionOrder.findUniqueOrThrow({
        where: { id: created.id }, include: { lines: { orderBy: { lineNo: "asc" } } },
      });
      return NextResponse.json({ ...confirmed, mrpRunId: mrp.id }, { status: 201 });
    });
  } catch (e) {
    return toM7Response(e);
  }
}
