import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import {
  computeCompletedQtyByLotIds,
  type ReleaseNoticeSnapshotRow,
} from "@/modules/m7/release/infra/service";
import { kstDate } from "@/modules/m7/shared/time";

async function buildNoticeWorkbookFromSnapshot(params: {
  noticeKind: string;
  rows: ReleaseNoticeSnapshotRow[];
}): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const isRevocation = params.noticeKind === "REVOCATION";
  const ws = wb.addWorksheet(isRevocation ? "출하허가취소통보" : "출하가능LOT목록");
  ws.addRow(
    isRevocation
      ? [
          "취소통보번호",
          "제조소",
          "품목코드",
          "취소 LOT 번호",
          "생산완료수량",
          "취소(HOLD/FAIL) 일시",
          "판정자",
          "취소 사유",
          "영향 기존 허가통보번호",
        ]
      : [
          "허가통보번호",
          "제조소",
          "품목코드",
          "LOT 번호",
          "생산완료수량",
          "시장출하 판정일시",
          "판정자",
          "판정 사유",
        ]
  );
  ws.getRow(1).font = { bold: true };
  for (const r of params.rows) {
    ws.addRow(
      isRevocation
        ? [
            r.noticeNo,
            r.manufacturerCode,
            r.itemCode,
            r.normalizedLotNo,
            r.totalCompletedQty,
            r.decidedAt,
            r.decidedByName,
            r.reason,
            r.revokedNoticeNos ?? "",
          ]
        : [
            r.noticeNo,
            r.manufacturerCode,
            r.itemCode,
            r.normalizedLotNo,
            r.totalCompletedQty,
            r.decidedAt,
            r.decidedByName,
            r.reason,
          ]
    );
  }
  return new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}

export async function GET(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    const url = new URL(req.url);
    const downloadId = url.searchParams.get("downloadId")?.trim();
    if (downloadId) {
      const notice = await prisma.releaseNotice.findUnique({
        where: { id: downloadId },
      });
      if (!notice) {
        return NextResponse.json(
          { code: "NOT_FOUND", message: "출하 허가 통보를 찾을 수 없습니다." },
          { status: 404 }
        );
      }
      // P1-1: 재다운로드 시 현재 DB 상태를 다시 읽지 않고, 발급 당시 고정된 원본 스냅숏을 그대로 내려준다.
      const snapshotRows = Array.isArray(notice.snapshotRowsJson)
        ? (notice.snapshotRowsJson as unknown as ReleaseNoticeSnapshotRow[])
        : [];
      const bytes = await buildNoticeWorkbookFromSnapshot({
        noticeKind: notice.noticeKind,
        rows: snapshotRows,
      });
      return new NextResponse(Buffer.from(bytes), {
        status: 200,
        headers: {
          "Content-Type":
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": `attachment; filename="${encodeURIComponent(notice.fileName)}"`,
        },
      });
    }

    const notices = await prisma.releaseNotice.findMany({
      orderBy: { generatedAt: "desc" },
      take: 30,
    });
    return NextResponse.json({
      notices: notices.map((n) => ({
        ...n,
        generatedAt: n.generatedAt.toISOString(),
        sentAt: n.sentAt?.toISOString() ?? null,
      })),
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
      manufacturerCode?: string;
      markSent?: boolean;
      note?: string | null;
      issuedAt?: string; // optional ISO timestamp for backdated/test scenarios
    };
    const manufacturerCode = (body.manufacturerCode ?? "").trim();
    if (!manufacturerCode || manufacturerCode === "SEJONG") {
      return NextResponse.json(
        { code: "INVALID_MANUFACTURER", message: "제조소(뉴앤뉴/다이아제약)를 선택하세요." },
        { status: 400 }
      );
    }

    const lots = await prisma.lot.findMany({
      where: { manufacturerCode },
      include: {
        decisions: { orderBy: [{ decidedAt: "desc" }, { id: "desc" }], take: 1 },
      },
      orderBy: [{ itemCode: "asc" }, { normalizedLotNo: "asc" }],
    });

    const passLots = lots.filter((l) => l.decisions[0]?.decision === "PASS");
    if (passLots.length === 0) {
      return NextResponse.json(
        {
          code: "NO_RELEASED_LOTS",
          message: `${manufacturerCode} 제조소에 시장출하 PASS 판정된 LOT가 없습니다.`,
        },
        { status: 400 }
      );
    }

    const completedMap = await computeCompletedQtyByLotIds(
      prisma,
      passLots.map((l) => l.id)
    );

    const dateTag = kstDate(new Date()).replace(/-/g, "");
    const suffix = createHash("sha256")
      .update(`${manufacturerCode}:${Date.now()}:${passLots.map((l) => l.id).join(",")}`)
      .digest("hex")
      .slice(0, 6)
      .toUpperCase();
    const noticeNo = `REL-${dateTag}-${suffix}`;
    const fileName = `출하가능LOT목록_${manufacturerCode}_${noticeNo}.xlsx`;

    const snapshotRows: ReleaseNoticeSnapshotRow[] = passLots.map((l) => ({
      noticeNo,
      noticeKind: "RELEASE",
      manufacturerCode,
      itemCode: l.itemCode,
      normalizedLotNo: l.normalizedLotNo,
      totalCompletedQty: completedMap.get(l.id) ?? 0,
      decidedAt: l.decisions[0]!.decidedAt.toISOString(),
      decidedByName: l.decisions[0]!.decidedByName,
      reason: l.decisions[0]!.reason,
    }));

    const bytes = await buildNoticeWorkbookFromSnapshot({
      noticeKind: "RELEASE",
      rows: snapshotRows,
    });
    const fileSha256 = createHash("sha256").update(bytes).digest("hex");

    const now =
      body.issuedAt && !Number.isNaN(Date.parse(body.issuedAt))
        ? new Date(body.issuedAt)
        : new Date();
    const notice = await prisma.releaseNotice.create({
      data: {
        noticeNo,
        noticeKind: "RELEASE",
        manufacturerCode,
        lotCount: passLots.length,
        lotIdsJson: passLots.map((l) => l.id),
        revokedNoticeIdsJson: [],
        snapshotRowsJson: snapshotRows as unknown as object[],
        fileName,
        fileSha256,
        generatedBy: user,
        generatedAt: now,
        sentAt: body.markSent ? now : null,
        sentBy: body.markSent ? user : null,
        note: body.note?.trim() || null,
      },
    });

    return NextResponse.json(
      {
        notice: {
          ...notice,
          generatedAt: notice.generatedAt.toISOString(),
          sentAt: notice.sentAt?.toISOString() ?? null,
        },
        downloadUrl: `/api/m7/release-notices?downloadId=${notice.id}`,
      },
      { status: 201 }
    );
  } catch (e) {
    return toM7Response(e);
  }
}
