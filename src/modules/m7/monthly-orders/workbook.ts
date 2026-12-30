import { readWorkbook, type Cell } from "../excel-io";
import { orderMonth, type MonthlyEntry } from ".";
import { sha256 } from "../shared/hash";

const text = (value: Cell | undefined) => value === null || value === undefined ? "" : String(value).trim();
const dateString = (value: Cell | undefined) => value instanceof Date ? value.toISOString().slice(0, 10) : text(value);
export const validMonth = (value: string) => /^20\d{2}-(0[1-9]|1[0-2])$/.test(value);
export function validDate(value: string) {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export async function previewLedger(bytes: Uint8Array, month: string) {
  const sheets = await readWorkbook(bytes, { headerRow: { 수주대장: 6, 월관리: 4 }, cellsOnly: true });
  const detail = sheets["수주대장"];
  const months = sheets["월관리"];
  if (!detail || !months) throw new Error("수주대장·월관리 시트가 필요합니다.");
  const required = ["출고예정일", "출고일", "제조소", "지역", "업체", "품목코드", "제품명", "수량", "월 지정", "집계 제외", "원본 위치", "확인 항목"];
  if (required.some((field) => !detail.header.includes(field)) || !months.header.includes("원본 파일 행 합계")) {
    throw new Error("수주관리대장의 머리글을 확인하세요.");
  }
  const source = months.rows.filter(({ cells }) => dateString(cells[months.header.indexOf("월")]).slice(0, 7) === month);
  const expectedQty = source[0]?.cells[months.header.indexOf("원본 파일 행 합계")];
  if (source.length !== 1 || typeof expectedQty !== "number" || !Number.isSafeInteger(expectedQty) || expectedQty < 0) {
    throw new Error("선택 월의 원본 수량 합계가 필요합니다.");
  }
  const rows: MonthlyEntry[] = [];
  const errors: string[] = [];
  const sourceRefs = new Set<string>();
  for (const { rowNumber, cells } of detail.rows) {
    const get = (field: string) => cells[detail.header.indexOf(field)];
    const item = text(get("품목코드"));
    const rawQty = get("수량");
    if (!item && (rawQty === null || rawQty === undefined)) continue;
    const plannedDate = dateString(get("출고예정일")) || null;
    const designatedMonth = dateString(get("월 지정")).slice(0, 7) || null;
    if (orderMonth(plannedDate, designatedMonth) !== month) continue;
    const sourceRef = text(get("원본 위치")) || `${month} 대장 ${rowNumber}행`;
    if (sourceRefs.has(sourceRef) || !item || typeof rawQty !== "number" || !Number.isSafeInteger(rawQty) || rawQty < 0 ||
      (plannedDate && !validDate(plannedDate)) || (designatedMonth && !validMonth(designatedMonth)) ||
      !text(get("업체")) || !text(get("제조소"))) {
      errors.push(`수주대장 ${rowNumber}행의 원본 위치·날짜·업체·제조소·품목·수량을 확인하세요.`);
      continue;
    }
    sourceRefs.add(sourceRef);
    const excluded = text(get("집계 제외"));
    const review = [text(get("확인 항목")), dateString(get("출고일")) && "대장 출고일 있음 · 증빙 확인 필요", excluded].filter(Boolean).join(" / ");
    rows.push({
      id: `ledger:${sha256(`${month}:${sourceRef}`)}`, orderLineId: null, orderNo: null, customerCode: null,
      customer: text(get("업체")), item, name: text(get("제품명")), productionOrderId: null,
      qty: rawQty, unit: "개", plannedDate, designatedMonth, carriedTo: null, region: text(get("지역")),
      manufacturer: text(get("제조소")), cancelled: false,
      exclusion: excluded ? (/중복/.test(excluded) ? "DUPLICATE" : /이월/.test(excluded) && !/취소/.test(excluded) ? "CARRY" : "CANCEL") : null,
      sourceRef, sourceMonth: month, review: review || null,
    });
  }
  if (rows.length === 0) errors.push("선택 월에 수입할 행이 없습니다.");
  const fileHash = sha256(bytes);
  return { rows, errors, expectedQty, fileHash, previewToken: sha256(JSON.stringify([month, fileHash])) };
}
