import { approveTransferRecovery, closeInterruptedRun, inspectRecovery } from "../lib/scanner-transfer-recovery";
import { getAcquisitionBatchDashboard } from "../lib/acquisition-batch-dashboard";
import { settleScannerNoFeed } from "../lib/scanner-no-feed";
import { manageAcquisitionBatch } from "../lib/acquisition-batch-lifecycle";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import Module, { createRequire } from "node:module";
import ts from "typescript";
import path from "node:path";
import sharp from "sharp";
import { type PrismaClient } from "@prisma/client";
import { createScannerPairing, claimScannerPairing, recordScannerPulse, revokeScannerAgent } from "../lib/scanner-store";
import { scannerSecret } from "../lib/scanner-protocol";
import { createScannerBatch, claimScannerRun, pollScannerRun, receiveScannerImage,
  finishScannerRun, reconcileScannerBatch, getScannerBatch, findScannerBatchCreation, stopScannerBatch, reportScannerPreflightProblem } from "../lib/scanner-runs";
import { scannerSiteEpoch, scannerStartMarkerExists } from "../lib/scanner-control-files";
import { scannerRunError } from "../lib/scanner-errors";
import { scannerContinuation, currentScannerContinuation } from "../lib/scanner-continuation";
import { beginAcquisitionPhoto, finalizeAcquisitionPhoto, getAcquisitionSession } from "../lib/acquisition-store";
import { captureSummary } from "../lib/acquisition-domain";
import { inspectAcquisitionPhoto, readAcquisitionPhotoBytes, photoDigest } from "../lib/acquisition-files";
import { eligibleScannerOriginals } from "../lib/scanner-retention";
import { purgeCommittedAcquisitionPhotos, purgeTrashedAcquisitionPhotos } from "../lib/acquisition-photo-retention";
import { ensureCorrectionAccount } from "../lib/acquisition-correction-library";

// Real route/parser/auth/store, with only its ambient singleton directed to
// the already-guarded disposable client supplied by the fixture runner.
function scannerRoute(db: PrismaClient) {
  const filename = path.resolve("app/api/scanner-agent/runs/route.ts"), realRequire = createRequire(filename), loaded = new (Module as any)(filename);
  loaded.filename = filename; loaded.paths = (Module as any)._nodeModulePaths(path.dirname(filename));
  loaded.require = (name: string) => name === "@/lib/prisma" ? { prisma: db } :
    realRequire(name.startsWith("@/") ? path.resolve(name.slice(2)) : name);
  loaded._compile(ts.transpileModule(readFileSync(filename, "utf8"), { fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, filename);
  return loaded.exports.POST as (request: Request) => Promise<Response>;
}

// Called only by the opt-in disposable acquisition_* database runner. Transfers
// are generated fixtures: no scanner hardware or recognition accuracy claim.
export async function verifyScannerRuns(db: PrismaClient) {
  const tag = `scanner-runs-${randomUUID()}`, other = `${tag}-other`, locationId = `${tag}-box`;
  const ids = [tag, other], prior = process.env.UPLOADS_DATA_PATH;
  const parent = path.resolve(".local-data"); await mkdir(parent, { recursive: true });
  const root = await mkdtemp(path.join(parent, "scanner-run-db-"));
  process.env.UPLOADS_DATA_PATH = root;
  const actor = { userId: tag, adminMode: false }, epoch = await scannerSiteEpoch();
  const settings = { dpi: 300, widthInches: 2.6, heightInches: 3.6, horizontalPlacement: "Start", duplex: false,
    color: "RGB", autoCrop: false, deskew: false, removeBlank: false };
  const bytes = await sharp({ create: { width: 75, height: 105, channels: 3, background: "white" } }).png().toBuffer();
  const source = { id: "fixture-wia", name: "Fixture source", backend: "fixture", source: "Wia", qualification: "GenericUnqualified" };
  try {
    for (const id of ids) {
      await db.player.create({ data: { id, name: id, displayName: id } });
      await db.user.create({ data: { id, username: id, displayName: id, playerId: id, passwordHash: "fixture-not-login" } });
      // This fixture qualifies ordinary scanner expiry; random-control pinning
      // has deterministic threshold/cap and cleanup coverage in its own suite.
      await db.$transaction(tx => ensureCorrectionAccount(tx, id));
      await db.correctionLibraryAccount.update({ where: { ownerPlayerId: id }, data: { sampleBasisPoints: 0 } });
    }
    await db.inventoryLocation.create({ data: { id: locationId, name: tag, normalizedName: tag, ownerPlayerId: tag, type: "BOX" } });
    async function enroll() {
      const pair = await createScannerPairing(db, tag), agentId = randomUUID(), secret = scannerSecret();
      await claimScannerPairing(db, { version: 1, pairCode: pair.code, agentId, secret, name: "Run fixture" });
      const token = `Bearer ${agentId}.${secret}`;
      await recordScannerPulse(db, token, { version: 1, agentVersion: "fixture", devices: [source] });
      return { agentId, token };
    }
    const first = await enroll(), otherAgent = await enroll();
    const input = { requestKey: randomUUID(), agentId: first.agentId, deviceId: source.id, locationId, section: "",
      quantity: 2, loadedCount: 2, operatorLoadedSimplexFronts: true, settings };
    await assert.rejects(createScannerBatch(db, { userId: other, adminMode: false }, input, epoch));
    await assert.rejects(createScannerBatch(db, actor, { ...input, loadedCount: 3 }, epoch));
    const run = await createScannerBatch(db, actor, input, epoch);
    assert.equal(run.physicalTarget, 2);
    assert.equal((await createScannerBatch(db, actor, input, epoch)).runId, run.runId);
    assert.equal((await pollScannerRun(db, first.token, epoch)).run?.runId, run.runId);
    await assert.rejects(createScannerBatch(db, actor, { ...input, requestKey: randomUUID() }, epoch));
    await assert.rejects(getScannerBatch(db, other, run.runId));
    assert.equal(await findScannerBatchCreation(db, actor, randomUUID()), null);
    await assert.rejects(findScannerBatchCreation(db, { userId: other, adminMode: true }, run.runId));
    await db.scannerAgent.update({ where: { id: first.agentId }, data: { lastSeenAt: new Date(0) } });
    const recovered = await findScannerBatchCreation(db, actor, input.requestKey);
    assert.equal(recovered?.session.id, run.sessionId);
    assert.equal(recovered?.session.run.runId, input.requestKey);
    assert.equal((await db.scannerRun.findUniqueOrThrow({ where: { id: run.runId } })).executionId, null);
    await recordScannerPulse(db, first.token, { version: 1, agentVersion: "fixture", devices: [source] });
    const executionId = randomUUID(), claim = { version: 1, runId: run.runId, epoch, executionId };
    const preflight = { version: 1, runId: run.runId, epoch, code: "SCANNER_UNAVAILABLE" };
    await reportScannerPreflightProblem(db, first.token, preflight, epoch);
    const waiting = await db.scannerRun.findUniqueOrThrow({ where: { id: run.runId } });
    assert.equal(waiting.status, "QUEUED"); assert.equal(waiting.executionId, null); assert.equal(waiting.outcome, null);
    assert.equal(await db.acquisitionPhoto.count({ where: { runId: waiting.acquisitionRunId } }), 0);
    assert.equal(await db.inventoryItem.count({ where: { currentOwnerId: tag } }), 0);
    assert.equal((await getScannerBatch(db, tag, run.runId)).preflightProblem &&
      ((await getScannerBatch(db, tag, run.runId)).preflightProblem as { code: string }).code, preflight.code);
    await reportScannerPreflightProblem(db, first.token, preflight, epoch);
    assert.deepEqual((await db.scannerRun.findUniqueOrThrow({ where: { id: run.runId } })).preflightProblem, waiting.preflightProblem);
    await assert.rejects(reportScannerPreflightProblem(db, otherAgent.token, preflight, epoch));
    await assert.rejects(reportScannerPreflightProblem(db, first.token, { ...preflight, epoch: randomUUID() }, epoch));
    await assert.rejects(reportScannerPreflightProblem(db, first.token, { ...preflight, runId: randomUUID() }, epoch));
    const helperIdentity = { version: 1, payloadKind: "MANAGED_ASSEMBLY", sha256: "a".repeat(64),
      moduleVersionId: randomUUID(), helperVersion: "0.4.4", protocolVersion: "0.3.0-native", naps2SdkVersion: "1.3.0" };
    assert.equal((await pollScannerRun(db, first.token, epoch)).helperIdentityReporting, true);
    const identifiedClaim = { ...claim, helperIdentity };
    const post = scannerRoute(db);
    const claimedResponse = await post(new Request("http://fixture.local/api/scanner-agent/runs", {
      method: "POST", headers: { authorization: first.token, "content-type": "application/json" },
      body: JSON.stringify({ action: "claim", ...identifiedClaim }),
    }));
    assert.equal(claimedResponse.status, 200); assert.equal(claimedResponse.headers.get("cache-control"), "no-store");
    const identifiedAck = await claimedResponse.json();
    assert.equal(identifiedAck.feedAuthorized, true);
    assert.ok("helperIdentity" in identifiedAck); assert.deepEqual(identifiedAck.helperIdentity, helperIdentity);
    const claimed = await db.scannerRun.findUniqueOrThrow({ where: { id: run.runId } });
    assert.deepEqual(claimed.helperIdentity, helperIdentity);
    assert.equal((await getScannerBatch(db, tag, run.runId)).preflightProblem, null);
    await assert.rejects(reportScannerPreflightProblem(db, first.token, preflight, epoch));
    assert.equal((await claimScannerRun(db, first.token, identifiedClaim, epoch)).replay, true);
    for (const key of ["sha256", "moduleVersionId", "helperVersion", "protocolVersion", "naps2SdkVersion"]) {
      const changed = { ...helperIdentity, [key]: key === "sha256" ? "b".repeat(64) : key === "moduleVersionId" ? randomUUID() : "9.9.9" };
      await assert.rejects(claimScannerRun(db, first.token, { ...claim, helperIdentity: changed }, epoch), /helper identity changed/);
    }
    await assert.rejects(claimScannerRun(db, first.token, claim, epoch), /helper identity changed/);
    const conflictingResponse = await post(new Request("http://fixture.local/api/scanner-agent/runs", {
      method: "POST", headers: { authorization: first.token, "content-type": "application/json" },
      body: JSON.stringify({ action: "claim", ...claim, helperIdentity: { ...helperIdentity, sha256: "b".repeat(64) } }),
    }));
    assert.equal(conflictingResponse.status, 409);
    assert.deepEqual(await db.scannerRun.findUniqueOrThrow({ where: { id: run.runId } }), claimed);
    // Latest discovery information is not historical run provenance.
    await recordScannerPulse(db, first.token, { version: 1, agentVersion: "later-pulse-version", devices: [source] });
    await assert.rejects(claimScannerRun(db, first.token, { ...claim, executionId: randomUUID() }, epoch));
    await assert.rejects(claimScannerRun(db, first.token, { ...claim, epoch: randomUUID() }, epoch));
    await assert.rejects(claimScannerRun(db, otherAgent.token, claim, epoch));
    const transfer = (sequence: number) => ({ ...claim, artifactId: randomUUID(), sequence,
      timestamp: new Date().toISOString(), side: "UNKNOWN", physicalBoundary: "UNKNOWN" });
    // Out-of-order delivery still preserves the scanner's sequence; ACK loss
    // reuses the same slot/photo/job and source metadata rather than new copies.
    const t2 = transfer(2), t1 = transfer(1);
    const ack2 = await receiveScannerImage(db, first.token, t2, epoch, bytes, "image/png");
    const ack1 = await receiveScannerImage(db, first.token, t1, epoch, bytes, "image/png");
    assert.deepEqual(await receiveScannerImage(db, first.token, t2, epoch, bytes, "image/png"), ack2);
    assert.equal(ack1.digest, photoDigest(bytes));
    assert.deepEqual(await readAcquisitionPhotoBytes(ack1.photoId, "raw", ack1.digest), bytes);
    await assert.rejects(receiveScannerImage(db, first.token, { ...t2, sequence: 3 }, epoch, bytes, "image/png"));
    await assert.rejects(receiveScannerImage(db, first.token, { ...t2, timestamp: "2026-01-01T00:00:00Z" }, epoch, bytes, "image/png"));
    await assert.rejects(receiveScannerImage(db, otherAgent.token, t1, epoch, bytes, "image/png"));
    await assert.rejects(receiveScannerImage(db, first.token, t1, randomUUID(), bytes, "image/png"));
    const stored = await db.acquisitionPhoto.findUniqueOrThrow({ where: { id: ack1.photoId } });
    assert.equal(stored.inputKind, "CARD_SCAN");
    assert.equal((stored.sourceMetadata as { backend: string }).backend, "fixture");
    assert.deepEqual((stored.sourceMetadata as { helperIdentity: unknown }).helperIdentity, helperIdentity);
    assert.equal(await db.acquisitionProcessingJob.count({ where: { run: { sessionId: run.sessionId }, stage: "photo-canonical-v1" } }), 2);
    // P2/#304: equal bytes from two physical transfers must retain distinct
    // lineage. A fresh client must replay that exact graph, while conflicting
    // bytes for an existing transfer must leave it untouched.
    async function provenance(client: PrismaClient) {
      const acquisitionRunId = stored.runId;
      return {
        photos: await client.acquisitionPhoto.findMany({ where: { runId: acquisitionRunId }, orderBy: { id: "asc" } }),
        slots: await client.acquisitionCaptureSlot.findMany({ where: { runId: acquisitionRunId }, orderBy: { id: "asc" } }),
        artifacts: await client.acquisitionArtifact.findMany({ where: { runId: acquisitionRunId }, orderBy: { id: "asc" } }),
        candidates: await client.acquisitionCandidate.findMany({ where: { runId: acquisitionRunId }, orderBy: { id: "asc" } }),
        observations: await client.acquisitionObservation.findMany({ where: { runId: acquisitionRunId }, orderBy: { id: "asc" } }),
        jobs: await client.acquisitionProcessingJob.findMany({ where: { runId: acquisitionRunId }, orderBy: { id: "asc" } }),
      };
    }
    const captured = await provenance(db);
    for (const rows of Object.values(captured)) assert.equal(rows.length, 2);
    assert.notEqual(ack1.photoId, ack2.photoId);
    for (const [transferInput, ack] of [[t1, ack1], [t2, ack2]] as const) {
      const photo = captured.photos.find(p => p.id === ack.photoId)!;
      const slot = captured.slots.find(s => s.id === photo.slotId)!;
      const artifact = captured.artifacts.find(a => a.sourceId === photo.id)!;
      const candidate = captured.candidates.find(c => c.physicalId === slot.id)!;
      const observation = captured.observations.find(o => o.artifactId === artifact.id)!;
      const job = captured.jobs.find(j => j.artifactId === artifact.id)!;
      assert.equal(slot.requestKey, transferInput.artifactId);
      assert.equal(slot.position, transferInput.sequence - 1);
      assert.equal(photo.uploadKey, transferInput.artifactId);
      assert.equal(photo.digest, ack.digest);
      assert.equal(artifact.digest, photo.digest);
      assert.equal(observation.candidateId, candidate.id);
      assert.equal(job.candidateId, candidate.id);
      assert.equal(job.candidateRevision, candidate.revision);
      assert.equal(job.stage, "photo-canonical-v1");
      assert.equal(job.versionKey, "sharp-0.35.4-orient-1600-v1");
      assert.deepEqual(job.input, { version: 1, photoId: photo.id, digest: photo.digest, inputKind: "CARD_SCAN",
        versions: { pipeline: "orient-1600-v1", runtime: "sharp-0.35.4", model: "none", catalog: "none", index: "none", execution: "CPU" } });
      assert.deepEqual(photo.sourceMetadata, { ...transferInput, backend: source.backend, device: source,
        requestedSettings: settings, negotiatedSettings: "UNKNOWN", helperIdentity });
    }
    const lineageClient = new (db.constructor as typeof PrismaClient)();
    try {
      const freshClaim = await claimScannerRun(lineageClient, first.token, identifiedClaim, epoch);
      assert.ok("helperIdentity" in freshClaim); assert.deepEqual(freshClaim.helperIdentity, helperIdentity);
      assert.deepEqual(await receiveScannerImage(lineageClient, first.token, t1, epoch, bytes, "image/png"), ack1);
      const changedBytes = await sharp({ create: { width: 75, height: 105, channels: 3, background: "black" } }).png().toBuffer();
      await assert.rejects(receiveScannerImage(lineageClient, first.token, t1, epoch, changedBytes, "image/png"), /identity conflict/);
      assert.deepEqual(await provenance(lineageClient), captured);
      assert.deepEqual(await readAcquisitionPhotoBytes(ack1.photoId, "raw", ack1.digest), bytes);
      assert.equal(await lineageClient.inventoryItem.count({ where: { currentOwnerId: tag } }), 0);
    } finally { await lineageClient.$disconnect(); }
    console.log("PASS: scanner transfer/photo/artifact/candidate/canonical job lineage, identical-byte physical identities and fresh-client conflicting replay conservation");
    const outcome = { outcome: "COMPLETED", imageCount: 2, elapsedMs: 1000, knownPhysicalItems: null,
      sourceExhausted: "UNKNOWN", nativeError: null };
    await assert.rejects(finishScannerRun(db, first.token, { ...claim, outcome: { ...outcome, imageCount: 3 } }, epoch));
    await finishScannerRun(db, first.token, { ...claim, outcome }, epoch);
    assert.equal((await finishScannerRun(db, first.token, { ...claim, outcome }, epoch)).status, "DRAINED");
    let state = await getAcquisitionSession(db, actor, run.sessionId);
    assert.equal(captureSummary(state.session).confirmedCandidates, 0);
    assert.ok(state.session.candidates.every(c=>c.input.provisional && c.observations[0].side === "UNKNOWN"));
    const observation = { runId: run.runId, cardsEmitted: 2, feederEmpty: true, transportEmpty: true,
      eachImageIsOneCardFront: true, noJamOrDouble: true };
    await assert.rejects(reconcileScannerBatch(db, other, observation));
    await assert.rejects(reconcileScannerBatch(db, tag, { ...observation, cardsEmitted: 1 }));
    await reconcileScannerBatch(db, tag, observation);
    assert.equal((await reconcileScannerBatch(db, tag, observation)).replay, true);
    state = await getAcquisitionSession(db, actor, run.sessionId);
    assert.equal(captureSummary(state.session).confirmedCandidates, 2);
    assert.equal(state.session.corrections.length, 2);
    assert.equal(await db.inventoryItem.count({ where: { currentOwnerId: tag } }), 0);
    const retention = { version: 1, runId: run.runId, epoch, artifacts: [
      { artifactId: t1.artifactId, photoId: ack1.photoId, digest: ack1.digest },
      { artifactId: t2.artifactId, photoId: ack2.photoId, digest: ack2.digest },
    ] };
    assert.deepEqual((await eligibleScannerOriginals(db, first.token, retention, epoch)).eligible, []);
    await assert.rejects(eligibleScannerOriginals(db, otherAgent.token, retention, epoch));
    await assert.rejects(eligibleScannerOriginals(db, first.token, { ...retention, epoch: randomUUID() }, epoch));
    const slot = await db.acquisitionCaptureSlot.findUniqueOrThrow({ where: {
      runId_requestKey: { runId: (await db.scannerRun.findUniqueOrThrow({ where: { id: run.runId } })).acquisitionRunId,
        requestKey: t1.artifactId } } });
    const candidate = await db.acquisitionCandidate.findFirstOrThrow({ where: { runId: slot.runId,
      physicalId: slot.id } });
    const aged = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    const commit = await db.acquisitionCommit.create({ data: { runId: slot.runId, actorUserId: tag,
      requestKey: randomUUID(), requestDigest: ack1.digest, snapshot: {}, createdAt: aged } });
    await db.acquisitionCommitMember.create({ data: { candidateId: candidate.id,
      runId: slot.runId, commitId: commit.id, inventoryItemId: "retention-fixture", snapshot: {} } });
    await db.acquisitionPhoto.update({ where: { id: ack1.photoId }, data: { purgeAfter: aged } });
    assert.deepEqual((await eligibleScannerOriginals(db, first.token, retention, epoch)).eligible, []);
    assert.deepEqual(await purgeCommittedAcquisitionPhotos(db), { purged: 1, failed: 0 });
    assert.deepEqual((await eligibleScannerOriginals(db, first.token, retention, epoch)).eligible, [t1.artifactId]);
    assert.deepEqual((await eligibleScannerOriginals(db, first.token, { ...retention,
      artifacts: [{ ...retention.artifacts[0], digest: "0".repeat(64) }] }, epoch)).eligible, []);
    assert.deepEqual((await eligibleScannerOriginals(db, first.token, retention, epoch)).eligible, [t1.artifactId]);
    // Normal uncounted feeder runs settle from complete, retained front images.
    // No loaded-card or emitted-card number is supplied by the operator.
    const uncounted = await createScannerBatch(db, actor, { ...input, requestKey: randomUUID(), loadedCount: null }, epoch);
    assert.equal(uncounted.loadedCount, null);
    const uncountedClaim = { ...claim, runId: uncounted.runId, executionId: randomUUID() };
    await claimScannerRun(db, first.token, uncountedClaim, epoch);
    const legacyClaimed = await db.scannerRun.findUniqueOrThrow({ where: { id: uncounted.runId } });
    assert.equal(legacyClaimed.helperIdentity, null);
    assert.equal((await claimScannerRun(db, first.token, uncountedClaim, epoch)).replay, true);
    await assert.rejects(claimScannerRun(db, first.token, { ...uncountedClaim, helperIdentity }, epoch), /helper identity changed/);
    assert.deepEqual(await db.scannerRun.findUniqueOrThrow({ where: { id: uncounted.runId } }), legacyClaimed);
    for (let sequence=1;sequence<=2;sequence++) await receiveScannerImage(db, first.token, {
      ...uncountedClaim, artifactId: randomUUID(), sequence, timestamp: new Date().toISOString(), side: "UNKNOWN", physicalBoundary: "UNKNOWN",
    }, epoch, bytes, "image/png");
    assert.equal((await finishScannerRun(db, first.token, { ...uncountedClaim, outcome: {
      ...outcome, outcome: "SOURCE_EXHAUSTED", sourceExhausted: "REPORTED_EMPTY",
    } }, epoch)).physicalCount, "ASSUMED_FROM_IMAGES");
    assert.equal(((await getScannerBatch(db, tag, uncounted.runId)).reconciliation as { mode: string }).mode, "SCANNER_IMAGE_COUNT");
    assert.equal(captureSummary((await getAcquisitionSession(db, actor, uncounted.sessionId)).session).confirmedCandidates, 2);
    // P2/#304: source exhaustion and derived counters must survive a fresh
    // database client and a lost final acknowledgement, without extra copies.
    const exhaustedSession = await getAcquisitionSession(db, actor, uncounted.sessionId);
    const exhaustedBatch = await getScannerBatch(db, tag, uncounted.runId);
    const reconnect = new (db.constructor as typeof PrismaClient)();
    try {
      assert.equal((await finishScannerRun(reconnect, first.token, {
        ...uncountedClaim, outcome: {
          ...outcome, outcome: "SOURCE_EXHAUSTED", sourceExhausted: "REPORTED_EMPTY",
        },
      }, epoch)).physicalCount, "ASSUMED_FROM_IMAGES");
      const reloaded = await getAcquisitionSession(reconnect, actor, uncounted.sessionId);
      assert.deepEqual(reloaded, exhaustedSession, "reconnect/replayed completion preserves the complete durable session");
      assert.deepEqual(captureSummary(reloaded.session), captureSummary(exhaustedSession.session), "counters recompute identically from persisted candidates");
      assert.deepEqual(await getScannerBatch(reconnect, tag, uncounted.runId), exhaustedBatch, "explicit source exhaustion survives reconnect and lost acknowledgement");
      assert.equal(await reconnect.inventoryItem.count({ where: { currentOwnerId: tag } }), 0);
    } finally {
      await reconnect.$disconnect();
    }
    console.log("PASS: scanner source exhaustion, complete session and derived counts survive reconnect and final ACK replay without Inventory writes");
    assert.equal(await db.inventoryItem.count({ where: { currentOwnerId: tag } }), 0);
    const interrupted = await createScannerBatch(db, actor, { ...input, requestKey: randomUUID(), loadedCount: null }, epoch);
    const interruptedClaim = { ...claim, runId: interrupted.runId, executionId: randomUUID() };
    await claimScannerRun(db, first.token, interruptedClaim, epoch);
    await receiveScannerImage(db, first.token, { ...interruptedClaim, artifactId: randomUUID(), sequence: 1,
      timestamp: new Date().toISOString(), side: "UNKNOWN", physicalBoundary: "UNKNOWN" }, epoch, bytes, "image/png");
    await finishScannerRun(db, first.token, { ...interruptedClaim, outcome: { ...outcome, outcome: "ERROR", imageCount: 1,
      nativeError: { type: "FixtureInterrupted", nativeStatus: 1 } } }, epoch);
    assert.equal((await getScannerBatch(db, tag, interrupted.runId)).reconciliation, null);
    await reconcileScannerBatch(db, tag, { ...observation, runId: interrupted.runId, cardsEmitted: 1 });
    // New batch is allowed only after physical reconciliation. Extra captures
    // remain durable provisional overflow; the software does not truncate them.
    const extraInput = { ...input, requestKey: randomUUID() };
    const extra = await createScannerBatch(db, actor, extraInput, epoch);
    const extraClaim = { ...claim, runId: extra.runId, executionId: randomUUID() };
    await claimScannerRun(db, first.token, extraClaim, epoch);
    await stopScannerBatch(db, tag, extra.runId);
    assert.equal((await pollScannerRun(db, first.token, epoch)).run?.stopRequested, true);
    for (let sequence=1;sequence<=3;sequence++) await receiveScannerImage(db, first.token, {
      ...extraClaim, artifactId: randomUUID(), sequence, timestamp: new Date().toISOString(), side: "UNKNOWN", physicalBoundary: "UNKNOWN",
    }, epoch, bytes, "image/png");
    await finishScannerRun(db, first.token, { ...extraClaim, outcome: { ...outcome, outcome: "DRAINED_AFTER_UNSUPPORTED_STOP", imageCount: 3 } }, epoch);
    const overflow = captureSummary((await getAcquisitionSession(db, actor, extra.sessionId)).session);
    assert.equal(overflow.physicalCandidates, 3); assert.equal(overflow.overflow.length, 1);
    await assert.rejects(reconcileScannerBatch(db, tag, { ...observation, runId: extra.runId, cardsEmitted: 3 }));
    // Roll back DB START state while keeping independent durable evidence.
    const rolled = await createScannerBatch(db, actor, { ...input, agentId: otherAgent.agentId, requestKey: randomUUID() }, epoch);
    const rolledClaim = { ...claim, runId: rolled.runId, executionId: randomUUID() };
    await claimScannerRun(db, otherAgent.token, rolledClaim, epoch);
    await db.scannerRun.update({ where: { id: rolled.runId }, data: { status: "QUEUED", executionId: null } });
    await assert.rejects(stopScannerBatch(db, tag, rolled.runId), /saved or uncertain START evidence/);
    assert.equal((await getScannerBatch(db, tag, rolled.runId)).status, "QUEUED");
    await assert.rejects(reportScannerPreflightProblem(db, otherAgent.token, { ...preflight, runId: rolled.runId }, epoch));
    const fenced = await claimScannerRun(db, otherAgent.token, { ...rolledClaim, helperIdentity }, epoch);
    assert.equal(fenced.feedAuthorized, false); assert.equal(fenced.reconciliationRequired, true);
    assert.equal((await db.scannerRun.findUniqueOrThrow({ where: { id: rolled.runId } })).helperIdentity, null,
      "An uncertain older start marker cannot be backfilled from this retry's helper");
    const observedNoFeed = { runId: rolled.runId, observedNoFeed: true, helperStoppedAndSpoolEmpty: true };
    const rolledDb = await db.scannerRun.findUniqueOrThrow({ where: { id: rolled.runId } });
    await assert.rejects(settleScannerNoFeed(db, other, observedNoFeed));
    await assert.rejects(settleScannerNoFeed(db, tag, { ...observedNoFeed, helperStoppedAndSpoolEmpty: false }));
    const blockedSlot = await db.acquisitionCaptureSlot.create({ data: { runId: rolledDb.acquisitionRunId, requestKey: randomUUID(), position: 0 } });
    await assert.rejects(settleScannerNoFeed(db, tag, observedNoFeed), /capture evidence/);
    await db.acquisitionCaptureSlot.delete({ where: { id: blockedSlot.id } });
    const oldTrash = new Date(Date.now() - 40 * 86400000);
    await manageAcquisitionBatch(db, actor, rolled.sessionId, "trash", oldTrash);
    await purgeTrashedAcquisitionPhotos(db);
    assert.equal((await db.acquisitionSession.findUniqueOrThrow({ where: { id: rolled.sessionId } })).deletedAt, null);
    assert.equal((await settleScannerNoFeed(db, tag, observedNoFeed)).replay, false);
    assert.equal((await settleScannerNoFeed(db, tag, observedNoFeed)).replay, true);
    const settled = await db.scannerRun.findUniqueOrThrow({ where: { id: rolled.runId } });
    assert.equal(settled.outcome, null);
    assert.equal(settled.executionId, rolledClaim.executionId);
    assert.equal((settled.reconciliation as { mode: string }).mode, "OPERATOR_OBSERVED_NO_FEED");
    assert.equal(await scannerStartMarkerExists(rolled.runId), true);
    assert.equal((await db.acquisitionSession.findUniqueOrThrow({ where: { id: rolled.sessionId } })).scannerReserved, 0);
    await assert.rejects(claimScannerRun(db, otherAgent.token, rolledClaim, epoch));
    const fresh = await createScannerBatch(db, actor, { ...input, agentId: otherAgent.agentId, requestKey: randomUUID() }, epoch);
    // Trash can encounter the persisted marker before a helper has retried.
    const freshClaim = { ...rolledClaim, runId: fresh.runId, executionId: randomUUID() };
    await claimScannerRun(db, otherAgent.token, freshClaim, epoch);
    await db.scannerRun.update({ where: { id: fresh.runId }, data: { status: "QUEUED", executionId: null } });
    await manageAcquisitionBatch(db, actor, fresh.sessionId, "trash");
    await settleScannerNoFeed(db, tag, { ...observedNoFeed, runId: fresh.runId });
    const settledBeforeRetry = await db.scannerRun.findUniqueOrThrow({ where: { id: fresh.runId } });
    assert.equal(settledBeforeRetry.executionId, freshClaim.executionId);
    assert.equal(settledBeforeRetry.outcome, null);
    await purgeTrashedAcquisitionPhotos(db);
    assert.ok((await db.acquisitionSession.findUniqueOrThrow({ where: { id: rolled.sessionId } })).deletedAt);
    console.log("PASS: actual claim route persists/echoes immutable helper hash/module/version, known/legacy conflicting replay and uncertain-marker backfill refuse, later pulses cannot rewrite original-source provenance");
    // A destination can change after browser START. Recheck before any motor
    // authorization, and keep pre-start stop distinct from native cancellation.
    const guardedAgent = await enroll();
    await db.inventoryLocation.update({ where: { id: locationId }, data: { storageLayout: { capacity: 2, sections: [] } } });
    const guarded = await createScannerBatch(db, actor, { ...input, agentId: guardedAgent.agentId, requestKey: randomUUID() }, epoch);
    // Seed one ordinary copy after START, keeping the destination revision
    // unchanged, so this exercises fresh occupancy rather than layout fencing.
    const capacityCardId = `${tag}-capacity-card`;
    await db.card.create({ data: { id: capacityCardId, scryfallId: randomUUID(), name: tag,
      typeLine: "Basic Land", setCode: "tst", collectorNumber: "1", rarity: "common" } });
    await db.inventoryItem.create({ data: { cardId: capacityCardId, currentOwnerId: tag,
      originalOpenerId: tag, locationId, quantity: 1, condition: "NM", sourceType: "MANUAL" } });
    const guardedClaim = { ...claim, runId: guarded.runId, executionId: randomUUID() };
    await assert.rejects(claimScannerRun(db, guardedAgent.token, guardedClaim, epoch), (error: unknown) => {
      assert.equal(scannerRunError(error).status, 409);
      assert.match((error as Error).message, /current remaining capacity/);
      return true;
    });
    assert.equal((await db.scannerRun.findUniqueOrThrow({ where: { id: guarded.runId } })).executionId, null);
    await stopScannerBatch(db, tag, guarded.runId);
    const cancelled = await getScannerBatch(db, tag, guarded.runId);
    assert.equal(cancelled.status, "CANCELLED_BEFORE_START");
    assert.equal((cancelled.reconciliation as { mode: string }).mode, "CANCELLED_WITHOUT_START");
    const cancelledRevision = (await getAcquisitionSession(db, actor, guarded.sessionId)).revision;
    await stopScannerBatch(db, tag, guarded.runId);
    assert.equal((await getAcquisitionSession(db, actor, guarded.sessionId)).revision, cancelledRevision);
    assert.equal((await pollScannerRun(db, guardedAgent.token, epoch)).run, null);
    await assert.rejects(claimScannerRun(db, guardedAgent.token, guardedClaim, epoch));
    await assert.rejects(reportScannerPreflightProblem(db, guardedAgent.token, { ...preflight, runId: guarded.runId }, epoch));
    await reconcileScannerBatch(db, tag, { ...observation, runId: guarded.runId, cardsEmitted: 0 });
    await db.inventoryLocation.update({ where: { id: locationId }, data: { storageLayout: { capacity: null, sections: [] } } });
    // A settled no-START cancellation permits another batch without count-entry.
    const next = await createScannerBatch(db, actor, { ...input, loadedCount: null,
      agentId: guardedAgent.agentId, requestKey: randomUUID(), defaults: { finish: "FOIL", condition: "LP" },
      settings: { ...settings, dpi: 600 } }, epoch);
    await assert.rejects(scannerContinuation(db, tag, next.runId), /settle first/);
    await assert.rejects(stopScannerBatch(db, other, next.runId));
    await stopScannerBatch(db, tag, next.runId);
    const continuation = await scannerContinuation(db, tag, next.runId);
    assert.equal(continuation.locationId, locationId); assert.equal(continuation.section, input.section);
    assert.equal(continuation.scanner.agentId, guardedAgent.agentId); assert.equal(continuation.scanner.settings.dpi, 600);
    assert.deepEqual(continuation.defaults, { finish: "NONFOIL", condition: "LP" });
    await assert.rejects(scannerContinuation(db, other, next.runId));
    assert.equal(currentScannerContinuation(continuation, []).setup, null);
    const resumedInput = { ...input, ...continuation.scanner, locationId: continuation.locationId,
      section: continuation.section, defaults: continuation.defaults, quantity: null, requestKey: randomUUID() };
    const resumed = await createScannerBatch(db, actor, resumedInput, epoch);
    assert.notEqual(resumed.sessionId, next.sessionId); assert.notEqual(resumed.runId, next.runId);
    const newSession = await getAcquisitionSession(db, actor, resumed.sessionId);
    assert.deepEqual(newSession.defaults, continuation.defaults);
    assert.deepEqual((await getAcquisitionSession(db, actor, next.sessionId)).defaults, { finish: "FOIL", condition: "LP" });
    assert.equal(newSession.session.artifacts.length, 0); assert.equal(newSession.session.candidates.length, 0);
    assert.equal(newSession.session.target, null);
    await assert.rejects(createScannerBatch(db, actor, { ...resumedInput, defaults: { finish: "NONFOIL", condition: "NM" } }, epoch));
    await stopScannerBatch(db, tag, resumed.runId);
    // Database-only inconsistencies must not assert an unstarted cancellation.
    for (const uncertainty of ["epoch", "execution", "slot"] as const) {
      const helper = await enroll();
      const queued = await createScannerBatch(db, actor, { ...input, loadedCount: null,
        agentId: helper.agentId, requestKey: randomUUID() }, epoch);
      if (uncertainty === "slot") {
        const stored = await db.scannerRun.findUniqueOrThrow({ where: { id: queued.runId } });
        await db.acquisitionCaptureSlot.create({ data: { runId: stored.acquisitionRunId, requestKey: randomUUID(), position: 0 } });
      } else await db.scannerRun.update({ where: { id: queued.runId }, data:
        uncertainty === "epoch" ? { epoch: randomUUID() } : { executionId: randomUUID() } });
      await assert.rejects(stopScannerBatch(db, tag, queued.runId), /saved or uncertain START evidence/);
      assert.equal((await getScannerBatch(db, tag, queued.runId)).reconciliation, null);
      await revokeScannerAgent(db, tag, helper.agentId);
    }
    // Competing helper reports for the same execution have one immutable winner.
    const competing = await enroll();
    const identityRun = await createScannerBatch(db, actor, { ...input, loadedCount: null,
      agentId: competing.agentId, requestKey: randomUUID() }, epoch);
    const competingClaim = { ...claim, runId: identityRun.runId, executionId: randomUUID() };
    const reports = [helperIdentity, { ...helperIdentity, sha256: "b".repeat(64) }];
    const contenders = await Promise.allSettled(reports.map(helperIdentity => claimScannerRun(db, competing.token, { ...competingClaim, helperIdentity }, epoch)));
    assert.equal(contenders.filter(value => value.status === "fulfilled").length, 1);
    const winner = contenders.findIndex(value => value.status === "fulfilled");
    const conflict = contenders[1-winner]; assert.ok(conflict.status === "rejected");
    assert.match(String(conflict.reason), /helper identity changed/);
    assert.deepEqual((await db.scannerRun.findUniqueOrThrow({ where: { id: identityRun.runId } })).helperIdentity, reports[winner]);
    await revokeScannerAgent(db, tag, competing.agentId);
    // Both calls contend on the same run lock. A winning claim may request
    // drain, but can never coexist with CANCELLED_WITHOUT_START reconciliation.
    for (let attempt = 0; attempt < 3; attempt++) {
      const helper = await enroll();
      const queued = await createScannerBatch(db, actor, { ...input, loadedCount: null,
        agentId: helper.agentId, requestKey: randomUUID() }, epoch);
      const racingClaim = { ...claim, runId: queued.runId, executionId: randomUUID() };
      const claiming = () => claimScannerRun(db, helper.token, racingClaim, epoch);
      const stopping = () => stopScannerBatch(db, tag, queued.runId);
      const results = await Promise.allSettled(attempt % 2 ? [stopping(), claiming()] : [claiming(), stopping()]);
      const state = await getScannerBatch(db, tag, queued.runId);
      const claimResult = results[attempt % 2 ? 1 : 0];
      assert.equal(results[attempt % 2 ? 0 : 1].status, "fulfilled");
      if (claimResult.status === "fulfilled") {
        assert.equal("feedAuthorized" in claimResult.value && claimResult.value.feedAuthorized, true);
        assert.equal(state.status, "STARTED"); assert.equal(state.reconciliation, null);
        assert.equal(state.stopRequested, true); assert.equal(await scannerStartMarkerExists(queued.runId), true);
      } else {
        assert.equal(state.status, "CANCELLED_BEFORE_START"); assert.equal(state.executionId, null);
        assert.equal((state.reconciliation as { mode: string }).mode, "CANCELLED_WITHOUT_START");
        assert.equal(await scannerStartMarkerExists(queued.runId), false);
      }
      await revokeScannerAgent(db, tag, helper.agentId);
    }
    assert.equal(await db.inventoryItem.count({ where: { currentOwnerId: tag } }), 1);
    await revokeScannerAgent(db, tag, first.agentId);
    const permanentDenial = (error: unknown) => { assert.equal(scannerRunError(error).status, 403); return true; };
    await assert.rejects(pollScannerRun(db, first.token, epoch), permanentDenial);
    await assert.rejects(reportScannerPreflightProblem(db, first.token, preflight, epoch), permanentDenial);
    await assert.rejects(claimScannerRun(db, first.token, claim, epoch), permanentDenial);
    await assert.rejects(receiveScannerImage(db, first.token, t1, epoch, bytes, "image/png"), permanentDenial);
    await assert.rejects(finishScannerRun(db, first.token, { ...claim, outcome }, epoch), permanentDenial);
    for (const loss of ["revoked", "expired", "password"] as const) {
      const helper = await enroll();
      const batch = await createScannerBatch(db, actor, { ...input, agentId: helper.agentId, requestKey: randomUUID() }, epoch);
      const active = { ...claim, runId: batch.runId, executionId: randomUUID() };
      await claimScannerRun(db, helper.token, active, epoch);
      const observed = { runId: batch.runId, observedNoFeed: true, helperStoppedAndSpoolEmpty: true };
      await db.scannerAgent.update({ where: { id: helper.agentId }, data: { lastSeenAt: new Date(0) } });
      assert.equal((await getScannerBatch(db, tag, batch.runId)).pairingLost, false);
      await assert.rejects(settleScannerNoFeed(db, tag, observed));
      if (loss === "revoked") await revokeScannerAgent(db, tag, helper.agentId);
      else if (loss === "expired") await db.scannerAgent.update({ where: { id: helper.agentId }, data: { expiresAt: new Date(0) } });
      else await db.user.update({ where: { id: tag }, data: { passwordHash: randomUUID() } });
      assert.equal((await getScannerBatch(db, tag, batch.runId)).pairingLost, true);
      await assert.rejects(settleScannerNoFeed(db, other, observed));
      await assert.rejects(settleScannerNoFeed(db, tag, { ...observed, helperStoppedAndSpoolEmpty: false }));
      await assert.rejects(claimScannerRun(db, helper.token, active, epoch));
      await manageAcquisitionBatch(db, actor, batch.sessionId, "trash");
      const dashboard = await getAcquisitionBatchDashboard(db, actor, { view: "trash" });
      assert.equal(dashboard.rows.find(row => row.id === batch.sessionId)?.uncertainScannerRunId, batch.runId);
      assert.equal((await settleScannerNoFeed(db, tag, observed)).replay, false);
      assert.equal((await settleScannerNoFeed(db, tag, observed)).replay, true);
      const closed = await db.scannerRun.findUniqueOrThrow({ where: { id: batch.runId } });
      assert.equal(closed.outcome, null);
      assert.equal((closed.reconciliation as { originalPairingLost: boolean }).originalPairingLost, true);
      assert.equal((await db.acquisitionSession.findUniqueOrThrow({ where: { id: batch.sessionId } })).scannerReserved, 0);
    }
    // A revoked pairing can also have real retained images. A mistaken operator
    // observation must leave the original, the open segment and its reservation intact.
    const capturedHelper = await enroll();
    const capturedBatch = await createScannerBatch(db, actor, { ...input, agentId: capturedHelper.agentId, requestKey: randomUUID() }, epoch);
    const capturedStart = { ...claim, runId: capturedBatch.runId, executionId: randomUUID() };
    await claimScannerRun(db, capturedHelper.token, capturedStart, epoch);
    const retained = await receiveScannerImage(db, capturedHelper.token, { ...transfer(1), ...capturedStart }, epoch, bytes, "image/png");
    await revokeScannerAgent(db, tag, capturedHelper.agentId);
    const held = await db.acquisitionSession.findUniqueOrThrow({ where: { id: capturedBatch.sessionId } });
    await assert.rejects(settleScannerNoFeed(db, tag, { runId: capturedBatch.runId,
      observedNoFeed: true, helperStoppedAndSpoolEmpty: true }), /capture evidence/);
    assert.deepEqual(await readAcquisitionPhotoBytes(retained.photoId, "raw", retained.digest), bytes);
    assert.equal((await db.scannerRun.findUniqueOrThrow({ where: { id: capturedBatch.runId } })).status, "STARTED");
    assert.equal((await db.acquisitionSession.findUniqueOrThrow({ where: { id: capturedBatch.sessionId } })).scannerReserved, held.scannerReserved);
    const replacement = await enroll();
    const secondImage = { ...transfer(2), ...capturedStart };
    await assert.rejects(receiveScannerImage(db, replacement.token, secondImage, epoch, bytes, "image/png"));
    await assert.rejects(inspectRecovery(db, other, capturedBatch.runId));
    await assert.rejects(approveTransferRecovery(db, other, { runId: capturedBatch.runId, agentId: replacement.agentId, helperStopped: true }));
    const before = await inspectRecovery(db, tag, capturedBatch.runId);
    assert.ok("revision" in before);
    assert.deepEqual(before.received, [1]);
    await approveTransferRecovery(db, tag, { runId: capturedBatch.runId, agentId: replacement.agentId, helperStopped: true });
    const instruction = await pollScannerRun(db, replacement.token, epoch);
    assert.equal(instruction.run, null);
    assert.equal(instruction.recovery?.originalAgentId, capturedHelper.agentId);
    assert.deepEqual(instruction.recovery?.received.map(p => [p.photoId, p.sequence]), [[retained.photoId, 1]]);
    await assert.rejects(claimScannerRun(db, replacement.token, capturedStart, epoch));
    await assert.rejects(receiveScannerImage(db, capturedHelper.token, secondImage, epoch, bytes, "image/png"));
    const delivered = await receiveScannerImage(db, replacement.token, secondImage, epoch, bytes, "image/png");
    assert.equal((await receiveScannerImage(db, replacement.token, secondImage, epoch, bytes, "image/png")).photoId, delivered.photoId);
    await assert.rejects(closeInterruptedRun(db, tag, { runId: capturedBatch.runId, revision: before.revision, expectedImages: 3,
      originalsUnavailable: true, helperStopped: true }), /changed/);
    await finishScannerRun(db, replacement.token, { ...capturedStart, outcome }, epoch);
    assert.equal((await finishScannerRun(db, replacement.token, { ...capturedStart, outcome }, epoch)).status, "DRAINED");
    await assert.rejects(receiveScannerImage(db, replacement.token, secondImage, epoch, bytes, "image/png"));
    assert.equal((await pollScannerRun(db, replacement.token, epoch)).recovery, undefined);
    assert.equal((await db.scannerRun.findUniqueOrThrow({ where: { id: capturedBatch.runId } })).agentId, capturedHelper.agentId);
    assert.equal(await db.acquisitionPhoto.count({ where: { run: { sessionId: capturedBatch.sessionId } } }), 2);

    const partialHelper = await enroll();
    const partial = await createScannerBatch(db, actor, { ...input, agentId: partialHelper.agentId, loadedCount: null, requestKey: randomUUID() }, epoch);
    const partialClaim = { ...claim, runId: partial.runId, executionId: randomUUID() };
    await claimScannerRun(db, partialHelper.token, partialClaim, epoch);
    const partialImage = { ...transfer(1), ...partialClaim };
    const original = await receiveScannerImage(db, partialHelper.token, partialImage, epoch, bytes, "image/png");
    // A transfer can lose its connection between durable admission and finalization.
    const inFlight = { ...transfer(2), ...partialClaim };
    const partialRun = await db.scannerRun.findUniqueOrThrow({ where: { id: partial.runId } });
    const pendingSlot = await db.acquisitionCaptureSlot.create({ data: { runId: partialRun.acquisitionRunId,
      requestKey: inFlight.artifactId, position: 1 } });
    const pendingPhoto = await beginAcquisitionPhoto(db, actor, partial.sessionId, { slotId: pendingSlot.id,
      uploadKey: inFlight.artifactId, generation: 0, metadata: await inspectAcquisitionPhoto(bytes, "image/png"),
      inputKind: "CARD_SCAN", sourceMetadata: inFlight });
    await revokeScannerAgent(db, tag, partialHelper.agentId);
    const saved = await inspectRecovery(db, tag, partial.runId);
    assert.ok("revision" in saved);
    assert.equal(saved.pending, 1);
    const close = { runId: partial.runId, revision: saved.revision, expectedImages: 4, helperStopped: true, originalsUnavailable: true };
    await assert.rejects(closeInterruptedRun(db, tag, { ...close, originalsUnavailable: false }));
    await assert.rejects(closeInterruptedRun(db, other, close));
    const receipt = await closeInterruptedRun(db, tag, close);
    assert.deepEqual([receipt.received, receipt.missing], [[1], [2,3,4]]);
    assert.deepEqual(await closeInterruptedRun(db, tag, close), receipt);
    await assert.rejects(finalizeAcquisitionPhoto(db, actor, partial.sessionId, pendingPhoto.id), /closed/);
    assert.equal((await db.acquisitionSession.findUniqueOrThrow({ where: { id: partial.sessionId } })).scannerReleasedSlots, 1);
    assert.deepEqual((await inspectRecovery(db, tag, partial.runId)).closed, receipt);
    await assert.rejects(approveTransferRecovery(db, tag, { runId: partial.runId, agentId: replacement.agentId, helperStopped: true }));
    assert.deepEqual(await readAcquisitionPhotoBytes(original.photoId, "raw", original.digest), bytes);
    assert.equal((await db.acquisitionSession.findUniqueOrThrow({ where: { id: partial.sessionId } })).scannerReserved, 0);
    assert.equal(await db.inventoryItem.count({ where: { currentOwnerId: tag } }), 1);
    console.log("PASS: native claim/replay/restore fencing, scoped originals/sequence/ACK replay, retained overflow, operator counts and server-gated original expiry; no motor or Inventory");
  } finally {
    // Include orphan DRAFT sessions from explicitly rejected/retry creation.
    const where = { run: { session: { createdByUserId: { in: ids } } } };
    await db.scannerRun.deleteMany({ where: { agent: { userId: { in: ids } } } });
    await db.acquisitionCommitMember.deleteMany({ where: { candidate: { run: {
      session: { createdByUserId: { in: ids } } } } } });
    await db.acquisitionCommit.deleteMany({ where });
    await db.acquisitionProcessingJob.deleteMany({ where });
    await db.acquisitionPhoto.deleteMany({ where });
    await db.acquisitionObservation.deleteMany({ where });
    await db.acquisitionCountCorrection.deleteMany({ where });
    await db.acquisitionCandidate.deleteMany({ where });
    await db.acquisitionArtifact.deleteMany({ where });
    await db.acquisitionCaptureSlot.deleteMany({ where });
    await db.acquisitionCommand.deleteMany({ where });
    await db.acquisitionEvent.deleteMany({ where });
    await db.acquisitionRun.deleteMany({ where: { session: { createdByUserId: { in: ids } } } });
    await db.acquisitionSession.deleteMany({ where: { createdByUserId: { in: ids } } });
    await db.scannerPairing.deleteMany({ where: { userId: { in: ids } } });
    await db.scannerAgent.deleteMany({ where: { userId: { in: ids } } });
    await db.inventoryItem.deleteMany({ where: { cardId: `${tag}-capacity-card` } });
    await db.card.deleteMany({ where: { id: `${tag}-capacity-card` } });
    await db.inventoryLocation.deleteMany({ where: { id: locationId } });
    await db.correctionLibraryAccount.deleteMany({ where: { ownerPlayerId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await db.player.deleteMany({ where: { id: { in: ids } } });
    if (prior === undefined) delete process.env.UPLOADS_DATA_PATH; else process.env.UPLOADS_DATA_PATH = prior;
    // Verified mkdtemp path is confined to this repository's private fixture root.
    if (path.dirname(root) !== parent || !path.basename(root).startsWith("scanner-run-db-")) throw new Error("Fixture path escaped");
    await rm(root, { recursive: true, force: true });
  }
}
