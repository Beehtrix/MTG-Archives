import type { Prisma } from "@prisma/client";
import { lockDeckOwners, lockWritableDeck } from "./deck-write-fence";
import { FolderUndoError } from "./deck-folder-undo";

type Tx = Prisma.TransactionClient;

export async function ownedFolderId(db: Pick<Tx, "deckFolder">, ownerUserId: string, id: string | null) {
  if (id === null) return null;
  const folder = await db.deckFolder.findFirst({ where: { id, ownerUserId }, select: { id: true } });
  if (!folder) throw new FolderUndoError("Choose a folder owned by the deck owner.");
  return folder.id;
}

export async function checkFolderName(tx: Tx, ownerUserId: string, parentId: string | null, name: string, exceptId?: string) {
  if (!name.trim()) throw new FolderUndoError("Folder name is required.");
  const existing = await tx.deckFolder.findFirst({
    where: { ownerUserId, parentId, name, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  if (existing) throw new FolderUndoError("Folder names must be unique within the same parent folder.");
}

export async function createOwnedFolder(tx: Tx, ownerUserId: string, parentId: string | null, name: string) {
  await lockDeckOwners(tx, [ownerUserId]);
  await ownedFolderId(tx, ownerUserId, parentId);
  await checkFolderName(tx, ownerUserId, parentId, name);
  return tx.deckFolder.create({ data: { ownerUserId, parentId, name }, select: { id: true, name: true, parentId: true } });
}

export async function renameOwnedFolder(tx: Tx, ownerUserId: string, id: string, name: string) {
  await lockDeckOwners(tx, [ownerUserId]);
  const current = await tx.deckFolder.findFirst({ where: { id, ownerUserId }, select: { parentId: true } });
  if (!current) throw new FolderUndoError("Folder changed. Refresh and retry.");
  await checkFolderName(tx, ownerUserId, current.parentId, name, id);
  return tx.deckFolder.update({ where: { id }, data: { name }, select: { id: true, name: true, parentId: true } });
}

export async function fileOwnedDeck(tx: Tx, ownerUserId: string, deckId: string, folderId: string | null) {
  await lockWritableDeck(tx, deckId, ownerUserId);
  await ownedFolderId(tx, ownerUserId, folderId);
  const submitted = await tx.commanderLeagueDeck.findFirst({
    where: { archiveDeckId: deckId, submissions: { some: {} } }, select: { id: true },
  });
  if (submitted) throw new FolderUndoError("This League deck is locked because it has been submitted for a recorded match.");
  return tx.deck.update({ where: { id: deckId }, data: { folderId }, select: { id: true, name: true, folderId: true } });
}
