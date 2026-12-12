import { storageSectionKey } from "./storage-layout";
import type { PrismaClient } from "@prisma/client";
import { newScanBatchDefaults } from "./acquisition-review";
import { getAcquisitionSession } from "./acquisition-store";
import { getScannerBatch } from "./scanner-runs";
import { scannerSettingsSchema } from "./scanner-run-protocol";
import type { StorageLocation } from "./storage-sections";
import { isPairedProfile } from "./paired-scan-profile";

export async function scannerContinuation(
  db: PrismaClient,
  userId: string,
  runId: string,
) {
  const run = await getScannerBatch(db, userId, runId);
  if (run.series && (run.series.stopped || !run.series.current))
    throw new Error("This section series is stopped or has a newer batch");
  if (
    !run.reconciliation ||
    !["DRAINED", "ERROR", "CANCELLED_BEFORE_START"].includes(run.status)
  )
    throw new Error("Previous scanner batch must settle first");
  if (run.counted && !["COMPLETE", "CANCELLED"].includes(run.phase))
    throw new Error(
      "Refill or end this unfinished batch before selecting the next section",
    );
  const state = await getAcquisitionSession(
    db,
    { userId, adminMode: false },
    run.sessionId,
  );
  return {
    locationId: state.session.placement.locationId,
    section: state.session.placement.section,
    defaults: newScanBatchDefaults(state.defaults),
    ...(run.batchLimit !== null ? { batchLimit: run.batchLimit } : {}),
    ...(run.series
      ? {
          continueFrom: run.runId,
          seriesRootId: run.series.rootRunId,
          previousSessionId: run.sessionId,
        }
      : {}),
    scanner: {
      agentId: run.agentId,
      deviceId: run.deviceId,
      loadedCount: null,
      ...(isPairedProfile(run.scanProfile)
        ? {
            scanProfile: run.scanProfile,
            operatorLoadedBothSides: true as const,
          }
        : { operatorLoadedSimplexFronts: true as const }),
      settings: scannerSettingsSchema.parse(run.settings),
    },
    ...(run.series ? { nextSectionRequired: true } : {}),
  };
}
export type ScannerContinuation = Awaited<
  ReturnType<typeof scannerContinuation>
>;

// Resolve the suggestion against this page's freshly authorized locations.
// It is a form preference, never a copied capacity/ownership snapshot or START.
export function currentScannerContinuation(
  previous: ScannerContinuation,
  locations: StorageLocation[],
) {
  const location = locations.find((l) => l.id === previous.locationId);
  if (!location)
    return {
      setup: null,
      message:
        "Previous destination is unavailable. Choose a destination and scanner below.",
    };
  if (previous.nextSectionRequired)
    return {
      setup: { ...previous, section: "" },
      message:
        "The previous count is complete. Choose the next section, check its available space, then explicitly start a new batch.",
    };
  const section = previous.section;
  if (
    section &&
    !location.sections.some((s) => storageSectionKey(s.name) === storageSectionKey(section)) &&
    !location.defaultSectionNames?.some(name => storageSectionKey(name) === storageSectionKey(section))
  )
    return {
      setup: { ...previous, section: "" },
      message:
        "Previous section is unavailable. Check the destination before starting.",
    };
  return {
    setup: previous,
    message: previous.batchLimit
      ? `Previous ${previous.batchLimit}-card limit and destination are ready. Check the available space and load cards, then explicitly start a new batch.`
      : "Previous destination, scanner settings and batch defaults are ready. Check the available space, load cards, then start.",
  };
}
