import "dotenv/config";
import { prisma } from "../src/lib/prisma";
import { pollMailbox } from "../src/modules/m7/order-intake/infra/collector-engine";

const TICK_MS = 30_000;
const ACTOR = "system:mail-collector";

async function tick() {
  const now = new Date();
  const mailboxes = await prisma.mailCollectorMailbox.findMany({
    where: { enabled: true },
    orderBy: { createdAt: "asc" },
  });

  for (const mb of mailboxes) {
    if (mb.backoffUntil && mb.backoffUntil > now) continue;
    const intervalMs = Math.max(1, mb.pollIntervalMinutes) * 60 * 1000;
    if (mb.lastPollAt && now.getTime() - mb.lastPollAt.getTime() < intervalMs) continue;

    try {
      const res = await pollMailbox({
        mailboxId: mb.id,
        trigger: "SCHEDULED",
        actor: ACTOR,
      });
      console.log(
        `[mail-collector] ${mb.name} (${mb.username}): status=${res.status} fetched=${res.fetchedCount} queued=${res.queuedCount} dup=${res.duplicateCount} failed=${res.failedCount}`
      );
    } catch (e) {
      console.error(`[mail-collector] ${mb.name} unexpected error:`, e);
    }
  }
}

async function main() {
  console.log(`[mail-collector] Worker started (tick=${TICK_MS / 1000}s, actor=${ACTOR})`);
  await tick();
  setInterval(() => {
    void tick();
  }, TICK_MS);
}

main().catch((e) => {
  console.error("[mail-collector] Fatal:", e);
  process.exit(1);
});
