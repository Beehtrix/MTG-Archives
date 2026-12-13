import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";

// Seeds a disposable database for tests/ui/public-card-requests.spec.ts:
// a store with public and private stock, a second member, and no requests.
const url = new URL(process.env.DATABASE_URL || "postgresql://invalid/invalid");
if (!url.pathname.startsWith("/card_requests_") || !["127.0.0.1", "localhost"].includes(url.hostname))
  throw new Error("Seed only a local, disposable card_requests_* database.");

export const CARD_REQUEST_FIXTURE = {
  storeUsername: "card-request-store",
  storeName: "Corner Card Shop",
  memberUsername: "card-request-member",
  password: "card-request-fixture-only",
};

const db = new PrismaClient();
const prefix = "card-request-fixture-";

async function main() {
  assert.equal(await db.user.count(), 0, "Expected an empty database.");
  const passwordHash = await bcrypt.hash(CARD_REQUEST_FIXTURE.password, 4);
  for (const [id, username, publicName] of [
    [prefix + "store", CARD_REQUEST_FIXTURE.storeUsername, CARD_REQUEST_FIXTURE.storeName],
    [prefix + "member", CARD_REQUEST_FIXTURE.memberUsername, "Other Member"],
  ]) {
    await db.player.create({ data: { id, name: id, displayName: publicName } });
    await db.user.create({ data: { id, username, displayName: publicName, publicDisplayName: publicName, passwordHash, playerId: id } });
  }
  const cards: Array<[string, string, string, string, string]> = [
    ["bolt-m10", "Lightning Bolt", "bolt", "m10", "146"],
    ["bolt-2x2", "Lightning Bolt", "bolt", "2x2", "117"],
    ["ring", "Sol Ring", "ring", "c21", "263"],
    ["counterspell", "Counterspell", "counterspell", "mh2", "267"],
    ["private-card", "PRIVATE-BACKROOM-CARD", "private", "tst", "1"],
    ["member-card", "MEMBER-ONLY-CARD", "member", "tst", "2"],
  ];
  for (const [id, name, oracleId, setCode, collectorNumber] of cards)
    await db.card.create({ data: { id: prefix + id, scryfallId: prefix + id, oracleId: prefix + oracleId, name,
      typeLine: "Instant", setCode, collectorNumber, rarity: "common" } });
  const location = (id: string, owner: string, name: string, visibility: "PUBLIC" | "PRIVATE") =>
    db.inventoryLocation.create({ data: { id: prefix + id, ownerPlayerId: prefix + owner, name, normalizedName: name.toLowerCase(), visibility } });
  await location("binder", "store", "Front Binder", "PUBLIC");
  await location("backroom", "store", "Back Room", "PRIVATE");
  await location("member-binder", "member", "Member Binder", "PUBLIC");
  const stock: Array<[string, string, string, number, "NONFOIL" | "FOIL"]> = [
    ["bolt-nonfoil", "bolt-m10", "binder", 2, "NONFOIL"],
    ["bolt-foil", "bolt-m10", "binder", 1, "FOIL"],
    ["bolt-reprint", "bolt-2x2", "binder", 3, "NONFOIL"],
    ["ring", "ring", "binder", 4, "NONFOIL"],
    ["counterspell", "counterspell", "binder", 1, "NONFOIL"],
    ["private", "private-card", "backroom", 9, "NONFOIL"],
    ["member", "member-card", "member-binder", 5, "NONFOIL"],
  ];
  for (const [id, card, loc, quantity, foilStatus] of stock)
    await db.inventoryItem.create({ data: { id: prefix + id, currentOwnerId: prefix + (loc === "member-binder" ? "member" : "store"),
      cardId: prefix + card, locationId: prefix + loc, quantity, foilStatus, condition: "NM" } });
  console.log("Seeded card request fixture.");
}

main().finally(() => db.$disconnect());
