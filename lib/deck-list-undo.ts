import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { lockDeckOwners } from "./deck-write-fence";

type Tx = Prisma.TransactionClient;

export class DeckUndoConflict extends Error {}

// The caller holds the writable deck and owner locks. Snapshot the database
// records directly so nullable fields and original timestamps round-trip.
export async function captureDeckList(tx: Tx, deckId: string, actorId: string) {
  const token = randomUUID();
  await tx.deckListUndo.deleteMany({ where: { actorId } });
  const saved = await tx.$executeRaw`
    INSERT INTO "DeckListUndo" ("actorId", "ownerId", token, name, "expiresAt", deck, cards, tags, bundles)
    SELECT ${actorId}, d."ownerUserId", ${token}, d.name, clock_timestamp() + interval '5 minutes', to_jsonb(d),
      COALESCE((SELECT jsonb_agg(c) FROM "DeckCard" c WHERE c."deckId" = d.id), '[]'),
      COALESCE((SELECT jsonb_agg(a) FROM "DeckTagAssignment" a WHERE a."deckId" = d.id), '[]'),
      COALESCE((SELECT jsonb_agg(jsonb_build_object('bundle', to_jsonb(b) - 'deckId', 'status', t.status))
                FROM "TradeDeckBundle" b JOIN "Trade" t ON t.id = b."tradeId" WHERE b."deckId" = d.id), '[]')
    FROM "Deck" d WHERE d.id = ${deckId}
      AND NOT EXISTS (SELECT FROM "InventoryLocation" WHERE "deckId" = d.id)
      AND NOT EXISTS (SELECT FROM "CommanderLeagueDeck" WHERE "archiveDeckId" = d.id)`;
  return saved ? token : null;
}

export async function restoreDeckList(tx: Tx, actorId: string, token: string, adminMode: boolean) {
  const receipt = await tx.deckListUndo.findFirst({
    where: { actorId, token, ...(adminMode ? {} : { ownerId: actorId }) },
    select: { ownerId: true },
  });
  if (!receipt) throw new DeckUndoConflict();
  await lockDeckOwners(tx, [receipt.ownerId]);
  const rows = await tx.$queryRaw<{ deckId: string; bundleCount: number }[]>`
    SELECT deck->>'id' AS "deckId", jsonb_array_length(bundles) AS "bundleCount" FROM "DeckListUndo" u
    WHERE "actorId" = ${actorId} AND token = ${token} AND "ownerId" = ${receipt.ownerId}
      AND "expiresAt" > clock_timestamp()
      AND (deck->>'folderId' IS NULL OR EXISTS (SELECT FROM "DeckFolder" f
           WHERE f.id = deck->>'folderId' AND f."ownerUserId" = u."ownerId"))
      AND NOT EXISTS (SELECT FROM jsonb_array_elements(tags) a WHERE NOT EXISTS
          (SELECT FROM "DeckTag" tag WHERE tag.id = a->>'tagId' AND tag."ownerUserId" = u."ownerId"))
    FOR UPDATE`;
  if (!rows.length) throw new DeckUndoConflict();
  const { deckId, bundleCount } = rows[0];
  await tx.$executeRaw`INSERT INTO "Deck" SELECT (jsonb_populate_record(NULL::"Deck", deck)).*
    FROM "DeckListUndo" WHERE token = ${token}`;
  await tx.$executeRaw`INSERT INTO "DeckCard" SELECT c.* FROM "DeckListUndo" u
    CROSS JOIN LATERAL jsonb_populate_recordset(NULL::"DeckCard", u.cards) c WHERE token = ${token}`;
  await tx.$executeRaw`INSERT INTO "DeckTagAssignment" SELECT a.* FROM "DeckListUndo" u
    CROSS JOIN LATERAL jsonb_populate_recordset(NULL::"DeckTagAssignment", u.tags) a WHERE token = ${token}`;
  // The original delete nulls the foreign key. Reconnect only unchanged history.
  const linked = await tx.$executeRaw`UPDATE "TradeDeckBundle" b SET "deckId" = ${deckId}
    FROM "DeckListUndo" u CROSS JOIN LATERAL jsonb_array_elements(u.bundles) saved, "Trade" t
    WHERE u.token = ${token} AND b.id = saved->'bundle'->>'id' AND b."deckId" IS NULL
      AND (to_jsonb(b) - 'deckId') = saved->'bundle' AND t.id = b."tradeId" AND to_jsonb(t.status) = saved->'status'`;
  if (linked !== bundleCount) throw new DeckUndoConflict();
  await tx.deckListUndo.delete({ where: { token } });
  return deckId;
}
