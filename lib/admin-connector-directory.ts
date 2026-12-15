import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { UserRole, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { connectorAccess, ConnectorAuthorizationError } from "./scan-connector-auth";
import { connectorChallenge } from "./scan-connector-http";

const directoryScopes = ["archive:read", "admin:users:read"];

export function registerAdminDirectoryTool(server: McpServer, db: PrismaClient, token: string) {
  server.registerTool("list_admin_accounts", {
    description: "Read the account directory with explicit administrator permission. Find members by username, display name or linked player, and filter by role or active status. Follow nextAfterId to read another page.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: { securitySchemes: [{ type: "oauth2", scopes: directoryScopes }] },
    inputSchema: {
      search: z.string().trim().min(1).max(120).optional(),
      role: z.nativeEnum(UserRole).optional(),
      active: z.boolean().optional(),
      afterId: z.string().min(1).max(200).optional(),
      limit: z.number().int().min(1).max(100).default(30),
    },
  }, async ({ search, role, active, afterId, limit }) => {
    try {
      const result = await db.$transaction(async tx => {
        await connectorAccess(tx, token, directoryScopes);
        const match = { contains: search, mode: "insensitive" as const };
        const where = {
          role, isActive: active,
          ...(search ? { OR: [{ username: match }, { displayName: match }, { player: { displayName: match } }] } : {}),
        };
        const [totalAccounts, rows] = await Promise.all([
          tx.user.count({ where }),
          tx.user.findMany({
            where: { ...where, id: afterId ? { gt: afterId } : undefined },
            orderBy: { id: "asc" }, take: limit + 1,
            select: {
              id: true, username: true, displayName: true, role: true, isActive: true,
              player: { select: { id: true, displayName: true, active: true } },
            },
          }),
        ]);
        return { totalAccounts, rows: rows.slice(0, limit), nextAfterId: rows.length > limit ? rows[limit - 1].id : null };
      }, { isolationLevel: "RepeatableRead" });
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    } catch (error) {
      if (error instanceof ConnectorAuthorizationError) {
        return { isError: true, content: [{ type: "text", text: "An administrator must authorize directory access in Admin Mode." }],
          _meta: { "mcp/www_authenticate": [connectorChallenge(error.scopes)] } };
      }
      return { isError: true, content: [{ type: "text", text: "The account directory is unavailable." }] };
    }
  });
}
