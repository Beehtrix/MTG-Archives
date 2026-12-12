import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { moveInventoryStorageBatch } from "../../lib/inventory-storage-move";
import {
  latestStorageMove,
  undoStorageMove,
} from "../../lib/storage-move-undo";

const db = new PrismaClient();
async function verify() {
  const url = new URL(process.env.DATABASE_URL ?? "");
  assert.ok(
    ["/storage_move_undo_fixture", "/inventory_delete_fixture"].includes(
      url.pathname,
    ),
  );
  const tag = "storage-undo-" + randomUUID();
  const makePlayer = (name: string) =>
    db.player.create({ data: { name, displayName: name } });
  const owner = await makePlayer(tag),
    other = await makePlayer(tag + "-other");
  const account = await db.user.create({
    data: {
      username: tag,
      displayName: tag,
      passwordHash: "disabled-fixture",
      playerId: owner.id,
    },
  });
  const card = await db.card.create({
    data: {
      name: tag,
      typeLine: "Artifact",
      setCode: "tst",
      collectorNumber: "1",
      rarity: "common",
    },
  });
  const location = (name: string) =>
    db.inventoryLocation.create({
      data: {
        ownerPlayerId: owner.id,
        name,
        normalizedName: name,
      },
    });
  const origin = await location("box-a"),
    destination = await location("box-b");
  const lot = (quantity: number, assigned: boolean) =>
    db.inventoryItem.create({
      data: {
        cardId: card.id,
        currentOwnerId: owner.id,
        originalOpenerId: owner.id,
        condition: "NM",
        quantity,
        locationId: assigned ? origin.id : null,
        locationSection: assigned ? "Row A" : null,
      },
    });
  const whole = await lot(2, false),
    partial = await lot(5, true);
  const input = {
    actorUserId: account.id,
    allowedOwnerId: owner.id,
    destinationLocationId: destination.id,
    destinationLocationSection: "B",
    itemIds: [whole.id, partial.id],
    selectedQuantities: { [whole.id]: 2, [partial.id]: 3 },
  };
  const move = () =>
    moveInventoryStorageBatch(db, { ...input, offerUndo: true });
  const latest = () => latestStorageMove(db, account.id, owner.id);
  const undo = (id: string) => undoStorageMove(db, account.id, owner.id, id);
  const quantities = async () =>
    await db.inventoryItem.findMany({
      where: { cardId: card.id },
      orderBy: { id: "asc" },
      select: {
        id: true,
        quantity: true,
        locationId: true,
        locationSection: true,
        currentOwnerId: true,
      },
    });
  const before = await quantities();
  await move();
  const receipt = await latest();
  assert.equal(receipt.movedCards, 5);
  assert.equal(await latestStorageMove(db, "unrelated", null), undefined);
  assert.equal(await latestStorageMove(db, account.id, other.id), undefined);
  await assert.rejects(
    undoStorageMove(db, "unrelated", null, receipt.id),
    /no longer/,
  );
  await assert.rejects(
    undoStorageMove(db, account.id, other.id, receipt.id),
    /no longer/,
  );
  const after = await quantities();
  const split = after.find(
    (row) => row.id !== partial.id && row.id !== whole.id,
  )!;
  assert.equal(split.quantity, 3);
  const trade = await db.trade.create({
    data: {
      proposerPlayerId: owner.id,
      receiverPlayerId: other.id,
      status: "PROPOSED",
      lines: {
        create: {
          inventoryItemId: split.id,
          side: "PROPOSER",
          quantity: 1,
          position: 0,
          snapshotJson: {},
        },
      },
    },
  });
  await assert.rejects(undo(receipt.id), /reservations changed/);
  assert.deepEqual(await quantities(), after);
  await db.tradeLine.deleteMany({ where: { tradeId: trade.id } });
  await db.trade.delete({ where: { id: trade.id } });
  const simultaneous = await Promise.allSettled([
    undo(receipt.id),
    undo(receipt.id),
  ]);
  assert.equal(
    simultaneous.filter((result) => result.status === "fulfilled").length,
    1,
  );
  const restored = await quantities();
  assert.deepEqual(
    restored.filter((row) => row.id !== split.id),
    before,
  );
  assert.equal(restored.find((row) => row.id === split.id)?.quantity, 0);
  assert.equal(
    await db.inventoryAuditLog.count({
      where: { changedByUserId: account.id, changeType: "storage_move_undone" },
    }),
    3,
  );
  assert.equal(await latest(), undefined);
  console.log(
    "Whole, partial, unassigned, ownership, split trade, audit and concurrent replay passed.",
  );

  await move();
  const second = await latest();
  assert.notEqual(second.id, receipt.id);
  await db.inventoryItem.update({
    where: { id: partial.id },
    data: { notes: "intervening correction" },
  });
  const edited = await quantities();
  await assert.rejects(undo(second.id), /changed/);
  assert.deepEqual(await quantities(), edited);
  const thirdLot = await lot(1, true);
  const options = {
    ...input,
    itemIds: [thirdLot.id],
    selectedQuantities: undefined,
  };
  await moveInventoryStorageBatch(db, options);
  assert.equal((await latest()).id, second.id);
  const fourthLot = await lot(1, true);
  await moveInventoryStorageBatch(db, {
    ...options,
    itemIds: [fourthLot.id],
    offerUndo: true,
  });
  const fourth = await latest();
  assert.notEqual(fourth.id, second.id);
  await assert.rejects(undo(second.id), /no longer/);
  await db.inventoryLocation.update({
    where: { id: origin.id },
    data: { active: false },
  });
  await assert.rejects(undo(fourth.id), /changed/);
  // The column stores milliseconds. Truncate first so rounding cannot place
  // the expiry a fraction of a millisecond ahead of the following read.
  await db.$executeRaw`UPDATE "StorageMoveUndo" SET "expiresAt"=date_trunc('milliseconds',clock_timestamp()) WHERE id=${fourth.id}`;
  assert.equal(await latest(), undefined);
  await assert.rejects(undo(fourth.id), /no longer/);
  console.log(
    "Intervening edits, inactive origin, opt-in scope, replacement and expiry passed.",
  );
  await db.$transaction([
    db.inventoryAuditLog.deleteMany({ where: { changedByUserId: account.id } }),
    db.inventoryItem.deleteMany({ where: { cardId: card.id, currentOwnerId: owner.id } }),
    db.inventoryLocation.deleteMany({ where: { id: { in: [origin.id, destination.id] } } }),
    db.card.delete({ where: { id: card.id } }),
    db.user.delete({ where: { id: account.id } }),
    db.player.deleteMany({ where: { id: { in: [owner.id, other.id] } } }),
  ]);
  assert.equal(await db.inventoryItem.count({ where: { cardId: card.id } }), 0);
  console.log("Removed the storage undo fixture before the next inventory drill.");
}
verify()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
