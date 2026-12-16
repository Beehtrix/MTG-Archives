import { randomUUID } from "node:crypto";
import type { Prisma, DeckFolder, PrismaClient } from "@prisma/client";
import { canMoveFolder } from "./deck-folders";
import { activeDeckTradeStatuses, lockDeckOwners, lockDeckRows } from "./deck-write-fence";

type Tx = Prisma.TransactionClient;
type FolderState = Omit<DeckFolder, "createdAt" | "updatedAt"> & { createdAt: string; updatedAt: string };
type Stamp = { id: string; updatedAt: string };
type Receipt = {
  ownerId: string; operation: "move" | "delete"; folder: FolderState;
  expectedFolder: FolderState | null; children: Stamp[]; decks: Stamp[];
};
export class FolderUndoError extends Error {
  constructor(message: string, readonly code: "changed" | "unavailable" = "changed") { super(message); }
}
const stale = "A folder, deck or destination changed. Refresh the library before trying again.";

export async function checkFolderDestination(tx: Tx, ownerId: string, id: string, name: string, parentId: string | null, leaving: Set<string> = new Set()) {
  const folders = await tx.deckFolder.findMany({ where: { ownerUserId: ownerId }, select: { id: true, name: true, parentId: true } });
  if (parentId && !folders.some(folder => folder.id === parentId)) throw new FolderUndoError("Choose a folder owned by the deck owner.");
  if (!canMoveFolder(id, parentId, folders)) throw new FolderUndoError("A folder cannot be moved under itself or one of its descendants.");
  if (folders.some(folder => folder.id !== id && !leaving.has(folder.id) && folder.parentId === parentId && folder.name === name))
    throw new FolderUndoError("Folder names must be unique within the same parent folder.");
}

async function protectDecks(tx: Tx, ids: string[]) {
  await lockDeckRows(tx, ids);
  if (ids.length && await tx.tradeDeckBundle.findFirst({ where: { deckId: { in: ids },
    trade: { status: { in: activeDeckTradeStatuses } } }, select: { id: true } }))
    throw new FolderUndoError("This folder contains a deck reserved in an active trade.");
}

export async function changeDeckFolder(tx: Tx, actorId: string, ownerId: string, folderId: string,
  change: { type: "move"; parentId: string | null } | { type: "delete" }) {
  await lockDeckOwners(tx, [actorId, ownerId]);
  await tx.$queryRaw`SELECT id FROM "DeckFolder" WHERE id=${folderId} FOR UPDATE`;
  const folder = await tx.deckFolder.findUnique({ where: { id: folderId } });
  if (!folder || folder.ownerUserId !== ownerId) throw new FolderUndoError(stale);
  let after: DeckFolder | null = null;
  let children: { id: string; updatedAt: Date }[] = [];
  let decks: { id: string; updatedAt: Date }[] = [];
  if (change.type === "move") {
    if (change.parentId === folder.parentId) return;
    await checkFolderDestination(tx, ownerId, folderId, folder.name, change.parentId);
    after = await tx.deckFolder.update({ where: { id: folderId }, data: { parentId: change.parentId } });
  } else {
    const childRows = await tx.deckFolder.findMany({ where: { parentId: folderId }, select: { id: true, ownerUserId: true, name: true } });
    const deckRows = await tx.deck.findMany({ where: { folderId }, select: { id: true, ownerUserId: true } });
    if ([...deckRows, ...childRows].some(row => row.ownerUserId !== ownerId)) throw new FolderUndoError(stale);
    await protectDecks(tx, deckRows.map(row => row.id));
    if (childRows.length && await tx.deckFolder.findFirst({ where: { ownerUserId: ownerId, parentId: folder.parentId,
      id: { not: folderId }, name: { in: childRows.map(child => child.name) } }, select: { id: true } }))
      throw new FolderUndoError("A child folder already has a namesake in the destination.");
    // A child may share its parent's name. Vacate that sibling slot before promoting it.
    if (childRows.some(child => child.name === folder.name)) {
      await tx.deckFolder.update({ where: { id: folder.id }, data: { name: randomUUID() } });
    }
    decks = await tx.deck.updateManyAndReturn({ where: { folderId }, data: { folderId: folder.parentId }, select: { id: true, updatedAt: true } });
    children = await tx.deckFolder.updateManyAndReturn({ where: { parentId: folderId }, data: { parentId: folder.parentId }, select: { id: true, updatedAt: true } });
    await tx.deckFolder.delete({ where: { id: folderId } });
  }
  const token = randomUUID();
  await tx.$executeRaw`INSERT INTO "DeckFolderUndo" ("actorId","ownerId",token,operation,folder,"expectedFolder",children,decks,"expiresAt")
    VALUES (${actorId},${ownerId},${token},${change.type},${JSON.stringify(folder)}::jsonb,${after ? JSON.stringify(after) : null}::jsonb,
      ${JSON.stringify(children)}::jsonb,${JSON.stringify(decks)}::jsonb,clock_timestamp() + interval '5 minutes')
    ON CONFLICT ("actorId") DO UPDATE SET "ownerId"=EXCLUDED."ownerId", token=EXCLUDED.token, operation=EXCLUDED.operation,
      folder=EXCLUDED.folder, "expectedFolder"=EXCLUDED."expectedFolder", children=EXCLUDED.children, decks=EXCLUDED.decks, "expiresAt"=EXCLUDED."expiresAt"`;
}

export async function lastDeckFolderChange(db: Pick<PrismaClient, "$queryRaw">, actorId: string, admin: boolean) {
  const [receipt] = await db.$queryRaw<{ token: string; operation: string; name: string; remainingMs: number }[]>`
    SELECT token, operation, folder->>'name' AS name, (1000 * extract(epoch FROM ("expiresAt"-clock_timestamp())))::integer AS "remainingMs"
    FROM "DeckFolderUndo" WHERE "actorId"=${actorId} AND (${admin} OR "ownerId"=${actorId}) AND "expiresAt">clock_timestamp()`;
  return receipt;
}

function unchanged(before: Stamp[], current: { id: string; updatedAt: Date }[]) {
  const stamps = new Map(current.map(row => [row.id, row.updatedAt.toISOString()]));
  return before.length === current.length && before.every(row => stamps.get(row.id) === row.updatedAt);
}

export async function restoreDeckFolder(tx: Tx, actorId: string, admin: boolean, token: string) {
  const [owner] = await tx.$queryRaw<{ ownerId: string }[]>`SELECT "ownerId" FROM "DeckFolderUndo"
    WHERE "actorId"=${actorId} AND token=${token} AND (${admin} OR "ownerId"=${actorId})`;
  if (!owner) throw new FolderUndoError("This folder undo is no longer available.", "unavailable");
  await lockDeckOwners(tx, [actorId, owner.ownerId]);
  const [receipt] = await tx.$queryRaw<Receipt[]>`SELECT * FROM "DeckFolderUndo" WHERE "actorId"=${actorId}
    AND token=${token} AND "ownerId"=${owner.ownerId} AND "expiresAt">clock_timestamp() FOR UPDATE`;
  if (!receipt) throw new FolderUndoError("This folder undo is no longer available.", "unavailable");
  const { ownerId, folder, expectedFolder } = receipt;
  await checkFolderDestination(tx, ownerId, folder.id, folder.name, folder.parentId, new Set(receipt.children.map(child => child.id)));
  if (expectedFolder) {
    const result = await tx.deckFolder.updateMany({ where: { id: folder.id, ownerUserId: ownerId,
      name: expectedFolder.name, parentId: expectedFolder.parentId, updatedAt: new Date(expectedFolder.updatedAt) }, data: { parentId: folder.parentId } });
    if (result.count !== 1) throw new FolderUndoError(stale);
  } else {
    const deckIds = receipt.decks.map(row => row.id);
    const childIds = receipt.children.map(row => row.id);
    await protectDecks(tx, deckIds);
    const childWhere = { id: { in: childIds }, ownerUserId: ownerId, parentId: folder.parentId };
    const deckWhere = { id: { in: deckIds }, ownerUserId: ownerId, folderId: folder.parentId };
    const childRows = await tx.deckFolder.findMany({ where: childWhere, select: { id: true, updatedAt: true } });
    const deckRows = await tx.deck.findMany({ where: deckWhere, select: { id: true, updatedAt: true } });
    if (!unchanged(receipt.children, childRows) || !unchanged(receipt.decks, deckRows)) throw new FolderUndoError(stale);
    // Temporarily stage the parent under a unique name in case a promoted child occupies its slot.
    await tx.deckFolder.create({ data: { ...folder, name: randomUUID(), createdAt: new Date(folder.createdAt), updatedAt: new Date(folder.updatedAt) } });
    await tx.deckFolder.updateMany({ where: childWhere, data: { parentId: folder.id } });
    await tx.deck.updateMany({ where: deckWhere, data: { folderId: folder.id } });
    await tx.deckFolder.update({ where: { id: folder.id }, data: { name: folder.name, updatedAt: new Date(folder.updatedAt) } });
  }
  await tx.$executeRaw`DELETE FROM "DeckFolderUndo" WHERE "actorId"=${actorId} AND token=${token}`;
}
