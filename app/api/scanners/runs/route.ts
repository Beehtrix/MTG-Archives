import { approveRecovery, approveTransferRecovery, closeRecovery, closeInterruptedRun, inspectRecovery } from "@/lib/scanner-transfer-recovery";
import { noFeedObservation, settleScannerNoFeed } from "@/lib/scanner-no-feed";
import { prisma } from "@/lib/prisma";
import { acquisitionActor, acquisitionError, acquisitionProgressDto } from "@/lib/acquisition-api";
import { getAcquisitionProgress } from "@/lib/acquisition-store";
import { readScannerJson } from "@/lib/scanner-http";
import { scannerSiteEpoch } from "@/lib/scanner-control-files";
import { createScannerBatch, getScannerBatch, findScannerBatchCreation, retireScannerBatchCreation, stopScannerBatch, reconcileScannerBatch, refillScannerBatch, endScannerBatch, stopScannerSeries } from "@/lib/scanner-runs";
import { scannerBatchSchema, scannerReconcileSchema, scannerRefillSchema } from "@/lib/scanner-run-protocol";
import { z } from "zod";
const schema = z.discriminatedUnion("action", [
  scannerBatchSchema.innerType().extend({ action: z.literal("create") }).strict(),
  scannerBatchSchema.innerType().extend({ action: z.literal("retire") }).strict(),
  z.object({ action: z.literal("stop"), runId: z.string().uuid() }).strict(),
  approveRecovery.extend({ action: z.literal("approve-recovery") }).strict(),
  closeRecovery.extend({ action: z.literal("close-interrupted") }).strict(),
  noFeedObservation.extend({ action: z.literal("settle-no-feed") }).strict(),
  scannerReconcileSchema.extend({ action: z.literal("reconcile") }).strict(),
  scannerRefillSchema.extend({ action: z.literal("refill") }).strict(),
  z.object({ action: z.literal("end"), runId: z.string().uuid() }).strict(),
  z.object({ action: z.literal("stop-series"), runId: z.string().uuid() }).strict(),
]);
export const runtime = "nodejs";
export async function GET(request: Request) {
  try {
    const actor = await acquisitionActor(request), params = new URL(request.url).searchParams;
    if (params.has("recovery")) return Response.json(await inspectRecovery(prisma, actor.userId, z.string().uuid().parse(params.get("recovery"))),
      { headers: { "Cache-Control": "no-store" } });
    if (params.has("request")) {
      const state = await findScannerBatchCreation(prisma, actor, z.string().uuid().parse(params.get("request")));
      return Response.json({ found: !!state, progress: state ? acquisitionProgressDto(state) : null },
        { headers: { "Cache-Control": "no-store" } });
    }
    const runId = z.string().uuid().parse(params.get("run"));
    return Response.json(await getScannerBatch(prisma, actor.userId, runId), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return acquisitionError(error); }
}
export async function POST(request: Request) {
  try {
    const actor = await acquisitionActor(request), input = schema.parse(await readScannerJson(request, 4096));
    const { action, ...value } = input;
    if (action === "retire") {
      const result = await retireScannerBatchCreation(prisma, actor, value);
      return Response.json(result.retired ? result : { retired: false,
        progress: acquisitionProgressDto(await getAcquisitionProgress(prisma, actor, result.sessionId)) },
        { headers: { "Cache-Control": "no-store" } });
    }
    if (action === "create") {
      const run = await createScannerBatch(prisma, actor, value, await scannerSiteEpoch());
      return Response.json(acquisitionProgressDto(await getAcquisitionProgress(prisma, actor, run.sessionId)),
        { headers: { "Cache-Control": "no-store" } });
    }
    const result = action === "approve-recovery" ? await approveTransferRecovery(prisma, actor.userId, value) :
      action === "close-interrupted" ? await closeInterruptedRun(prisma, actor.userId, value) :
      action === "settle-no-feed" ? await settleScannerNoFeed(prisma, actor.userId, value) :
      action === "stop-series" ? await stopScannerSeries(prisma, actor.userId, input.runId) :
      action === "refill" ? await refillScannerBatch(prisma, actor.userId, value, await scannerSiteEpoch()) :
      action === "end" ? await endScannerBatch(prisma, actor.userId, input.runId) :
      action === "stop" ? await stopScannerBatch(prisma, actor.userId, input.runId) :
      await reconcileScannerBatch(prisma, actor.userId, value);
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return acquisitionError(error); }
}
