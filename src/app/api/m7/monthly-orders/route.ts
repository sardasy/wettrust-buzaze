import { z } from "zod";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";
import { summarize, visibleEntries } from "@/modules/m7/monthly-orders";
import { previewLedger } from "@/modules/m7/monthly-orders/workbook";
import { applyMonthlyAction, getMonthlyOrders, importMonthlyLedger, monthlyCandidates, MonthlyError, parseMonth, previewPotentialDuplicates } from "@/modules/m7/monthly-orders/infra/service";
import { writeWorkbook } from "@/modules/m7/excel-io";

const command = z.object({
  action: z.enum(["schedule", "cancel", "duplicate", "carry", "restore", "shipment", "removeShipment", "linkOrder", "close", "reopen"]),
  reason: z.string().trim().min(1).max(500),
  rowId: z.string().max(120).optional(),
  month: z.string().max(7).optional(),
  plannedDate: z.string().max(10).nullable().optional(),
  designatedMonth: z.string().max(7).nullable().optional(),
  region: z.string().trim().max(100).optional(),
  manufacturer: z.string().trim().max(100).optional(),
  target: z.string().max(120).optional(),
  unitConfirmed: z.boolean().optional(),
});

function errorResponse(error: unknown) {
  if (error instanceof MonthlyError) return Response.json({ code: error.code, message: error.message }, { status: error.status });
  return toM7Response(error);
}

export async function GET(req: Request) {
  const actor = await requireM7User(req);
  if (actor instanceof Response) return actor;
  try {
    const params = new URL(req.url).searchParams;
    const candidate = params.get("candidates");
    if (candidate) return Response.json(await monthlyCandidates(candidate));
    const month = parseMonth(params.get("month") ?? "unassigned");
    const view = await getMonthlyOrders(month, params);
    if (params.get("export") !== "xlsx") return Response.json(view);
    const bytes = await writeWorkbook([{
      name: "월별 수주",
      header: ["집계월", "주문번호", "업체", "지역", "제조소", "품목코드", "제품명", "수량", "단위", "출고예정일",
        "지정월", "이월 대상월", "집계 제외", "출고 상태", "실제 출고 증빙", "ECOUNT 대사", "확인 항목", "원본 위치"],
      rows: view.rows.map((row) => [month, row.orderNo, row.customer, row.region, row.manufacturer, row.item, row.name, row.qty, row.unit,
        row.plannedDate, row.designatedMonth, row.carriedTo, row.exclusion, row.shipStatus,
        row.proofs.map((p) => `${p.date} ${p.qty} ${p.unit} ${p.lot ?? ""} ${p.file}`).join(" | "),
        row.proofs.map((p) => p.recon.join(",")).filter(Boolean).join(" | "), row.review, row.sourceRef]),
    }, { name: "합계", header: ["단위", "정상 수량", "제외 수량", "정상 행", "제외 행", "원본 수량", "차이"],
      rows: Object.entries(view.summary.units).map(([unit, qty]) =>
        [unit, qty.includedQty, qty.excludedQty, view.summary.includedCount, view.summary.excludedCount,
          unit === "개" ? view.summary.expectedQty : null, unit === "개" ? view.summary.difference : null]) }]);
    return new Response(new Uint8Array(bytes), { headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="monthly-orders-${month ?? "unassigned"}.xlsx"`,
    } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(req: Request) {
  const actor = await requireM7User(req);
  if (actor instanceof Response) return actor;
  try {
    if (req.headers.get("content-type")?.startsWith("multipart/form-data")) {
      const form = await req.formData();
      const month = parseMonth(String(form.get("month") ?? ""));
      const file = form.get("file");
      if (!month || !(file instanceof File) || file.size > 10 * 1024 * 1024 || !/\.xlsx$/i.test(file.name)) {
        throw new MonthlyError("INVALID_FILE", "집계월과 10MB 이하 수주관리대장(.xlsx)이 필요합니다.");
      }
      const preview = await previewLedger(new Uint8Array(await file.arrayBuffer()), month).catch((error: unknown) => {
        throw new MonthlyError("INVALID_WORKBOOK", error instanceof Error ? error.message : "엑셀을 읽을 수 없습니다.");
      });
      if (form.get("action") === "import") {
        if (form.get("previewToken") !== preview.previewToken) throw new MonthlyError("PREVIEW_CHANGED", "원본 파일을 다시 미리보세요.", 409);
        return Response.json(await importMonthlyLedger(month, file.name, preview, actor));
      }
      const visible = preview.rows.flatMap((row) => visibleEntries(row, month).map((entry) => ({ ...row, ...entry })));
      const potentialDuplicates = await previewPotentialDuplicates(month, visible);
      return Response.json({ ...preview, summary: summarize(visible, preview.expectedQty, month), potentialDuplicates });
    }
    const parsed = command.safeParse(await req.json().catch(() => null));
    if (!parsed.success) throw new MonthlyError("INVALID_ACTION", "작업 종류와 처리 사유를 확인하세요.");
    return Response.json(await applyMonthlyAction(parsed.data, actor));
  } catch (error) {
    return errorResponse(error);
  }
}
