import { NextResponse } from "next/server";

function replacer(_key: string, value: unknown): unknown {
  if (typeof value === "bigint") {
    return Number(value);
  }
  return value;
}

export function jsonResponse(data: unknown, status = 200): NextResponse {
  const body = JSON.stringify(data, replacer);
  return new NextResponse(body, {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}
