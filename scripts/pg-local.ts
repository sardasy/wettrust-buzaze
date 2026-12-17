import EmbeddedPostgres from "embedded-postgres";
import path from "path";
import fs from "fs";

const DB_NAME = "wettrust_buzaze";
const PORT = 5433;
const DATA_DIR = path.resolve(process.cwd(), ".pgdata");

async function main() {
  const pg = new EmbeddedPostgres({
    databaseDir: DATA_DIR,
    user: "postgres",
    password: "postgres",
    port: PORT,
    persistent: true,
  });

  const pgVersionFile = path.join(DATA_DIR, "PG_VERSION");
  if (!fs.existsSync(pgVersionFile)) {
    console.log(`[pg-local] Initializing PostgreSQL data directory at ${DATA_DIR}...`);
    await pg.initialise();
  }

  console.log(`[pg-local] Starting PostgreSQL on localhost:${PORT}...`);
  await pg.start();

  try {
    await pg.createDatabase(DB_NAME);
    console.log(`[pg-local] Created database "${DB_NAME}".`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!message.includes("already exists")) {
      console.warn(`[pg-local] createDatabase notice: ${message}`);
    }
  }

  console.log(
    `[pg-local] PostgreSQL ready at postgresql://postgres:postgres@localhost:${PORT}/${DB_NAME}`
  );

  const shutdown = async () => {
    console.log("\n[pg-local] Stopping PostgreSQL...");
    await pg.stop();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("[pg-local] Fatal error:", err);
  process.exit(1);
});
