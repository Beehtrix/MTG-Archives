import { setTimeout } from "node:timers/promises";
import { PrismaClient } from "@prisma/client";

// The database may still be recovering when Compose starts the migration job.
// Connect through the same URL and credentials that migrate deploy will use.
const db = new PrismaClient();
try {
  for (let attempt = 0; ; attempt++) {
    try {
      await db.$connect();
      break;
    } catch (error) {
      const code = error.errorCode ?? error.code;
      if (!["P1001", "P1002", "P1017"].includes(code)) {
        console.error("[migration] Cannot connect to the application database.", code ?? "Check DATABASE_URL.");
        process.exitCode = 1;
        break;
      }
      if (attempt % 10 === 0) console.log("[migration] Waiting for the application database to accept connections...");
      await setTimeout(3000);
    }
  }
} finally {
  await db.$disconnect();
}
