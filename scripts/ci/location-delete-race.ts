import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { PrismaClient } from "@prisma/client";
import { moveInventoryStorageInTransaction } from "../../lib/inventory-storage-move";
import { deleteLocationWithUndo } from "../../lib/unused-location-undo";

async function run() {
  const target = new URL(process.env.DATABASE_URL!);
  assert.equal(target.hostname, "127.0.0.1");
  assert.equal(target.pathname, "/review_regressions_1278");
  const db = new PrismaClient();
  const competitor = new PrismaClient();
  const owner = randomUUID();
  let deletion: Promise<unknown> | undefined;
  try {
    await db.player.create({ data: { id: owner, name: owner, displayName: owner } });
    await db.user.create({ data: { id: owner, username: owner, passwordHash: "fixture", displayName: owner, playerId: owner } });
    const destination = await db.inventoryLocation.create({ data: { ownerPlayerId: owner, name: "Race target", normalizedName: "race target" } });
    const card = await db.card.create({ data: { name: "Race fixture", scryfallId: randomUUID(), typeLine: "Artifact",
      setCode: "tst", collectorNumber: "1", rarity: "common" } });
    const stack = await db.inventoryItem.create({ data: { currentOwnerId: owner, originalOpenerId: owner, cardId: card.id, quantity: 2,
      condition: "NM", language: "EN", sourceType: "MANUAL" } });
    const access = { actorId: owner, playerId: owner, admin: false };

    await db.$transaction(async tx => {
      const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      await moveInventoryStorageInTransaction(tx, { actorUserId: owner, allowedOwnerId: owner,
        destinationLocationId: destination.id, itemIds: [stack.id] });
      deletion = competitor.$transaction(other => deleteLocationWithUndo(other, access, destination.id),
        { timeout: 30_000 }).then(() => null, error => error);
      // The delete must reach the destination lock before this transaction commits.
      // Use another connection so polling can see the current wait graph.
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        const [blocked] = await db.$queryRaw<{ query: string }[]>`SELECT query FROM pg_stat_activity
          WHERE ${pid}::integer = ANY(pg_blocking_pids(pid)) AND datname=current_database()`;
        if (blocked) {
          assert.match(blocked.query, /InventoryLocation[\s\S]*FOR UPDATE/i);
          return;
        }
        await delay(40);
      }
      assert.fail("The concurrent delete did not wait on the move's destination lock.");
    }, { timeout: 30_000, isolationLevel: "Serializable" });

    assert.match(String(await deletion), /contains inventory/i);
    assert.ok(await db.inventoryLocation.findUnique({ where: { id: destination.id } }));
    const after = await db.inventoryItem.findUniqueOrThrow({ where: { id: stack.id } });
    assert.equal(after.locationId, destination.id);
    assert.equal(after.quantity, stack.quantity);
    console.log("A concurrent delete waited for the real move and preserved its destination and copies.");
  } finally {
    await deletion;
    await Promise.all([db.$disconnect(), competitor.$disconnect()]);
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
