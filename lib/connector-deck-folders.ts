import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { MemberInputError } from "./connector-input-error";
import { createOwnedFolder, renameOwnedFolder, fileOwnedDeck, checkFolderName } from "./deck-folder-actions";
import { changeDeckFolder, checkFolderDestination, lastDeckFolderChange, restoreDeckFolder } from "./deck-folder-undo";
import { activeDeckTradeStatuses, assertDeckUnreserved, lockDeckOwners } from "./deck-write-fence";
import { credentialDigest } from "./scan-connector-policy";

type Tx = Prisma.TransactionClient;
const id = z.string().min(1).max(200);
const name = z.string().trim().min(1).max(120);
export const libraryChange = z.object({
  kind: z.literal("manage_deck_folder"),
  operation: z.discriminatedUnion("type", [
    z.object({ type: z.literal("create"), name, parentId: id.nullable() }),
    z.object({ type: z.literal("rename"), folderId: id, name }),
    z.object({ type: z.literal("move"), folderId: id, parentId: id.nullable() }),
    z.object({ type: z.literal("delete"), folderId: id }),
    z.object({ type: z.literal("file_deck"), deckId: id, folderId: id.nullable() }),
    z.object({ type: z.literal("undo"), token: z.string().uuid() }),
  ]),
});
type Operation = z.infer<typeof libraryChange>["operation"];

async function folderInfo(tx: Tx, ownerUserId: string, id: string | null) {
  if (id === null) return null;
  const folder = await tx.deckFolder.findFirst({
    where: { id, ownerUserId }, select: { id: true, name: true, parentId: true, updatedAt: true },
  });
  if (!folder) throw new MemberInputError("Folder unavailable in your library.");
  return { ...folder, updatedAt: folder.updatedAt.toISOString() };
}

export async function describeLibraryChange(tx: Tx, owner: string, op: Operation, confirming: boolean) {
  if (confirming) await lockDeckOwners(tx, [owner]);
  if (op.type === "undo") {
    const [receipt] = await tx.$queryRaw<{ operation: string; name: string; parentId: string | null; folderId: string;
      decksRestored: number; childrenRestored: number }[]>`SELECT operation, folder->>'name' AS name,
      folder->>'parentId' AS "parentId", folder->>'id' AS "folderId",
      jsonb_array_length(decks) AS "decksRestored", jsonb_array_length(children) AS "childrenRestored"
      FROM "DeckFolderUndo" WHERE "actorId"=${owner} AND "ownerId"=${owner} AND token=${op.token}
      AND "expiresAt">clock_timestamp()`;
    if (!receipt) throw new MemberInputError("This folder undo is no longer available.");
    return { operation: op.type, restore: receipt, destination: await folderInfo(tx, owner, receipt.parentId) };
  }

  if (op.type === "create") {
    const parent = await folderInfo(tx, owner, op.parentId);
    await checkFolderName(tx, owner, op.parentId, op.name);
    return { operation: op.type, name: op.name, parent };
  }
  if (op.type === "file_deck") {
    const deck = await tx.deck.findFirst({
      where: { id: op.deckId, ownerUserId: owner },
      select: { id: true, name: true, folderId: true, updatedAt: true,
        commanderLeagueDeck: { select: { _count: { select: { submissions: true } } } } },
    });
    if (!deck) throw new MemberInputError("Deck unavailable in your library.");
    if (deck.commanderLeagueDeck?._count.submissions) throw new MemberInputError("This submitted League deck is locked.");
    await assertDeckUnreserved(tx, deck.id);
    return { operation: op.type, deckId: deck.id, name: deck.name, revision: deck.updatedAt.toISOString(),
      from: await folderInfo(tx, owner, deck.folderId), to: await folderInfo(tx, owner, op.folderId) };
  }

  const folder = await folderInfo(tx, owner, op.folderId);
  if (!folder) throw new MemberInputError("Choose a folder in your library.");
  const parent = await folderInfo(tx, owner, folder.parentId);
  if (op.type === "rename") {
    await checkFolderName(tx, owner, folder.parentId, op.name, folder.id);
    return { operation: op.type, folder, parent, newName: op.name };
  }
  if (op.type === "move") {
    const to = await folderInfo(tx, owner, op.parentId);
    await checkFolderDestination(tx, owner, folder.id, folder.name, op.parentId);
    return { operation: op.type, folder, from: parent, to };
  }

  const select = { id: true, name: true, ownerUserId: true } as const;
  const [decks, children] = await Promise.all([
    tx.deck.findMany({ where: { folderId: folder.id }, select, orderBy: { id: "asc" } }),
    tx.deckFolder.findMany({ where: { parentId: folder.id }, select, orderBy: { id: "asc" } }),
  ]);
  if ([...decks, ...children].some(row => row.ownerUserId !== owner)) throw new MemberInputError("Folder membership changed. Refresh your library.");
  if (decks.length && await tx.tradeDeckBundle.findFirst({ where: { deckId: { in: decks.map(row => row.id) },
    trade: { status: { in: activeDeckTradeStatuses } } }, select: { id: true } }))
    throw new MemberInputError("This folder contains a deck reserved in an active trade.");
  if (children.length && await tx.deckFolder.findFirst({ where: { ownerUserId: owner, parentId: folder.parentId,
    id: { not: folder.id }, name: { in: children.map(child => child.name) } }, select: { id: true } }))
    throw new MemberInputError("A child folder already has a namesake in the destination.");
  return { operation: op.type, folder, promoteTo: parent, deckCount: decks.length, childFolderCount: children.length,
    deckNames: decks.slice(0, 20).map(row => row.name), childFolderNames: children.slice(0, 20).map(row => row.name),
    membershipRevision: credentialDigest(JSON.stringify([decks, children])) };
}

export async function applyLibraryChange(tx: Tx, owner: string, op: Operation) {
  switch (op.type) {
    case "create": return createOwnedFolder(tx, owner, op.parentId, op.name);
    case "rename": return renameOwnedFolder(tx, owner, op.folderId, op.name);
    case "file_deck": return fileOwnedDeck(tx, owner, op.deckId, op.folderId);
    case "undo":
      await restoreDeckFolder(tx, owner, false, op.token);
      return { restored: true };
    case "move":
    case "delete": {
      if (op.type === "move" && (await folderInfo(tx, owner, op.folderId))?.parentId === op.parentId)
        return { folderId: op.folderId, changed: false };
      await changeDeckFolder(tx, owner, owner, op.folderId, op);
      const receipt = await lastDeckFolderChange(tx, owner, false);
      return { folderId: op.folderId, changed: true, undoToken: receipt.token };
    }
  }
}
