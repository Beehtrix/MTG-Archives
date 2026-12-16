import { Prisma, type PrismaClient } from "@prisma/client";
import { createHash } from "node:crypto";
import { z } from "zod";
import { readAcquisitionRow } from "./acquisition-store";
import { readScannerStartMarker, scannerSiteEpoch, persistScannerStartRetirement } from "./scanner-control-files";
import { invalidScannerPairing, scannerPairingLost } from "./scanner-credential-loss";
import { ScannerRunConflict } from "./scanner-errors";
import { scannerTransaction } from "./scanner-store";

type Tx = Prisma.TransactionClient;
const id = z.string().uuid();
export const approveRecovery = z.object({ runId: id, agentId: id, helperStopped: z.literal(true) }).strict();
export const closeRecovery = z.object({ runId: id, revision: z.string().length(64), expectedImages: z.number().int().min(0).max(5000).nullable(),
  originalsUnavailable: z.literal(true), helperStopped: z.literal(true) }).strict();
const conflict = (message: string) => new ScannerRunConflict(message);
export type RecoveryReceipt = { mode: "OWNER_CLOSED_INTERRUPTED"; runId: string; received: number[]; expectedImages: number | null;
  missing: number[]; pending: number; paired: boolean; observedAt: string };
type Grant = { replacementId: string | null; executionId: string; epoch: string; receipt: RecoveryReceipt | null };
export async function transferGrant(tx: Tx, runId: string) {
  const [grant] = await tx.$queryRaw<Grant[]>`SELECT "replacementId","executionId",epoch,receipt FROM "ScannerTransferRecovery" WHERE "runId"=${runId}`;
  return grant;
}
export async function pendingRecoveryRun(tx: Tx, agentId: string, epoch: string) {
  const [row] = await tx.$queryRaw<{ id: string }[]>`SELECT r.id FROM "ScannerTransferRecovery" g JOIN "ScannerRun" r ON r.id=g."runId"
    WHERE g."replacementId"=${agentId} AND g.epoch=${epoch} AND g."closedAt" IS NULL AND r.status='STARTED'
      AND r."executionId"=g."executionId" AND r.outcome IS NULL ORDER BY g."approvedAt",r.id LIMIT 1`;
  return row?.id;
}
async function ownedRun(tx: Tx, userId: string, runId: string) {
  await tx.$queryRaw`SELECT id FROM "ScannerRun" WHERE id=${runId} FOR UPDATE`;
  const run = await tx.scannerRun.findUnique({ where: { id: runId }, include: { acquisitionRun: { include: { session: true } } } });
  if (!run || run.acquisitionRun.session.createdByUserId !== userId || !run.executionId)
    throw conflict("Scanner recovery is unavailable.");
  const session = run.acquisitionRun.session;
  await tx.$queryRaw`SELECT id FROM "AcquisitionSession" WHERE id=${session.id} FOR UPDATE`;
  await readAcquisitionRow(tx, { userId, adminMode: false }, session.id, { slotIds: [] });
  const grant = await transferGrant(tx, runId);
  if (grant?.receipt) return { run, session, grant };
  const latest = await tx.scannerRun.findFirstOrThrow({ where: { acquisitionRunId: run.acquisitionRunId }, orderBy: { segment: "desc" }, select: { id: true } });
  if (latest.id !== run.id || session.deletedAt || run.reconciliation || !(run.status === "STARTED" || ["ERROR", "DRAINED"].includes(run.status) && grant)
      || !await scannerPairingLost(tx, userId, run.agentId))
    throw conflict("Recovery requires the latest interrupted segment and a lost original pairing.");
  const marker = await readScannerStartMarker(run.id);
  if (!marker || marker.epoch !== run.epoch || marker.executionId !== run.executionId || run.epoch !== await scannerSiteEpoch())
    throw conflict("Cannot verify the original execution. Preserve the images and cards.");
  return { run, session, grant };
}
async function evidence(tx: Tx, run: { id: string; acquisitionRunId: string; sequenceOffset: number }) {
  const photos = await tx.acquisitionPhoto.findMany({ where: { runId: run.acquisitionRunId, sourceMetadata: { path: ["runId"], equals: run.id } },
    select: { id: true, digest: true, ready: true, purgedAt: true, sourceMetadata: true }, orderBy: { id: "asc" } });
  const slots = await tx.acquisitionCaptureSlot.findMany({ where: { runId: run.acquisitionRunId, position: { gte: run.sequenceOffset } },
    select: { id: true, generation: true }, orderBy: { id: "asc" } });
  const received = photos.filter(photo => photo.ready && !photo.purgedAt).map(photo => Number((photo.sourceMetadata as Prisma.JsonObject).sequence));
  if (received.some(n => !Number.isInteger(n) || n < 1 || n > 5000) || new Set(received).size !== received.length)
    throw conflict("The image sequence is ambiguous. Preserve the batch for individual review.");
  received.sort((a, b) => a - b);
  return { received, pending: photos.filter(p => !p.ready).length,
    revision: createHash("sha256").update(JSON.stringify([photos, slots])).digest("hex") };
}
export async function inspectRecovery(db: PrismaClient, userId: string, runId: string) {
  return scannerTransaction(db, async tx => {
    const { run, session, grant } = await ownedRun(tx, userId, runId);
    if (grant?.receipt) return { closed: grant.receipt };
    const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { passwordHash: true } });
    const agents = await tx.$queryRaw<{ id: string; name: string }[]>`SELECT agent.id,agent.name FROM "ScannerAgent" agent
      WHERE agent."userId"=${userId} AND agent.id<>${run.agentId} AND agent."createdAt">=${run.createdAt} AND NOT ${invalidScannerPairing(user.passwordHash)} ORDER BY agent.name,agent.id`;
    return { ...await evidence(tx, run), agents, approvedId: grant?.replacementId ?? null, canUpload: run.status === "STARTED",
      paired: session.scanProfile !== "STANDARD" };
  });
}
export async function approveTransferRecovery(db: PrismaClient, userId: string, value: unknown) {
  const input = approveRecovery.parse(value);
  return scannerTransaction(db, async tx => {
    const { run, grant } = await ownedRun(tx, userId, input.runId);
    const replacement = await tx.scannerAgent.findFirst({ where: { id: input.agentId, userId, createdAt: { gte: run.createdAt } }, select: { id: true } });
    if (grant?.receipt || run.status !== "STARTED" || !replacement || replacement.id === run.agentId || await scannerPairingLost(tx, userId, replacement.id))
      throw conflict("Choose a current pairing for the computer holding the saved images.");
    await tx.$executeRaw`INSERT INTO "ScannerTransferRecovery" ("runId","ownerId","replacementId",epoch,"executionId","approvedAt")
      VALUES (${run.id},${userId},${replacement.id},${run.epoch},${run.executionId},clock_timestamp())
      ON CONFLICT ("runId") DO UPDATE SET "replacementId"=excluded."replacementId","approvedAt"=excluded."approvedAt"`;
    await tx.scannerRun.update({ where: { id: run.id }, data: { stopRequestedAt: run.stopRequestedAt ?? new Date() } });
    return { runId: run.id, approvedId: replacement.id };
  });
}
export async function closeInterruptedRun(db: PrismaClient, userId: string, value: unknown) {
  const input = closeRecovery.parse(value);
  return scannerTransaction(db, async tx => {
    const { run, session, grant } = await ownedRun(tx, userId, input.runId);
    if (grant?.receipt) return grant.receipt;
    const current = await evidence(tx, run);
    if (current.revision !== input.revision) throw conflict("Cannot close because the received images changed. Refresh the recovery details.");
    const lastReceived = current.received.at(-1) ?? 0;
    if (input.expectedImages !== null && input.expectedImages < lastReceived) throw conflict("Choose an expected total at least as high as the last received image number.");
    const count = input.expectedImages ?? lastReceived;
    const received = new Set(current.received);
    const missing = Array.from({ length: count }, (_, i) => i + 1).filter(n => !received.has(n));
    const now = new Date();
    const receipt: RecoveryReceipt = { mode: "OWNER_CLOSED_INTERRUPTED", runId: run.id, received: current.received, expectedImages: input.expectedImages,
      missing, pending: current.pending, paired: session.scanProfile !== "STANDARD", observedAt: now.toISOString() };
    await persistScannerStartRetirement(run.id, userId, run.epoch, { action: "OWNER_CLOSED_INTERRUPTED", executionId: run.executionId });
    await tx.$executeRaw`INSERT INTO "ScannerTransferRecovery" ("runId","ownerId",epoch,"executionId","closedAt",receipt)
      VALUES (${run.id},${userId},${run.epoch},${run.executionId},${now},${JSON.stringify(receipt)}::jsonb)
      ON CONFLICT ("runId") DO UPDATE SET "closedAt"=excluded."closedAt",receipt=excluded.receipt`;
    await tx.scannerRun.update({ where: { id: run.id }, data: { status: "DRAINED", reconciliation: { ...receipt, actorUserId: userId },
      admissionReleasedAt: run.admissionReleasedAt ?? now, stopRequestedAt: run.stopRequestedAt ?? now } });
    const emptySlots = await tx.acquisitionCaptureSlot.count({ where: { runId: run.acquisitionRunId,
      position: { gte: run.sequenceOffset }, photos: { none: { ready: true } } } });
    await tx.acquisitionSession.update({ where: { id: session.id }, data: { phase: session.cancelledAt || session.trashedAt ? "CANCELLED" : "COMPLETE",
      scannerReserved: 0, scannerReleasedSlots: emptySlots, revision: { increment: 1 } } });
    return receipt;
  });
}
