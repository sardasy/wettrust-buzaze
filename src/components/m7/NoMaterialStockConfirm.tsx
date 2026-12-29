"use client";

/** 부자재가 한 행도 없는 재고 파일을 반영하기 전에 확인을 받습니다(ADR-006). */
export function NoMaterialStockConfirm({
  fileName,
  message,
  disabled,
  onCancel,
  onConfirm,
}: {
  fileName: string;
  message: string;
  disabled: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div role="alert" className="w-full rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-950">
      <p className="font-semibold">{fileName}</p>
      <p className="mt-0.5">{message}</p>
      <div className="mt-1.5 flex gap-2">
        <button type="button" onClick={onCancel} className="rounded bg-slate-800 px-2.5 py-1 font-semibold text-white hover:bg-slate-900">
          취소
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={onConfirm}
          className="rounded border border-amber-400 bg-white px-2.5 py-1 font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-40"
        >
          부자재 재고 없이 반영
        </button>
      </div>
    </div>
  );
}
