import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { lockDeckOwners } from "./deck-write-fence";
import { restoreDeckStorage, type DeckStorageReceipt } from "./deck-storage-undo";

type Tx = Prisma.TransactionClient;

export class DeckUndoConflict extends Error {}

// The caller holds the writable deck and owner locks. Snapshot the database
// records directly so nullable fields and original timestamps round-trip.
export async function captureDeckList(tx: Tx, deckId: string, actorId: string, adminMode = false, storageId: string | null = null) {
  const league = await tx.$queryRaw<{ id: string; leagueId: string; ownerId: string }[]>`
    SELECT l.id, l."leagueId", d."ownerUserId" AS "ownerId"
    FROM "CommanderLeagueDeck" l JOIN "Deck" d ON d.id = l."archiveDeckId"
    WHERE d.id = ${deckId} FOR UPDATE OF l`;
  if (league.length) {
    if (await tx.commanderLeagueDeckSubmission.count({ where: { sourceLeagueDeckId: league[0].id } })) {
      throw new DeckUndoConflict("This League deck is locked because it has been submitted for a recorded match.");
    }
    if (!adminMode && actorId !== league[0].ownerId) await requireLeagueAdmin(tx, actorId, league[0].leagueId);
  }
  const token = randomUUID();
  await tx.deckListUndo.deleteMany({ where: { actorId } });
  const saved = await tx.$executeRaw`
    INSERT INTO "DeckListUndo" ("actorId", "ownerId", token, name, "expiresAt", deck, cards, tags, bundles)
    SELECT ${actorId}, d."ownerUserId", ${token}, d.name, clock_timestamp() + interval '5 minutes',
      to_jsonb(d) || CASE WHEN l.id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('leagueDeck', to_jsonb(l)) END,
      COALESCE((SELECT jsonb_agg(c) FROM "DeckCard" c WHERE c."deckId" = d.id), '[]'),
      COALESCE((SELECT jsonb_agg(a) FROM "DeckTagAssignment" a WHERE a."deckId" = d.id), '[]'),
      COALESCE((SELECT jsonb_agg(jsonb_build_object('bundle', to_jsonb(b) - 'deckId', 'status', t.status))
                FROM "TradeDeckBundle" b JOIN "Trade" t ON t.id = b."tradeId" WHERE b."deckId" = d.id), '[]')
    FROM "Deck" d LEFT JOIN "CommanderLeagueDeck" l ON l."archiveDeckId" = d.id
    WHERE d.id = ${deckId} AND NOT EXISTS (SELECT FROM "InventoryLocation"
      WHERE "deckId" = d.id AND id IS DISTINCT FROM ${storageId}::text)`;
  return saved ? token : null;
}

async function requireLeagueAdmin(tx: Tx, actorId: string, leagueId: string) {
  const member = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "CommanderLeagueMember" WHERE "leagueId" = ${leagueId}
      AND "userId" = ${actorId} AND active AND role = 'ADMIN' FOR SHARE`;
  if (!member.length) throw new DeckUndoConflict();
}

export async function restoreDeckList(tx: Tx, actorId: string, token: string, adminMode: boolean) {
  const receipt = await tx.deckListUndo.findFirst({
    where: { actorId, token },
    select: { ownerId: true },
  });
  if (!receipt) throw new DeckUndoConflict();
  await lockDeckOwners(tx, [receipt.ownerId]);
  const rows = await tx.$queryRaw<{ deckId: string; bundleCount: number; leagueId: string | null; storage: DeckStorageReceipt | null }[]>`
    SELECT deck->>'id' AS "deckId", jsonb_array_length(bundles) AS "bundleCount",
      deck->'leagueDeck'->>'leagueId' AS "leagueId", deck->'storage' AS storage FROM "DeckListUndo" u
    WHERE "actorId" = ${actorId} AND token = ${token} AND "ownerId" = ${receipt.ownerId}
      AND "expiresAt" > clock_timestamp()
      AND (deck->>'folderId' IS NULL OR EXISTS (SELECT FROM "DeckFolder" f
           WHERE f.id = deck->>'folderId' AND f."ownerUserId" = u."ownerId"))
      AND NOT EXISTS (SELECT FROM jsonb_array_elements(tags) a WHERE NOT EXISTS
          (SELECT FROM "DeckTag" tag WHERE tag.id = a->>'tagId' AND tag."ownerUserId" = u."ownerId"))
    FOR UPDATE`;
  if (!rows.length) throw new DeckUndoConflict();
  const { deckId, bundleCount, leagueId } = rows[0];
  if (!adminMode && receipt.ownerId !== actorId) {
    if (!leagueId) throw new DeckUndoConflict();
    await requireLeagueAdmin(tx, actorId, leagueId);
  }
  await tx.$executeRaw`INSERT INTO "Deck" SELECT (jsonb_populate_record(NULL::"Deck", deck)).*
    FROM "DeckListUndo" WHERE token = ${token}`;
  await tx.$executeRaw`INSERT INTO "DeckCard" SELECT c.* FROM "DeckListUndo" u
    CROSS JOIN LATERAL jsonb_populate_recordset(NULL::"DeckCard", u.cards) c WHERE token = ${token}`;
  await tx.$executeRaw`INSERT INTO "DeckTagAssignment" SELECT a.* FROM "DeckListUndo" u
    CROSS JOIN LATERAL jsonb_populate_recordset(NULL::"DeckTagAssignment", u.tags) a WHERE token = ${token}`;
  if (leagueId) {
    const saved = await tx.$executeRaw`
      INSERT INTO "CommanderLeagueDeck" SELECT l.* FROM "DeckListUndo" u
      CROSS JOIN LATERAL jsonb_populate_record(NULL::"CommanderLeagueDeck", u.deck->'leagueDeck') l
      JOIN "CommanderLeagueMember" m ON m.id = l."memberId" AND m."leagueId" = l."leagueId" AND m.active
      JOIN "CommanderLeagueRound" r ON r.id = l."roundId" AND r."leagueId" = l."leagueId"
      WHERE u.token = ${token} AND m."userId" = u."ownerId" FOR SHARE OF m, r
      ON CONFLICT DO NOTHING`;
    if (saved !== 1) throw new DeckUndoConflict();
  }
  // The original delete nulls the foreign key. Reconnect only unchanged history.
  const linked = await tx.$executeRaw`UPDATE "TradeDeckBundle" b SET "deckId" = ${deckId}
    FROM "DeckListUndo" u CROSS JOIN LATERAL jsonb_array_elements(u.bundles) saved, "Trade" t
    WHERE u.token = ${token} AND b.id = saved->'bundle'->>'id' AND b."deckId" IS NULL
      AND (to_jsonb(b) - 'deckId') = saved->'bundle' AND t.id = b."tradeId" AND to_jsonb(t.status) = saved->'status'`;
  if (linked !== bundleCount) throw new DeckUndoConflict();
  if (rows[0].storage) await restoreDeckStorage(tx, actorId, receipt.ownerId, rows[0].storage);
  await tx.deckListUndo.delete({ where: { token } });
  return deckId;
}
