import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { readInventoryOwnerPage } from "../../lib/inventory-owner-page";
import { readInventoryGroupPageInApplication } from "../../lib/read-inventory-group-page";
import { parseInventoryFilters } from "../../lib/inventory-filters";

const url = new URL(process.env.DATABASE_URL!);
assert.equal(url.hostname, "127.0.0.1");
assert.ok(["/inventory_delete_fixture", "/inventory_owner_page_fixture"].includes(url.pathname));
const db = new PrismaClient();
const prefix = "owner-page-" + randomUUID();
const owners = [prefix + "-a", prefix + "-b"];
const card = prefix + "-card";
const filters = parseInventoryFilters({});

async function compare(owner: string) {
  for (const sort of ["cardName", "quantity"] as const) {
    for (const direction of ["asc", "desc"] as const) {
      for (const skip of [0, 1, 99]) {
        const reference = await readInventoryGroupPageInApplication(db, {
          where: { currentOwnerId: owner, quantity: { gt: 0 } }, filters,
          displayMode: "exact", grouping: "printing", sort, direction, skip, take: 2,
        });
        const indexed = await readInventoryOwnerPage(db, owner, sort, direction, skip, 2);
        assert.ok(indexed);
        assert.equal(indexed.totalCopies, reference.totalCopies);
        assert.equal(indexed.totalGroups, reference.totalGroups);
        assert.equal(indexed.firstName, reference.firstName);
        assert.deepEqual(indexed.groups.map(g => [g.cardId, g.foilStatus, g._sum.quantity, g._count._all]),
          reference.groups.map(g => [g.cardId, g.foilStatus, g._sum.quantity, g._count._all]));
      }
    }
  }
}

async function main() {
  await db.player.createMany({data: owners.map(id => ({id, name: id, displayName: id}))});
  await db.card.createMany({data: ["Card 2", "Card 11", "Card 02"].map((name, i) => ({
    id: card + i, name, setCode: "tst", collectorNumber: String(i), rarity: "common", typeLine: "Artifact",
  }))});
  const [a, b] = owners;
  const stock = (id: string, owner: string, n: number, quantity: number) => ({
    id: prefix + id, currentOwnerId: owner, cardId: card + n, quantity, condition: "NM",
  });
  await db.inventoryItem.createMany({data: [stock("1",a,0,3),stock("2",a,0,5),stock("3",a,1,2),
    {...stock("4",a,0,7),foilStatus:"FOIL"},stock("5",b,2,11),stock("6",a,2,0),
    {...stock("7",a,0,7),foilStatus:"ETCHED"},stock("8",a,2,7)]});
  await compare(a); await compare(b);

  // Hold a stock change open while another writer commits a different lot of
  // the same printing. The reader must see exactly the committed transaction.
  let signalWrite!: () => void, release!: () => void;
  const written = new Promise<void>(resolve => { signalWrite=resolve; });
  const released = new Promise<void>(resolve => { release=resolve; });
  const pending = db.$transaction(async tx => {
    await tx.inventoryItem.update({where:{id:prefix+"1"},data:{quantity:13}});
    signalWrite(); await released;
  }, {timeout:20000});
  try {
    await Promise.race([written, pending]);
    await db.$transaction(async tx => {
      await tx.$executeRawUnsafe("SET LOCAL lock_timeout='3s'");
      await tx.inventoryItem.update({where:{id:prefix+"2"},data:{quantity:17}});
    });
    await compare(a);
  } finally { release(); await pending; }
  await compare(a);
  await db.inventoryItem.update({where:{id:prefix+"1"},data:{currentOwnerId:b,foilStatus:"ETCHED"}});
  await db.inventoryItem.update({where:{id:prefix+"6"},data:{quantity:6}});
  await db.inventoryItem.delete({where:{id:prefix+"2"}});
  await compare(a); await compare(b);
  await assert.rejects(db.$transaction(async tx=>{
    await tx.inventoryItem.updateMany({where:{currentOwnerId:a},data:{quantity:0}});
    await tx.card.update({where:{id:card+"0"},data:{name:"Rolled back"}});
    const empty = await readInventoryOwnerPage(tx,a,"quantity","asc",0,2);
    assert.equal(empty?.totalCopies,0);
    throw Error("intentional rollback");
  }), /intentional rollback/);
  await compare(a);
  await db.card.update({where:{id:card+"0"},data:{name:"Zebra"}});
  await compare(a); await compare(b);
  // A read-only transaction can consume a clean index. With a dirty index it
  // leaves repair to a writer and the calling page uses its live SQL reader.
  await db.inventoryItem.update({where:{id:prefix+"1"},data:{quantity:18}});
  await db.$transaction(async tx => {
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    assert.equal(await readInventoryOwnerPage(tx,b,"quantity","asc",0,2), null);
  });
  await compare(b);
  await db.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('inventory-page:'||${b},0))`;
    await db.inventoryItem.update({where:{id:prefix+"1"},data:{quantity:19}});
    assert.equal(await readInventoryOwnerPage(db,b,"quantity","asc",0,2), null);
  });
  await compare(b);
  await db.inventoryItem.deleteMany({where:{currentOwnerId:a}});
  await compare(a);
  console.log("Owner pages matched live stock through concurrent writes, transfer, finish change, rename, rollback and empty results.");
}
main().finally(async () => {
  await db.inventoryItem.deleteMany({where:{currentOwnerId:{in:owners}}});
  await db.player.deleteMany({where:{id:{in:owners}}});
  await db.card.deleteMany({where:{id:{startsWith:card}}});
  await db.$disconnect();
}).catch(error => { console.error(error); process.exitCode=1; });
