import { PrismaClient } from "@prisma/client";

const deployExit = Number(process.argv[2]) || 1;
const db = new PrismaClient();
let failed;
try {
  failed = await db.$queryRaw`
    SELECT migration_name FROM "_prisma_migrations"
    WHERE finished_at IS NULL AND rolled_back_at IS NULL
    ORDER BY started_at, id`;
} catch {
  console.error("[entrypoint] Could not read migration history. See the preceding deploy error.");
} finally {
  await db.$disconnect();
}

if (!failed?.length) process.exit(deployExit);

// Keep the failed service inspectable under restart: unless-stopped. Docker can
// stop this process immediately, and no database connection is held while paused.
const keepAlive = setInterval(() => {}, 24 * 60 * 60 * 1000);
for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => clearInterval(keepAlive));

for (const { migration_name } of failed) {
  console.error("[entrypoint] Failed database migration:", JSON.stringify(migration_name));
}
console.error("[entrypoint] Web startup is paused. Preserve a database backup and inspect the failed migration before repairing its marker.");
console.error("[entrypoint] Follow the failed migration recovery steps in docs/UNRAID_UPDATES.md, then restart the web service.");
