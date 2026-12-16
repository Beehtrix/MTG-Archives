import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { NotificationDeliveryStatus, type Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { connectorAccess, ConnectorAuthorizationError } from "./scan-connector-auth";
import { connectorChallenge } from "./scan-connector-http";
import { deliveryStatusCounts } from "./notification-delivery";

const scopes = ["archive:read", "admin:deliveries:read"];
const readTool = {
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  _meta: { securitySchemes: [{ type: "oauth2", scopes }] },
};
const id = z.string().min(1).max(200);
const limit = z.number().int().min(1).max(100).default(30);

export function registerAdminDeliveryTools(server: McpServer, db: PrismaClient, token: string) {
  async function read(work: (tx: Prisma.TransactionClient) => Promise<unknown>) {
    try {
      const result = await db.$transaction(async tx => {
        await connectorAccess(tx, token, scopes);
        return work(tx);
      }, { isolationLevel: "RepeatableRead" });
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
    } catch (error) {
      if (error instanceof ConnectorAuthorizationError) {
        return { isError: true, content: [{ type: "text" as const, text: "An administrator must authorize notification delivery health in Admin Mode." }],
          _meta: { "mcp/www_authenticate": [connectorChallenge(error.scopes)] } };
      }
      return { isError: true, content: [{ type: "text" as const, text: "Notification delivery health is unavailable." }] };
    }
  }

  server.registerTool("get_admin_delivery_health", {
    ...readTool,
    description: "Read archive-wide notification delivery counts and paged queue jobs. Counts cover every status for the chosen transport. Filter jobs by status and follow nextBefore in creation order, newest first.",
    inputSchema: {
      transport: z.string().trim().min(1).max(120).optional(), status: z.nativeEnum(NotificationDeliveryStatus).optional(),
      before: z.object({ createdAt: z.string().datetime(), id }).strict().optional(), limit,
    },
  }, ({ transport, status, before, limit }) => read(async tx => {
    const cursor = before && new Date(before.createdAt);
    const [byStatus, matches] = await Promise.all([
      deliveryStatusCounts(tx, transport),
      tx.notificationDeliveryJob.findMany({
        where: { transport, status, ...(before && { OR: [
          { createdAt: { lt: cursor } }, { createdAt: cursor, id: { lt: before.id } },
        ] }) },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: limit + 1,
        select: {
          id: true, transport: true, status: true, attemptCount: true, maxAttempts: true, createdAt: true,
          updatedAt: true, claimedAt: true, claimExpiresAt: true, nextAttemptAt: true, sentAt: true,
        },
      }),
    ]);
    const rows = matches.slice(0, limit), last = rows.at(-1);
    return { byStatus, rows, nextBefore: matches.length > limit && last ? { createdAt: last.createdAt, id: last.id } : null };
  }));

  server.registerTool("list_admin_delivery_attempts", {
    ...readTool, description: "Read the recorded attempt numbers, outcomes and times for one notification delivery job, newest first. Use nextBeforeAttempt to continue.",
    inputSchema: { jobId: id, beforeAttempt: z.number().int().positive().optional(), limit },
  }, ({ jobId, beforeAttempt, limit }) => read(async tx => {
    const job = await tx.notificationDeliveryJob.findUnique({
      where: { id: jobId }, select: {
        id: true, status: true, transport: true, attemptCount: true, maxAttempts: true,
        attempts: { where: { attemptNumber: { lt: beforeAttempt } }, orderBy: { attemptNumber: "desc" }, take: limit + 1,
          select: { attemptNumber: true, status: true, startedAt: true, finishedAt: true } },
      },
    });
    if (!job) return { job: null, rows: [], nextBeforeAttempt: null };
    const { attempts, ...summary } = job;
    return { job: summary, rows: attempts.slice(0, limit), nextBeforeAttempt: attempts.length > limit ? attempts[limit - 1].attemptNumber : null };
  }));
}
