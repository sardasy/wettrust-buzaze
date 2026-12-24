import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { pollMailbox } from "@/modules/m7/order-intake/infra/collector-engine";
import { OrderIntakeError } from "@/modules/m7/order-intake/infra/service";
import { requireM7User, toM7Response } from "@/modules/m7/planning-app/infra/runtime";

export async function POST(req: Request) {
  const user = await requireM7User(req);
  if (user instanceof Response) return user;

  try {
    let mailboxId: string | undefined;
    try {
      const text = await req.text();
      if (text.trim()) {
        const body = JSON.parse(text) as { mailboxId?: string };
        mailboxId = body.mailboxId;
      }
    } catch {
      return NextResponse.json({ code: "INVALID_JSON", message: "요청 JSON 형식이 올바르지 않습니다." }, { status: 400 });
    }

    const mb = mailboxId
      ? await prisma.mailCollectorMailbox.findUnique({ where: { id: mailboxId } })
      : await prisma.mailCollectorMailbox.findFirst({ orderBy: { createdAt: "asc" } });

    if (!mb) {
      return NextResponse.json(
        { code: "MAILBOX_NOT_CONFIGURED", message: "먼저 IMAP 수신함 설정을 저장하세요." },
        { status: 400 }
      );
    }

    const result = await pollMailbox({
      mailboxId: mb.id,
      trigger: "MANUAL",
      actor: user,
    });

    return NextResponse.json(result, {
      status: result.status === "AUTH_ERROR" || result.status === "CONNECTION_ERROR" ? 502 : 200,
    });
  } catch (e) {
    if (e instanceof OrderIntakeError) {
      return NextResponse.json({ code: e.code, message: e.message }, { status: e.status });
    }
    return toM7Response(e);
  }
}
