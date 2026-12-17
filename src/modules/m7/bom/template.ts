// BOM 업로드 양식 정의(M7-1 설계 '업로드 검증 규칙').
export const SHEET_BOM = "BOM_업로드";
export const SHEET_MATERIALS = "자재목록";
export const SHEET_CHECK = "확인필요";

export const BOM_HEADER = [
  "완제품 품번", "완제품(규격)", "기준수량(카톤당 포장)", "라인 No.", "포장 단계", "자재 품번", "자재명", "사양", "규격",
  "소요량(기준수량당)", "단위", "손실률(%)", "적용 시작일", "근거 문서/Rev", "비고", "원본 위치",
] as const;

export const COL = Object.fromEntries(BOM_HEADER.map((h, i) => [h, i])) as Record<(typeof BOM_HEADER)[number], number>;

export const MATERIAL_HEADER_REQUIRED = ["자재 품번", "포장 단계", "자재명", "사양", "규격", "단위"] as const;

export type { PackagingStage } from "../shared/stage";
import type { PackagingStage } from "../shared/stage";

export const STAGE_BY_LABEL: Record<string, PackagingStage> = {
  내용물: "CONTENT",
  "1차 용기": "PRIMARY",
  "2차 개별포장지": "POUCH",
  "3차 단상자": "UNIT_BOX",
  "4차 인박스": "INNER_BOX",
  "5차 아웃박스": "OUTER_BOX",
  "출고 단위포장": "SHIPPING_UNIT",
};

export const ALLOWED_UNITS = ["EA", "매", "SET", "g", "mL", "m"] as const;
export const INTEGER_UNITS = new Set(["EA", "매", "SET"]);

/**
 * R13 라인 No. 형식. 설계 원안은 숫자 또는 숫자.숫자였고,
 * v2 양식의 '3-1', '2+3', '5.3+7.2'(58줄)를 받도록 하이픈·더하기 연결을 허용합니다(가정 A30, 기본값).
 */
export const LINE_NO_PATTERN = /^\d+(\.\d+)?([-+]\d+(\.\d+)?)*$/;

export const MAX_DATA_ROWS = 5000;
export const LOSS_RATE_MAX = 20;
