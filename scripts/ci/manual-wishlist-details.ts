import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { loadServerActions } from "../../tests/helpers/server-actions";

const url = new URL(process.env.DATABASE_URL!);
assert.equal(url.hostname, "127.0.0.1");
assert.ok(["/wish_1109_fixture", "/inventory_delete_fixture"].includes(url.pathname));
const db = new PrismaClient();
const id = "wish-details-" + randomUUID();
const peer = id + "-peer";
let actor = id;
const actions = loadServerActions("app/wishlist/actions.ts", {
  "@/lib/prisma": { prisma: db },
  "@/lib/auth": { requireLogin: async () => ({ id: actor }) },
  "next/cache": { revalidatePath() {} },
});
function form(fields: Record<string, string>) {
  const fd = new FormData();
  for (const [key, value] of Object.entries(fields)) fd.set(key, value);
  return fd;
}
const read = () => db.wishlistItem.findUniqueOrThrow({ where: { ownerUserId_cardId: { ownerUserId: id, cardId: id } },
  select: { quantity: true, priority: true, notes: true, desiredFinish: true, desiredCondition: true, desiredLanguage: true } });
async function main() {
  for (const userId of [id, peer]) await db.user.create({ data: {
    id: userId, username: userId, displayName: userId, passwordHash: "fixture",
  } });
  await db.card.create({ data: { id, scryfallId: id, name: id, typeLine: "Land", setCode: "tst", collectorNumber: "1", rarity: "common" } });
  const original = { priority: "High", notes: "Binder", desiredFinish: "etched", desiredCondition: "LP", desiredLanguage: "FR" };
  await actions.addManualWishlistItem(form({ cardId: id, quantity: "2", ...original }));
  const wish = await db.wishlistItem.findFirstOrThrow({ where: { ownerUserId: id, cardId: id } });
  await Promise.all([1, 2].map(() => actions.addManualWishlistItem(form({ cardId: id, quantity: "1" }))));
  assert.deepEqual(await read(), { ...original, quantity: 4 });
  await actions.addManualWishlistItem(form({ cardId: id, quantity: "1", notes: " ", priority: "", desiredFinish: "", desiredCondition: "", desiredLanguage: "DE" }));
  assert.deepEqual(await read(), { ...original, desiredLanguage: "DE", quantity: 5 });
  await actions.updateManualWishlistItem(form({ wishlistItemId: wish.id, priority: "Low", notes: "" }));
  const edited = { ...original, desiredLanguage: "DE", quantity: 5, priority: "Low", notes: null };
  assert.deepEqual(await read(), edited);
  actor = peer;
  await actions.updateManualWishlistItem(form({ wishlistItemId: wish.id, quantity: "44", desiredFinish: "" }));
  assert.deepEqual(await read(), edited);
  actor = id;
  await actions.updateManualWishlistItem(form({ wishlistItemId: wish.id, desiredFinish: "", desiredCondition: "NM", desiredLanguage: "ES" }));
  assert.deepEqual(await read(), { ...edited, desiredFinish: null, desiredCondition: "NM", desiredLanguage: "ES" });
  console.log("Concurrent quick-add, Search re-add, partial edits, explicit clears and owner isolation passed.");
}
main().finally(async () => {
  await db.user.deleteMany({ where: { id: { in: [id, peer] } } });
  await db.card.deleteMany({ where: { id } });
  await db.$disconnect();
}).catch(error => { console.error(error); process.exitCode = 1; });
