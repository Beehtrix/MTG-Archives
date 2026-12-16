import { Prisma } from "@prisma/client";
import { sessionCredentialHash } from "./auth-sessions";

// Scope callers to the batch creator before using the original pairing's state.
// An offline helper still has valid credentials and can return with its originals.
export function invalidScannerPairing(passwordHash: string) {
  return Prisma.sql`(agent."revokedAt" IS NOT NULL OR agent."expiresAt" <= CURRENT_TIMESTAMP
    OR agent."credentialHash" <> ${sessionCredentialHash(passwordHash)})`;
}

export async function scannerPairingLost(tx: Prisma.TransactionClient, userId: string, agentId: string) {
  const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { passwordHash: true } });
  const [row] = await tx.$queryRaw<{ lost: boolean }[]>`SELECT ${invalidScannerPairing(user.passwordHash)} AS lost
    FROM "ScannerAgent" agent WHERE agent.id=${agentId} AND agent."userId"=${userId}`;
  return row?.lost === true;
}
