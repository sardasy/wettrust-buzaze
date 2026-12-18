import { prisma } from "@/lib/prisma";
import { getM7, requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

interface PreviewLineInput {
  finishedItemCode?: string;
  orderQty?: number;
}

const MAX_PREVIEW_LINES = 50;

// POST /api/m7/production-orders/preview -> 확정 전 BOM 소요량 미리보기(저장 없음)
export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;
  try {
    const body = (await req.json()) as { manufacturerId?: string; lines?: PreviewLineInput[] };
    const manufacturerId = (body.manufacturerId || "").trim() || null;
    const lines = (Array.isArray(body.lines) ? body.lines : [])
      .map((l) => ({ finishedItemCode: (l.finishedItemCode || "").trim(), orderQty: Number(l.orderQty) }))
      .filter((l) => l.finishedItemCode && Number.isSafeInteger(l.orderQty) && l.orderQty > 0)
      .slice(0, MAX_PREVIEW_LINES);

    if (lines.length === 0) {
      return Response.json({ products: [], materials: [] });
    }

    const planning = getM7().planning;
    const products = [];
    for (const l of lines) {
      products.push(await planning.previewRequirements({ ...l, manufacturerId }));
    }

    const codes = new Set<string>();
    for (const p of products) {
      codes.add(p.finishedItemCode);
      for (const m of p.lines) codes.add(m.materialItemCode);
    }
    const items = await prisma.item.findMany({
      where: { ecountCode: { in: [...codes] } },
      select: { ecountCode: true, name: true, spec: true },
    });
    const nameOf = new Map(items.map((i) => [i.ecountCode!, { name: i.name, spec: i.spec }]));

    // 같은 자재는 여러 완제품에 걸쳐 합산(단위가 같을 때만)
    const totals = new Map<
      string,
      { materialItemCode: string; unit: string; qty: number; sources: { finishedItemCode: string; qty: number }[] }
    >();
    for (const p of products) {
      for (const m of p.lines) {
        const key = `${m.materialItemCode}\u0001${m.unit}`;
        const cur = totals.get(key) ?? { materialItemCode: m.materialItemCode, unit: m.unit, qty: 0, sources: [] };
        const q = Number(m.qty);
        cur.qty += q;
        cur.sources.push({ finishedItemCode: p.finishedItemCode, qty: q });
        totals.set(key, cur);
      }
    }

    return Response.json({
      products: products.map((p) => ({
        ...p,
        finishedItemName: nameOf.get(p.finishedItemCode)?.name ?? null,
        finishedItemSpec: nameOf.get(p.finishedItemCode)?.spec ?? null,
        lines: p.lines.map((m) => ({
          ...m,
          materialItemName: nameOf.get(m.materialItemCode)?.name ?? null,
          materialItemSpec: nameOf.get(m.materialItemCode)?.spec ?? null,
        })),
      })),
      materials: [...totals.values()]
        .map((t) => ({
          ...t,
          materialItemName: nameOf.get(t.materialItemCode)?.name ?? null,
          materialItemSpec: nameOf.get(t.materialItemCode)?.spec ?? null,
        }))
        .sort((a, b) => a.materialItemCode.localeCompare(b.materialItemCode)),
    });
  } catch (e) {
    return toM7Response(e);
  }
}
