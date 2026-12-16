import { scannerPairingLost } from "./scanner-credential-loss";
import type { PrismaClient } from "@prisma/client";
import { readAcquisitionRow } from "./acquisition-store";
import { z } from "zod";
import { persistScannerStartRetirement, readScannerStartMarker } from "./scanner-control-files";
import { ScannerRunConflict } from "./scanner-errors";
import { scannerTransaction } from "./scanner-store";

export const noFeedObservation = z.object({
  runId: z.string().uuid(),
  observedNoFeed: z.literal(true),
  helperStoppedAndSpoolEmpty: z.literal(true),
}).strict();

export async function settleScannerNoFeed(db: PrismaClient, userId: string, value: unknown) {
  const observation = noFeedObservation.parse(value);
  return scannerTransaction(db, async tx => {
    await tx.$queryRaw`SELECT id FROM "ScannerRun" WHERE id = ${observation.runId} FOR UPDATE`;
    const run = await tx.scannerRun.findUnique({ where: { id: observation.runId },
      include: { acquisitionRun: { include: { session: true } } } });
    if (!run || run.acquisitionRun.session.createdByUserId !== userId) throw new ScannerRunConflict("Capture run unavailable.");
    const session = run.acquisitionRun.session;
    await readAcquisitionRow(tx, { userId, adminMode: false }, session.id, { slotIds: [] });
    const saved = run.reconciliation as { mode?: string } | null;
    if (run.status === "DRAINED" && saved?.mode === "OPERATOR_OBSERVED_NO_FEED")
      return { runId: run.id, settled: true, replay: true };
    const lostPairing = run.status === "STARTED" && await scannerPairingLost(tx, userId, run.agentId);
    if ((!lostPairing && run.status !== "RECONCILIATION") || run.outcome || run.reconciliation || session.deletedAt)
      throw new ScannerRunConflict("Cannot settle this run as an uncertain start.");
    const marker = await readScannerStartMarker(run.id);
    if (!marker || marker.epoch !== run.epoch || marker.executionId !== run.executionId)
      throw new ScannerRunConflict("Cannot verify the saved start identity. Preserve the cards and originals.");
    const latest = await tx.scannerRun.findFirstOrThrow({ where: { acquisitionRunId: run.acquisitionRunId },
      orderBy: { segment: "desc" }, select: { id: true } });
    if (latest.id !== run.id) throw new ScannerRunConflict("Cannot settle an earlier segment after another segment exists.");

    // Stock from previous segments is still reviewable. Every existing photo,
    // candidate and artifact must belong to a slot preceding this segment.
    const [evidence] = await tx.$queryRaw<{ captured: boolean }[]>`
      WITH prior AS (SELECT id FROM "AcquisitionCaptureSlot" WHERE "runId"=${run.acquisitionRunId} AND position<${run.sequenceOffset})
      SELECT EXISTS (SELECT FROM "AcquisitionCaptureSlot" WHERE "runId"=${run.acquisitionRunId} AND position>=${run.sequenceOffset})
        OR EXISTS (SELECT FROM "AcquisitionCandidate" c WHERE c."runId"=${run.acquisitionRunId}
          AND NOT EXISTS (SELECT FROM prior WHERE prior.id=c."physicalId"))
        OR EXISTS (SELECT FROM "AcquisitionArtifact" a WHERE a."runId"=${run.acquisitionRunId}
          AND NOT EXISTS (SELECT FROM "AcquisitionPhoto" p JOIN prior ON prior.id=p."slotId" WHERE p.id=a."sourceId"))
        AS captured`;
    if (evidence.captured) throw new ScannerRunConflict("Cannot settle with no feed because this segment has capture evidence. Keep its originals.");
    const now = new Date();
    await persistScannerStartRetirement(run.id, userId, run.epoch, { action: "OPERATOR_OBSERVED_NO_FEED", ...observation });
    await tx.scannerRun.update({ where: { id: run.id }, data: { status: "DRAINED",
      admissionReleasedAt: run.admissionReleasedAt ?? now, stopRequestedAt: run.stopRequestedAt ?? now,
      reconciliation: { mode: "OPERATOR_OBSERVED_NO_FEED", actorUserId: userId, ...(lostPairing ? { originalPairingLost: true } : {}), observedAt: now.toISOString(), marker, observation } } });
    await tx.acquisitionSession.update({ where: { id: session.id }, data: {
      phase: session.cancelledAt || session.trashedAt || run.segment === 0 ? "CANCELLED" : "COMPLETE",
      scannerReserved: session.cancelledAt || session.trashedAt ? 0 : run.sequenceOffset, revision: { increment: 1 },
    } });
    return { runId: run.id, settled: true, replay: false };
  });
}
