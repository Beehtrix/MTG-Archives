import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient, type Prisma } from "@prisma/client";
import { createOrReuseImportResolutionJob, processImportResolutionJob } from "../lib/import-resolution-job";
import { commitImportBatch, ImportCommitInterrupted, ImportLocationReviewRequired, reviewImportLocations } from "../lib/import-commit";
import { undoInventoryImport } from "../lib/import-undo";
import { verifyInventoryReceipts } from "./verify-inventory-receipts";
import { verifyInventoryCapacity } from "./verify-inventory-capacity";

// Explicitly opt in on a disposable database. All fixtures are owned by this run.
if (process.env.MTG_LOCAL_PILOT_TEST !== "1")
  throw new Error("Requires MTG_LOCAL_PILOT_TEST=1 and a disposable database.");
const db = new PrismaClient();
const tag = `import-integrity-${randomUUID()}`;
const ownerId = tag + "-owner",
  openerId = tag + "-opener",
  userId = tag + "-user",
  cardId = tag + "-card";
const locationId = tag + "-location";
const input = {
  actingUserId: userId,
  playerId: ownerId,
  isAdmin: false,
  destinationLocationId: locationId,
  destinationLocationSection: "Fallback",
};

async function batch(
  policy = "add",
  rows: { quantity: number; status?: string; section?: string }[] = [
    { quantity: 2 },
    { quantity: 3 },
  ],
) {
  return db.importBatch.create({
    data: {
      filename: tag + ".csv",
      importType: `inventory_csv:${policy}`,
      selectedPlayerId: ownerId,
      selectedOriginalOpenerId: openerId,
      createdByUserId: userId,
      status: "PREVIEW",
      totalRows: rows.length,
      items: {
        create: rows.map((row, index) => ({
          rowNumber: index + 2,
          status: row.status || "matched",
          cardPrintingId: cardId,
          parsedCondition: "NM",
          parsedFoilStatus: "ETCHED",
          rawRowJson: {},
          parsedRowJson: {
            quantity: row.quantity,
            name: tag,
            foilStatus: "ETCHED",
            condition: "NM",
            language: "EN",
            notes: "CSV note",
            ...(row.section
              ? {
                  locationName: "Integrity shelf",
                  locationSection: row.section,
                }
              : {}),
          },
        })),
      },
    },
  });
}
const total = async () =>
  (
    await db.inventoryItem.aggregate({
      where: { currentOwnerId: ownerId },
      _sum: { quantity: true },
    })
  )._sum.quantity ?? 0;
const audits = () =>
  db.inventoryAuditLog.count({ where: { changedByUserId: userId } });
const rows = (id: string) =>
  db.importBatchItem.findMany({
    where: { importBatchId: id },
    orderBy: { rowNumber: "asc" },
  });

// Force two initial reads to share the pre-commit snapshot; retries pass through.
function concurrentClient() {
  let reads = 0,
    release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return db.$extends({
    query: {
      importBatch: {
        async findUnique({ args, query }) {
          const result = await query(args);
          if (++reads <= 2) {
            if (reads === 2) release();
            await gate;
          }
          return result;
        },
      },
    },
  }) as unknown as PrismaClient;
}

async function run() {
  await verifyInventoryCapacity(db);
  await verifyInventoryReceipts(db);
  await db.player.createMany({
    data: [
      { id: ownerId, name: ownerId, displayName: ownerId },
      { id: openerId, name: openerId, displayName: openerId },
    ],
  });
  await db.user.create({
    data: {
      id: userId,
      username: userId,
      displayName: userId,
      passwordHash: "not-a-login-hash",
      playerId: ownerId,
      role: "ADMIN",
    },
  });
  await db.card.create({
    data: {
      id: cardId,
      scryfallId: randomUUID(),
      name: tag,
      typeLine: "Basic Land",
      setCode: "tst",
      collectorNumber: "1",
      rarity: "common",
    },
  });
  await db.inventoryLocation.create({
    data: {
      id: locationId,
      name: "Integrity shelf",
      normalizedName: "integrity shelf",
      ownerPlayerId: ownerId,
    },
  });
  const original = await db.inventoryItem.create({
    data: {
      currentOwnerId: ownerId,
      originalOpenerId: openerId,
      cardId,
      quantity: 4,
      foil: true,
      foilStatus: "ETCHED",
      condition: "NM",
      language: "EN",
      locationId,
      locationSection: "Fallback",
      notes: "Original note",
      sourceType: "MANUAL",
    },
  });

  const first = await batch();
  const concurrent = concurrentClient();
  const results = await Promise.all([
    commitImportBatch(concurrent, { ...input, batchId: first.id }),
    commitImportBatch(concurrent, { ...input, batchId: first.id }),
  ]);
  assert.equal(
    results.reduce((sum, result) => sum + result.committedRows, 0),
    2,
  );
  assert.equal(await total(), 9);
  assert.equal(await audits(), 2);
  assert.equal(
    (await commitImportBatch(db, { ...input, batchId: first.id }))
      .committedRows,
    0,
  );
  const committed = await rows(first.id);
  assert.deepEqual(
    committed.map((row) => [row.beforeQuantity, row.afterQuantity]),
    [
      [0, 2],
      [2, 5],
    ],
  );
  assert.ok(
    committed.every(
      (row) =>
        row.inventoryItemId === committed[0].inventoryItemId &&
        row.status === "imported",
    ),
  );
  assert.notEqual(committed[0].inventoryItemId, original.id);
  assert.deepEqual(
    await db.inventoryItem.findUniqueOrThrow({ where: { id: original.id } }),
    original,
  );
  const audit = await db.inventoryAuditLog.findFirstOrThrow({
    where: { inventoryItemId: committed[0].inventoryItemId },
  });
  assert.equal((audit.afterJson as Prisma.JsonObject).importBatchId, first.id);
  console.log(
    "PASS: simultaneous confirmations and retries apply every row exactly once, with audit lineage",
  );

  const beforeUndoAudits = await audits();
  let undoWrites = 0;
  const failUndo = db.$extends({
    query: {
      inventoryAuditLog: {
        async create({ args, query }) {
          if (args.data.changeType === "import_undo" && ++undoWrites === 2)
            throw new Error("Injected undo failure");
          return query(args);
        },
      },
    },
  }) as unknown as PrismaClient;
  await assert.rejects(
    undoInventoryImport(failUndo, first.id, userId),
    /Injected undo failure/,
  );
  assert.equal(await total(), 9);
  assert.equal(await audits(), beforeUndoAudits);
  assert.ok((await rows(first.id)).every((row) => row.status === "imported"));
  assert.equal((await undoInventoryImport(db, first.id, userId)).blocked, 0);
  assert.equal(await total(), 4);
  assert.equal(
    (await db.inventoryItem.findUniqueOrThrow({ where: { id: original.id } }))
      .notes,
    "Original note",
  );
  await undoInventoryImport(db, first.id, userId);
  assert.equal(await total(), 4);
  console.log(
    "PASS: undo reverses shared-stack rows in reverse order, rolls back failures, retains history, and is retry-safe",
  );

  const failed = await batch();
  const auditCount = await audits();
  let writes = 0;
  const failCommit = db.$extends({
    query: {
      importBatchItem: {
        async update({ args, query }) {
          if (args.data.status === "imported" && ++writes === 2)
            throw new Error("Injected receipt failure");
          return query(args);
        },
      },
    },
  }) as unknown as PrismaClient;
  await assert.rejects(
    commitImportBatch(failCommit, { ...input, batchId: failed.id }),
    /Injected receipt failure/,
  );
  assert.equal(await total(), 4);
  assert.equal(await audits(), auditCount);
  assert.ok(
    (await rows(failed.id)).every(
      (row) => row.status === "matched" && !row.inventoryItemId,
    ),
  );
  assert.equal(
    (await db.importBatch.findUniqueOrThrow({ where: { id: failed.id } }))
      .status,
    "PREVIEW",
  );
  await commitImportBatch(db, { ...input, batchId: failed.id });
  assert.equal(await total(), 9);
  console.log(
    "PASS: failure after inventory and audit writes rolls back the entire ready set; retry succeeds once",
  );

  const separate = await batch("separate", [
    { quantity: 1, section: "Pocket 1" },
    { quantity: 2, section: "Pocket 1" },
    { quantity: 8, status: "ambiguous" },
  ]);
  await commitImportBatch(db, { ...input, batchId: separate.id });
  const separateRows = await rows(separate.id);
  assert.notEqual(
    separateRows[0].inventoryItemId,
    separateRows[1].inventoryItemId,
  );
  const inventory = await db.inventoryItem.findUniqueOrThrow({
    where: { id: separateRows[0].inventoryItemId! },
  });
  assert.deepEqual(
    [
      inventory.originalOpenerId,
      inventory.foilStatus,
      inventory.foil,
      inventory.condition,
      inventory.language,
      inventory.locationId,
      inventory.locationSection,
      inventory.notes,
      inventory.sourceType,
    ],
    [
      openerId,
      "ETCHED",
      true,
      "NM",
      "EN",
      locationId,
      "Pocket 1",
      "CSV note",
      "CSV_PULL_IMPORT",
    ],
  );
  assert.equal(separateRows[2].status, "ambiguous");
  assert.equal(await total(), 12);
  assert.equal(
    (await db.importBatch.findUniqueOrThrow({ where: { id: separate.id } }))
      .status,
    "IMPORTED_WITH_REVIEW",
  );
  assert.equal((await undoInventoryImport(db, separate.id, userId)).blocked, 0);
  assert.equal(await total(), 9);
  assert.equal(
    (await db.inventoryItem.findUniqueOrThrow({ where: { id: inventory.id } }))
      .quantity,
    0,
  );
  console.log(
    "PASS: separate policy, row/fallback locations, opener/finish/condition/language/notes/source and partial review are preserved",
  );

  const preview = await batch("preview");
  await assert.rejects(
    commitImportBatch(db, { ...input, batchId: preview.id }),
    /preview only/,
  );
  const unauthorized = await batch();
  await assert.rejects(
    commitImportBatch(db, {
      ...input,
      batchId: unauthorized.id,
      playerId: openerId,
    }),
    /Not authorized/,
  );
  await assert.rejects(
    commitImportBatch(db, {
      ...input,
      batchId: unauthorized.id,
      destinationLocationId: "missing",
    }),
    /destination/,
  );
  assert.equal(await total(), 9);
  console.log(
    "PASS: preview, owner boundary and invalid destinations have no inventory effects",
  );

  const raceA = await batch("add", [{ quantity: 2, section: "Race" }]);
  const raceB = await batch("add", [{ quantity: 3, section: "Race" }]);
  const racing = concurrentClient();
  await Promise.all([
    commitImportBatch(racing, { ...input, batchId: raceA.id }),
    commitImportBatch(racing, { ...input, batchId: raceB.id }),
  ]);
  const raceInventory = await db.inventoryItem.findMany({
    where: { currentOwnerId: ownerId, locationSection: "Race" },
  });
  assert.equal(raceInventory.length, 1);
  assert.equal(raceInventory[0].quantity, 5);
  console.log(
    "PASS: concurrent different batches serialize creation of the same inventory stack",
  );

  const staged = await batch("add", [
    { quantity: 2, status: "ambiguous", section: "Staged" },
    { quantity: 3, section: "Staged" },
  ]);
  await commitImportBatch(db, { ...input, batchId: staged.id });
  const pending = (await rows(staged.id))[0];
  await db.importBatchItem.update({
    where: { id: pending.id },
    data: { status: "resolved" },
  });
  await commitImportBatch(db, { ...input, batchId: staged.id });
  assert.equal(await total(), 19);
  assert.equal((await undoInventoryImport(db, staged.id, userId)).blocked, 0);
  assert.equal(await total(), 14);
  console.log(
    "PASS: undo respects commit chronology when earlier CSV rows resolve in later passes",
  );

  // A later audited edit restoring the same quantity must still block undo.
  await db.inventoryAuditLog.create({
    data: {
      inventoryItemId: (await rows(failed.id))[0].inventoryItemId,
      changedByUserId: userId,
      changeType: "inventory_edited",
      beforeJson: { quantity: 5 },
      afterJson: { quantity: 5 },
    },
  });
  assert.equal((await undoInventoryImport(db, failed.id, userId)).blocked, 2);
  assert.equal(await total(), 14);
  assert.equal(
    (await db.importBatch.findUniqueOrThrow({ where: { id: failed.id } }))
      .status,
    "PARTIALLY_UNDONE",
  );
  console.log(
    "PASS: undo refuses inventory changed after import, even at the same quantity",
  );

  const existingA = await batch("add", [{ quantity: 2, section: "Race" }]);
  const existingB = await batch("add", [{ quantity: 3, section: "Race" }]);
  let matchingReads = 0,
    releaseMatching!: () => void;
  const matchingGate = new Promise<void>((resolve) => {
    releaseMatching = resolve;
  });
  const concurrentExisting = db.$extends({
    query: {
      inventoryItem: {
        async findFirst({ args, query }) {
          const result = await query(args);
          if (++matchingReads <= 2) {
            if (matchingReads === 2) releaseMatching();
            await matchingGate;
          }
          return result;
        },
      },
    },
  }) as unknown as PrismaClient;
  await Promise.all([
    commitImportBatch(concurrentExisting, { ...input, batchId: existingA.id }),
    commitImportBatch(concurrentExisting, { ...input, batchId: existingB.id }),
  ]);
  assert.equal(
    (
      await db.inventoryItem.findUniqueOrThrow({
        where: { id: raceInventory[0].id },
      })
    ).quantity,
    10,
  );
  assert.equal(await total(), 19);
  const reviewBatch = await batch("add", []);
  await db.importBatchItem.createMany({
    data: Array.from({ length: 55 }, (_, index) => ({
      importBatchId: reviewBatch.id, rowNumber: index + 2,
      status: index === 50 ? "error" : "unmatched",
      message: index === 50 ? "Quantity must be a positive integer." : null,
      rawRowJson: {},
      parsedRowJson: { name: index === 51 ? "Offline" : tag, setCode: index < 50 ? "" : "tst",
        quantity: index === 50 ? 0 : 1 },
    })),
  });
  const { job } = await createOrReuseImportResolutionJob({ prisma: db, importBatchId: reviewBatch.id });
  const pass = await processImportResolutionJob({
    prisma: db, jobId: job.id, config: { batchSize: 50, maxBatchesPerRun: 4 },
    findCard: async (row) => row.name === "Offline"
      ? { status: "unmatched", card: null, message: "Offline", retryable: true }
      : { status: "matched", card: await db.card.findUniqueOrThrow({ where: { id: cardId } }), message: "Local match" },
  });
  assert.equal(pass.status, "FAILED");
  assert.equal(pass.processedRows, 4);
  assert.equal(pass.transientErrorRows, 1);
  assert.equal(pass.resolvedRows, 3);
  assert.equal((await rows(reviewBatch.id))[50].message, "Quantity must be a positive integer.");
  await db.importResolutionJob.delete({ where: { id: job.id } });
  const mixed = await batch("add", [{ quantity: 2 }, { quantity: 0, status: "resolved" }]);
  const receipt = await commitImportBatch(db, { ...input, batchId: mixed.id });
  assert.equal(receipt.committedRows, 1);
  const mixedResult = await db.importBatch.findUniqueOrThrow({ where: { id: mixed.id } });
  assert.equal(mixedResult.status, "IMPORTED_WITH_ERRORS");
  assert.equal(mixedResult.errorRows, 1);
  assert.equal(await total(), 21);
  console.log(
    "PASS: simultaneous receipts into an existing stack retry row-lock serialization conflicts",
  );
  const locationsBatch = await batch("add", [{ quantity: 1 }, { quantity: 2 }]);
  const locationRows = await rows(locationsBatch.id);
  await db.importBatchItem.update({ where: { id: locationRows[1].id }, data: {
    parsedRowJson: { ...(locationRows[1].parsedRowJson as Prisma.JsonObject), locationName: "Foreign shelf" },
  } });
  const otherShelf = await db.inventoryLocation.create({ data: {
    ownerPlayerId: openerId, name: "Foreign shelf", normalizedName: "foreign shelf",
  } });
  try {
    const action = { ...input, batchId: locationsBatch.id };
    const stockBefore = await total();
    const consent = reviewImportLocations(await rows(locationsBatch.id), []).confirmation!;
    await assert.rejects(commitImportBatch(db, action), ImportLocationReviewRequired);
    assert.equal(await total(), stockBefore);
    const changed = await db.importBatchItem.findUniqueOrThrow({ where: { id: locationRows[1].id } });
    await db.importBatchItem.update({ where: { id: changed.id }, data: {
      parsedRowJson: { ...(changed.parsedRowJson as Prisma.JsonObject), locationName: "Missing binder" },
    } });
    await assert.rejects(commitImportBatch(db, { ...action, fallbackConfirmation: consent }), ImportLocationReviewRequired);
    assert.equal(await total(), stockBefore);
    const accepted = reviewImportLocations(await rows(locationsBatch.id), []).confirmation!;
    const receipt = await commitImportBatch(db, { ...action, fallbackConfirmation: accepted });
    assert.deepEqual(receipt, { committedRows: 2, fallbackRows: 1 });
    const saved = await rows(locationsBatch.id);
    assert.match(saved[1].message!, /Integrity shelf.*Missing binder.*confirmed fallback/);
    assert.equal(await total(), stockBefore + 3);
    assert.equal(await db.inventoryItem.count({ where: { locationId: otherShelf.id } }), 0);
    assert.equal((await commitImportBatch(db, action)).fallbackRows, 0);
  } finally {
    await db.inventoryLocation.delete({ where: { id: otherShelf.id } });
  }
  console.log("PASS: unavailable CSV destinations need current confirmation, respect ownership and leave durable row receipts");

  const held = await batch("add", [
    {quantity: 2, section: "Offered"}, {quantity: 1, section: "Requested"},
    {quantity: 2, section: "Race"}, {quantity: 3, section: "Released"},
  ]);
  await commitImportBatch(db, {...input, batchId: held.id});
  const [offered, requested, enough, released] = (await rows(held.id)).map(row => row.inventoryItemId!);
  const parties = {proposerPlayerId: ownerId, receiverPlayerId: openerId};
  await db.trade.create({data:{...parties, status:"PARTIALLY_COMMITTED", offeredInventoryItemId:enough,
    lines:{create:{side:"PROPOSER",inventoryItemId:enough,quantity:10,snapshotJson:{}}}}});
  await db.trade.create({data:{proposerPlayerId:openerId,receiverPlayerId:ownerId,
    requestedInventoryItemId:requested,status:"ACCEPTED_PENDING_EXCHANGE"}});
  await db.trade.create({data:{...parties,offeredInventoryItemId:released,status:"CANCELLED"}});

  // The reservation commits after undo reads the batch and before it acquires
  // the lot lock. A transaction-wide snapshot would miss the new trade.
  let sawBatch!: () => void, sawLock!: () => void;
  const batchRead = new Promise<void>(resolve => { sawBatch = resolve; });
  const locked = new Promise<void>(resolve => { sawLock = resolve; });
  const concurrentUndo = db.$extends({query:{importBatch:{async findUnique({args,query}) {
    const result = await query(args);
    sawBatch();
    return result;
  }}}}) as unknown as PrismaClient;
  const proposal = db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "InventoryItem" WHERE id = ${offered} FOR UPDATE`;
    sawLock();
    await batchRead;
    await tx.trade.create({data:{...parties, offeredInventoryItemId:offered,
      lines:{create:{side:"PROPOSER",inventoryItemId:offered,quantity:2,snapshotJson:{}}}}});
  },{timeout:15000});
  await Promise.all([proposal, locked.then(async () => {
    assert.equal((await undoInventoryImport(concurrentUndo, held.id, userId)).blocked, 2);
  })]);
  const outcomes = await rows(held.id);
  assert.deepEqual(outcomes.map(row=>row.status), ["cannot_undo","cannot_undo","undone","undone"]);
  assert.match(outcomes[0].message ?? "", /active trades hold 2 copies/);
  assert.match(outcomes[1].message ?? "", /active trades hold 1 cop/);
  const remaining = await db.inventoryItem.findMany({where:{id:{in:[offered,requested,enough,released]}}});
  const balance = new Map(remaining.map(row=>[row.id,row.quantity]));
  assert.deepEqual([offered,requested,enough,released].map(id=>balance.get(id)), [2,1,10,0]);
  const afterUndo = await audits();
  assert.equal((await undoInventoryImport(db, held.id, userId)).blocked, 2);
  assert.equal(await audits(), afterUndo);
  console.log("PASS: undo preserves concurrent and legacy trade reservations, permits exact coverage and ignores cancelled trades");

  const multi = await batch("separate", Array.from({length: 205}, (_, i) => ({
    quantity: i === 204 ? 2_147_483_648 : 1,
  })));
  const chunkInput = {...input, batchId: multi.id, reviewedCommittedRows: 0};
  const before = await total();
  const beforeAudits = await audits();
  let receiptNumber = 0;
  const interrupted = db.$extends({ query: { importBatchItem: {
    async update({args, query}) {
      if (args.data.status === "imported" && ++receiptNumber === 102) throw new Error("Interrupted during chunk two");
      return query(args);
    },
  } } }) as unknown as PrismaClient;
  await assert.rejects(commitImportBatch(interrupted, chunkInput), ImportCommitInterrupted);
  assert.equal(await total(), before + 100);
  assert.equal(await audits(), beforeAudits + 100);
  assert.equal((await db.importBatch.findUniqueOrThrow({where: {id: multi.id}})).status, "PARTIALLY_IMPORTED");
  await assert.rejects(commitImportBatch(db, chunkInput), ImportCommitInterrupted);
  const resumeInput = {...chunkInput, reviewedCommittedRows: 100};
  // After interruption an operator may intentionally select a new destination for remaining rows.
  assert.equal((await commitImportBatch(db, resumeInput)).committedRows, 104);
  assert.equal(await total(), before + 204);
  assert.equal(await audits(), beforeAudits + 204);
  const receiptRows = await rows(multi.id);
  assert.equal(receiptRows.filter(row => row.status === "imported").length, 204);
  assert.equal(receiptRows[204].status, "error");
  assert.equal((await db.importBatch.findUniqueOrThrow({where: {id: multi.id}})).status, "IMPORTED_WITH_ERRORS");
  console.log("PASS: a second-chunk failure rolls back that chunk, stale confirmations stop, and retry preserves every receipt once");

}

run()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.trade.deleteMany({where:{proposerPlayerId:{in:[ownerId,openerId]},receiverPlayerId:{in:[ownerId,openerId]}}});
    await db.importBatchItem.deleteMany({
      where: { importBatch: { selectedPlayerId: ownerId } },
    });
    await db.importBatch.deleteMany({ where: { selectedPlayerId: ownerId } });
    await db.inventoryAuditLog.deleteMany({
      where: { changedByUserId: userId },
    });
    await db.inventoryItem.deleteMany({ where: { currentOwnerId: ownerId } });
    await db.inventoryLocation.deleteMany({
      where: { ownerPlayerId: ownerId },
    });
    await db.user.deleteMany({ where: { id: userId } });
    await db.player.deleteMany({ where: { id: { in: [ownerId, openerId] } } });
    await db.card.deleteMany({ where: { id: cardId } });
    await db.$disconnect();
  });
