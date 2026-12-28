import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import { kstDate } from "@/modules/m7/shared/time";

export async function GET(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const [transfers, manufacturers, latestRun, items] = await Promise.all([
      prisma.warehouseTransfer.findMany({
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 100,
      }),
      prisma.manufacturer.findMany({
        where: { active: true },
        orderBy: { code: "asc" },
      }),
      prisma.mrpRun.findFirst({
        orderBy: [{ runAt: "desc" }, { id: "desc" }],
        include: { lines: true },
      }),
      prisma.item.findMany({
        where: { ecountCode: { not: null }, isActive: true },
        select: { ecountCode: true, name: true, unit: true, stockUnit: true },
      }),
    ]);

    const mfrById = new Map(manufacturers.map((m) => [m.id, m]));
    const itemByCode = new Map(items.map((i) => [i.ecountCode!, i]));
    const existingByMrpLine = new Set(transfers.map((t) => t.mrpRunLineId).filter(Boolean));

    const recommendations = (latestRun?.lines ?? [])
      .filter((l) => Number(l.transferSuggestedQty) > 0)
      .map((l) => {
        const mfr = mfrById.get(l.manufacturerId);
        const it = itemByCode.get(l.materialItemId);
        return {
          mrpRunLineId: l.id,
          materialItemCode: l.materialItemId,
          materialItemName: it?.name ?? l.materialItemId,
          unit: it?.stockUnit ?? it?.unit ?? "EA",
          manufacturerId: l.manufacturerId,
          manufacturerName: mfr?.name ?? l.manufacturerId,
          toWarehouseCode: mfr?.ecountWarehouseCode ?? "",
          sejongUsableQty: String(l.sejongUsableQty),
          transferSuggestedQty: String(l.transferSuggestedQty),
          needDate: l.needDate ? l.needDate.toISOString().slice(0, 10) : null,
          alreadyCreated: existingByMrpLine.has(l.id),
        };
      });

    return NextResponse.json({
      transfers: transfers.map((t) => ({
        ...t,
        qty: String(t.qty),
        transferDate: t.transferDate.toISOString().slice(0, 10),
        createdAt: t.createdAt.toISOString(),
        exportedAt: t.exportedAt ? t.exportedAt.toISOString() : null,
        manufacturerName: mfrById.get(t.manufacturerId)?.name ?? t.manufacturerId,
      })),
      recommendations,
      manufacturers: manufacturers.filter((m) => m.code !== "SEJONG"),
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
      mrpRunLineIds?: string[];
      manual?: {
        manufacturerId: string;
        materialItemCode: string;
        qty: number;
        transferDate?: string;
        note?: string;
      };
    };

    const today = kstDate(new Date());
    const sejong = await prisma.manufacturer.findFirst({ where: { code: "SEJONG" } });
    const fromWh = sejong?.ecountWarehouseCode ?? "W-SJ";

    if (body.manual) {
      const mfr = await prisma.manufacturer.findUnique({ where: { id: body.manual.manufacturerId } });
      if (!mfr || mfr.code === "SEJONG") {
        return NextResponse.json({ code: "INVALID_MANUFACTURER", message: "유효한 제조소(뉴앤뉴/다이아제약)를 선택하세요." }, { status: 400 });
      }
      const item = await prisma.item.findUnique({ where: { ecountCode: body.manual.materialItemCode.trim() } });
      const qty = Number(body.manual.qty);
      if (!item || !Number.isFinite(qty) || qty <= 0) {
        return NextResponse.json({ code: "INVALID_INPUT", message: "유효한 품목코드와 이동 수량(>0)을 입력하세요." }, { status: 400 });
      }
      const transferDateStr = (body.manual.transferDate || today).trim();
      const transferNo = `TR-${transferDateStr.replace(/-/g, "")}-${Date.now().toString().slice(-4)}`;

      // T10: 세종 가용재고(스냅숏 - 미반영 진행중 이동) 초과 이동을 트랜잭션 직렬화 잠금으로 차단
      const txResult = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`transfer:${fromWh}:${item.ecountCode!}`}))`;
        const latestStock = await tx.stockSnapshotImport.findFirst({
          where: { fileSha256: { not: "M7-INITIAL-EMPTY-STOCK-SNAPSHOT" } },
          orderBy: [{ asOf: "desc" }, { id: "desc" }],
          include: {
            rows: {
              where: { warehouseCode: fromWh, itemCode: item.ecountCode!, usable: true },
            },
          },
        });
        if (latestStock) {
          const snapshotAsOfStr = kstDate(latestStock.asOf);
          const snapshotQty = latestStock.rows.reduce((s, r) => s + Number(r.qty), 0);
          const openTransfers = await tx.warehouseTransfer.findMany({
            where: {
              fromWarehouseCode: fromWh,
              materialItemCode: item.ecountCode!,
              status: { in: ["PLANNED", "EXPORTED"] },
            },
          });
          const reservedQty = openTransfers
            .filter((t) => !(t.status === "EXPORTED" && t.transferDate.toISOString().slice(0, 10) < snapshotAsOfStr))
            .reduce((s, t) => s + Number(t.qty), 0);
          const availableQty = Math.max(0, snapshotQty - reservedQty);
          if (qty > availableQty + 0.0005) {
            return { error: { availableQty, requestedQty: qty } as const };
          }
        }

        const created = await tx.warehouseTransfer.create({
          data: {
            transferNo,
            fromWarehouseCode: fromWh,
            toWarehouseCode: mfr.ecountWarehouseCode,
            manufacturerId: mfr.id,
            materialItemCode: item.ecountCode!,
            materialItemName: item.name,
            qty: String(qty),
            unit: item.stockUnit ?? item.unit ?? "EA",
            transferDate: new Date(`${transferDateStr}T00:00:00.000Z`),
            status: "PLANNED",
            note: body.manual!.note?.trim() || "세종→제조소 수동 창고이동",
            createdBy: user,
          },
        });
        return { created };
      });

      if ("error" in txResult && txResult.error) {
        return NextResponse.json(
          {
            code: "INSUFFICIENT_SEJONG_STOCK",
            message: `세종 가용재고 잔량(${txResult.error.availableQty.toLocaleString("ko-KR")})을 초과하여 이동할 수 없습니다 (요청: ${txResult.error.requestedQty.toLocaleString("ko-KR")}).`,
            availableQty: txResult.error.availableQty,
            requestedQty: txResult.error.requestedQty,
          },
          { status: 409 }
        );
      }
      return NextResponse.json({ created: [txResult.created], skipped: 0 }, { status: 201 });
    }

    const ids = [...new Set((body.mrpRunLineIds ?? []).filter((x) => typeof x === "string" && x.trim()))];
    if (ids.length === 0) {
      return NextResponse.json({ code: "INVALID_INPUT", message: "창고이동 지시를 생성할 MRP 이동 권고를 선택하세요." }, { status: 400 });
    }

    const mrpLines = await prisma.mrpRunLine.findMany({
      where: { id: { in: ids } },
    });
    const mfrs = await prisma.manufacturer.findMany({ where: { active: true } });
    const mfrById = new Map(mfrs.map((m) => [m.id, m]));
    const items = await prisma.item.findMany({
      where: { ecountCode: { in: mrpLines.map((l) => l.materialItemId) } },
    });
    const itemByCode = new Map(items.map((i) => [i.ecountCode!, i]));

    // 항목 3: 교착 방지를 위해 품목코드 순으로 정렬하여 잠금 획득
    const sortedMrpLines = [...mrpLines].sort(
      (a, b) => a.materialItemId.localeCompare(b.materialItemId) || a.id.localeCompare(b.id)
    );

    const txResult = await prisma.$transaction(async (tx) => {
      const created = [];
      let skipped = 0;
      let seq = Date.now() % 10000;

      for (const line of sortedMrpLines) {
        const reqQty = Number(line.transferSuggestedQty);
        if (reqQty <= 0) {
          skipped++;
          continue;
        }
        const mfr = mfrById.get(line.manufacturerId);
        if (!mfr || mfr.code === "SEJONG") {
          skipped++;
          continue;
        }

        // 항목 3 & 4: 품목코드 순 advisory lock 후 기존 mrpRunLineId 중복 선확인(P2002 예외로 트랜잭션 중단 금지)
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`transfer:${fromWh}:${line.materialItemId}`}))`;
        const alreadyTransferred = await tx.warehouseTransfer.findUnique({
          where: { mrpRunLineId: line.id },
          select: { id: true },
        });
        if (alreadyTransferred) {
          skipped++;
          continue;
        }

        const latestStock = await tx.stockSnapshotImport.findFirst({
          where: { fileSha256: { not: "M7-INITIAL-EMPTY-STOCK-SNAPSHOT" } },
          orderBy: [{ asOf: "desc" }, { id: "desc" }],
          include: {
            rows: {
              where: { warehouseCode: fromWh, itemCode: line.materialItemId, usable: true },
            },
          },
        });
        if (latestStock) {
          const snapshotAsOfStr = kstDate(latestStock.asOf);
          const snapshotQty = latestStock.rows.reduce((s, r) => s + Number(r.qty), 0);
          const openTransfers = await tx.warehouseTransfer.findMany({
            where: {
              fromWarehouseCode: fromWh,
              materialItemCode: line.materialItemId,
              status: { in: ["PLANNED", "EXPORTED"] },
            },
          });
          const reservedQty = openTransfers
            .filter((t) => !(t.status === "EXPORTED" && t.transferDate.toISOString().slice(0, 10) < snapshotAsOfStr))
            .reduce((s, t) => s + Number(t.qty), 0);
          const availableQty = Math.max(0, snapshotQty - reservedQty);
          if (reqQty > availableQty + 0.0005) {
            return {
              error: {
                materialItemCode: line.materialItemId,
                availableQty,
                requestedQty: reqQty,
              } as const,
            };
          }
        }

        const item = itemByCode.get(line.materialItemId);
        const transferNo = `TR-${today.replace(/-/g, "")}-${String(++seq).padStart(4, "0")}`;
        const rec = await tx.warehouseTransfer.create({
          data: {
            transferNo,
            fromWarehouseCode: fromWh,
            toWarehouseCode: mfr.ecountWarehouseCode,
            manufacturerId: mfr.id,
            materialItemCode: line.materialItemId,
            materialItemName: item?.name ?? line.materialItemId,
            qty: line.transferSuggestedQty.toString(),
            unit: item?.stockUnit ?? item?.unit ?? "EA",
            transferDate: new Date(`${today}T00:00:00.000Z`),
            status: "PLANNED",
            mrpRunLineId: line.id,
            note: `MRP 세종이동 권고 (필요일 ${line.needDate ? line.needDate.toISOString().slice(0, 10) : "-"})`,
            createdBy: user,
          },
        });
        created.push(rec);
      }
      return { created, skipped };
    });

    if ("error" in txResult && txResult.error) {
      return NextResponse.json(
        {
          code: "INSUFFICIENT_SEJONG_STOCK",
          message: `세종 가용재고 잔량(${txResult.error.availableQty.toLocaleString("ko-KR")})을 초과하여 이동할 수 없습니다 (품목: ${txResult.error.materialItemCode}, 요청: ${txResult.error.requestedQty.toLocaleString("ko-KR")}).`,
          materialItemCode: txResult.error.materialItemCode,
          availableQty: txResult.error.availableQty,
          requestedQty: txResult.error.requestedQty,
        },
        { status: 409 }
      );
    }

    return NextResponse.json({ created: txResult.created, skipped: txResult.skipped }, { status: 201 });
  } catch (e) {
    return toM7Response(e);
  }
}
