"use server";
import { bulkReservations } from "@/lib/bulk-cleanup-service";
import { selectedDeckStock } from "@/lib/deck-committed-printings";

import { captureDeckList, DeckUndoConflict, restoreDeckList } from "@/lib/deck-list-undo";
import { DeckStorageConflict, prepareDeckStorage } from "@/lib/deck-storage-undo";
import { captureLocationLinks, LocationDeletionError } from "@/lib/unused-location-undo";
import { InventoryDeleteUndoError } from "@/lib/inventory-delete-links";
import { addDeckPrinting } from "@/lib/deck-add-printing";

import { commitInventoryToDeckRow, deckMoveAuditMetadata, rejectLeagueInventoryCommitment } from "@/lib/deck-commit-row";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  Prisma,
  DeckFormat,
  DeckSection,
  FoilStatus,
  InventoryLocationKind,
  Visibility,
} from "@prisma/client";
import { getAccessScope, requireLogin } from "@/lib/auth";
import { findOrImportCard, normalizeCardName } from "@/lib/card-import";
import {
  addInventoryCardToLocation,
  normalizeManualInventoryQuantity,
} from "@/lib/inventory-manual";
import { moveInventoryQuantityWithinTransaction } from "@/lib/inventory-move";
import { ensureDefaultLocation } from "@/lib/inventory-locations";
import { prisma } from "@/lib/prisma";
import { lockWritableDeck, lockDeckOwners } from "@/lib/deck-write-fence";
import {
  inventoryAuditAction,
  recordInventoryAudit,
  recordInventoryAuditMany,
  type InventoryAuditCreateManyEntry,
} from "@/lib/inventory-audit";
import {
  DEFAULT_DECK_CARD_SECTION,
  canManageDeck,
  normalizePositiveQuantity,
} from "@/lib/decks";
import { parseDeckBracket } from "@/lib/deck-brackets";
import {
  auditDeckMoveSnapshot,
  ensureDeckLocation,
  matchesDeckCardPrinting,
} from "@/lib/deck-commitments";
import {
  getDeckCommittedSummary,
  returnCommittedInventoryFromDeckTx,
} from "@/lib/deck-inventory";
import { changeDeckFolder, restoreDeckFolder, FolderUndoError } from "@/lib/deck-folder-undo";
import { DECK_FOLDER_ROOT_VALUE } from "@/lib/deck-folders";
import { parseDeckTags, replaceDeckTags } from "@/lib/deck-tags";
import {
  requireLeaguePrinting,
} from "@/lib/commander-league-inventory";

import { getDeckRowCommittedQuantity, planCommittedDeckPrintings, readDeckPrintingState, syncCommittedDeckPrintings } from "@/lib/deck-committed-printings";

export async function matchCommittedDeckPrintings(fd: FormData) {
  const deckId = formString(fd, "deckId");
  const { deck } = await requireManagedDeck(deckId);
  await prisma.$transaction(async tx => {
    await lockWritableDeck(tx, deckId, deck.ownerUserId);
    const current = await tx.deck.findUniqueOrThrow({ where: { id: deckId }, include: { ownerUser: true, commanderLeagueDeck: true } });
    if (current.commanderLeagueDeck || !current.ownerUser.playerId) throw new Error("Use a personal deck with an inventory owner.");
    await syncCommittedDeckPrintings(tx, deckId, current.ownerUser.playerId);
  }, { isolationLevel: "Serializable", timeout: 60000 });
  revalidatePath(`/decks/${deckId}`);
  revalidatePath("/decks");
}

function formString(fd: FormData, name: string) {
  return String(fd.get(name) || "").trim();
}

function formPercent(fd: FormData, name: string, fallback: number) {
  const value = Number(fd.get(name));
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function formRange(
  fd: FormData,
  name: string,
  fallback: number,
  min: number,
  max: number,
) {
  const value = Number(fd.get(name));
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function enumValue<T extends Record<string, string>>(
  enumObject: T,
  value: string,
  fallback: T[keyof T],
): T[keyof T] {
  return Object.values(enumObject).includes(value)
    ? (value as T[keyof T])
    : fallback;
}

async function requireManagedFolder(folderId: string) {
  const user = await requireLogin();
  const scope = await getAccessScope(user);
  const folder = await prisma.deckFolder.findUnique({
    where: { id: folderId },
  });
  if (!folder) throw new Error("Folder not found.");
  if (scope?.mode !== "admin" && folder.ownerUserId !== user.id) {
    throw new Error("You can only manage your own folders.");
  }
  return { user, folder, adminMode: scope?.mode === "admin" };
}

async function requireManagedDeck(deckId: string) {
  const user = await requireLogin();
  const scope = await getAccessScope(user);
  const deck = await prisma.deck.findUnique({
    where: { id: deckId },
    include: {
      ownerUser: { select: { playerId: true } },
      commanderLeagueDeck: {
        include: {
          submissions: { select: { id: true } },
          league: {
            include: {
              members: { where: { userId: user.id, active: true } },
            },
          },
        },
      },
    },
  });
  if (!deck) throw new Error("Deck not found.");
  const leagueAdmin = deck.commanderLeagueDeck?.league.members.some(
    (member) => member.role === "ADMIN",
  );
  if (!canManageDeck(user, deck, scope?.mode === "admin") && !leagueAdmin) {
    throw new Error("You can only edit your own decks.");
  }
  if (deck.commanderLeagueDeck?.submissions.length) {
    throw new Error(
      "This League deck is locked because it has been submitted for a recorded match.",
    );
  }
  return { user, deck, adminMode: scope?.mode === "admin" };
}


async function ensureUniqueFolderName(
  db: Pick<Prisma.TransactionClient, "deckFolder">,
  ownerUserId: string,
  parentId: string | null,
  name: string,
  exceptId?: string,
) {
  const existing = await db.deckFolder.findFirst({
    where: {
      ownerUserId,
      parentId,
      name,
      ...(exceptId ? { id: { not: exceptId } } : {}),
    },
    select: { id: true },
  });
  if (existing)
    throw new Error(
      "Folder names must be unique within the same parent folder.",
    );
}

async function validatedFolderId(ownerUserId: string, folderId: string, db: Pick<Prisma.TransactionClient, "deckFolder"> = prisma) {
  if (!folderId || folderId === DECK_FOLDER_ROOT_VALUE) return null;
  const folder = await db.deckFolder.findFirst({
    where: { id: folderId, ownerUserId },
    select: { id: true },
  });
  if (!folder) throw new Error("Choose a folder owned by the deck owner.");
  return folder.id;
}

export async function createDeckFolder(fd: FormData) {
  const user = await requireLogin();
  const name = formString(fd, "name");
  if (!name) throw new Error("Folder name is required.");
  await prisma.$transaction(async tx => {
    await lockDeckOwners(tx, [user.id]);
    const parentId = await validatedFolderId(user.id, formString(fd, "parentId"), tx);
    await ensureUniqueFolderName(tx, user.id, parentId, name);
    await tx.deckFolder.create({ data: { ownerUserId: user.id, parentId, name } });
  });
  revalidatePath("/decks");
}

export async function renameDeckFolder(fd: FormData) {
  const folderId = formString(fd, "folderId");
  const name = formString(fd, "name");
  if (!name) throw new Error("Folder name is required.");
  const { folder } = await requireManagedFolder(folderId);
  await prisma.$transaction(async tx => {
    await lockDeckOwners(tx, [folder.ownerUserId]);
    const current = await tx.deckFolder.findFirst({ where: { id: folderId, ownerUserId: folder.ownerUserId } });
    if (!current) throw new Error("Folder changed. Refresh and retry.");
    await ensureUniqueFolderName(tx, current.ownerUserId, current.parentId, name, folderId);
    await tx.deckFolder.update({ where: { id: folderId }, data: { name } });
  });
  revalidatePath("/decks");
}

function returnToDeckLibrary(fd: FormData, outcome: string) {
  const params = new URLSearchParams(formString(fd, "libraryQuery"));
  params.set("folderUndo", outcome);
  redirect(`/decks?${params}`);
}

export async function moveDeckFolder(fd: FormData) {
  const folderId = formString(fd, "folderId");
  const { user, folder } = await requireManagedFolder(folderId);
  const parentId = formString(fd, "parentId");
  await prisma.$transaction(tx => changeDeckFolder(tx, user.id, folder.ownerUserId, folderId, {
    type: "move", parentId: !parentId || parentId === DECK_FOLDER_ROOT_VALUE ? null : parentId,
  }));
  revalidatePath("/decks");
  if (fd.has("libraryQuery")) returnToDeckLibrary(fd, "moved");
}

export async function deleteDeckFolder(fd: FormData) {
  const folderId = formString(fd, "folderId");
  const { user, folder } = await requireManagedFolder(folderId);
  await prisma.$transaction(tx => changeDeckFolder(tx, user.id, folder.ownerUserId, folderId, { type: "delete" }));
  revalidatePath("/decks");
  if (fd.has("libraryQuery")) returnToDeckLibrary(fd, "deleted");
}

export async function undoDeckFolderChange(fd: FormData) {
  const user = await requireLogin();
  const scope = await getAccessScope(user);
  let result = "restored";
  try {
    await prisma.$transaction(tx => restoreDeckFolder(tx, user.id, scope?.mode === "admin", formString(fd, "token")));
  } catch (error) {
    if (error instanceof FolderUndoError) result = error.code;
    else if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2003", "P2025", "P2034"].includes(error.code)) result = "changed";
    else throw error;
  }
  revalidatePath("/decks");
  returnToDeckLibrary(fd, result);
}

export async function moveDeckToFolder(fd: FormData) {
  const deckId = formString(fd, "deckId");
  const { deck } = await requireManagedDeck(deckId);
  const folderId = await validatedFolderId(
    deck.ownerUserId,
    formString(fd, "folderId"),
  );
  await prisma.$transaction(async tx => {
    await lockWritableDeck(tx, deckId, deck.ownerUserId);
    await tx.deck.update({ where: { id: deckId }, data: { folderId } });
  });
  revalidatePath("/decks");
  revalidatePath(`/decks/${deckId}`);
}

export async function updateDeckFromIndex(fd: FormData) {
  const deckId = formString(fd, "deckId");
  const { adminMode, user, deck } = await requireManagedDeck(deckId);
  if (deck.commanderLeagueDeck) {
    throw new Error("Manage League decks from the League workspace.");
  }
  const name = formString(fd, "name");
  if (!name) throw new Error("Deck name is required.");
  if (adminMode && deck.ownerUserId !== user.id) {
    console.info("admin_update_deck_from_index", {
      deckId,
      changedByUserId: user.id,
    });
  }
  const visibility = enumValue(
    Visibility,
    formString(fd, "visibility"),
    deck.visibility,
  );
  const bracket = parseDeckBracket(fd.get("bracket"));
  const folderId = await validatedFolderId(
    deck.ownerUserId,
    formString(fd, "folderId"),
  );
  const tags = parseDeckTags(fd.get("tags"));
  await prisma.$transaction(async (tx) => {
    await lockWritableDeck(tx, deckId, deck.ownerUserId);
    await tx.deck.update({
      where: { id: deckId },
      data: {
        name,
        format: enumValue(DeckFormat, formString(fd, "format"), deck.format),
        visibility,
        bracket,
        bracketUpdatedAt:
          bracket !== deck.bracket ? new Date() : deck.bracketUpdatedAt,
        folderId,
      },
    });
    await replaceDeckTags(tx, {
      deckId,
      ownerUserId: deck.ownerUserId,
      tags,
    });
    const existingDeckLocation = await tx.inventoryLocation.findUnique({
      where: { deckId },
    });
    if (existingDeckLocation) {
      await ensureDeckLocation(tx, {
        id: deckId,
        name,
        visibility,
        ownerUser: { playerId: deck.ownerUser.playerId },
      });
    }
  });
  revalidatePath("/decks");
  revalidatePath(`/decks/${deckId}`);
}

export async function createDeck(fd: FormData) {
  const user = await requireLogin();
  const name = formString(fd, "name");
  if (!name) throw new Error("Deck name is required.");
  const tags = parseDeckTags(fd.get("tags"));
  const folderId = await validatedFolderId(user.id, formString(fd, "folderId"));
  const deck = await prisma.$transaction(async (tx) => {
    await lockDeckOwners(tx, [user.id]);
    const created = await tx.deck.create({
      data: {
        ownerUserId: user.id,
        name,
        description: formString(fd, "description") || null,
        format: enumValue(
          DeckFormat,
          formString(fd, "format"),
          DeckFormat.CASUAL,
        ),
        visibility: enumValue(
          Visibility,
          formString(fd, "visibility"),
          Visibility.INHERIT,
        ),
        bracket: parseDeckBracket(fd.get("bracket")),
        bracketUpdatedAt: fd.get("bracket") ? new Date() : null,
        folderId,
      },
    });
    await replaceDeckTags(tx, {
      deckId: created.id,
      ownerUserId: user.id,
      tags,
    });
    return created;
  });
  revalidatePath("/decks");
  redirect(`/decks/${deck.id}`);
}

export async function updateDeck(fd: FormData) {
  const deckId = formString(fd, "deckId");
  const { adminMode, user, deck } = await requireManagedDeck(deckId);
  const name = formString(fd, "name");
  if (!name) throw new Error("Deck name is required.");
  if (adminMode && deck.ownerUserId !== user.id) {
    console.info("admin_update_deck", { deckId, changedByUserId: user.id });
  }
  const visibility = enumValue(
    Visibility,
    formString(fd, "visibility"),
    Visibility.INHERIT,
  );
  const bracket = parseDeckBracket(fd.get("bracket"));
  const tags = parseDeckTags(fd.get("tags"));
  const folderId = deck.commanderLeagueDeck ? deck.folderId : await validatedFolderId(
    deck.ownerUserId,
    formString(fd, "folderId"),
  );
  await prisma.$transaction(async (tx) => {
    await lockWritableDeck(tx, deckId, deck.ownerUserId);
    await tx.deck.update({
      where: { id: deckId },
      data: {
        name,
        description: formString(fd, "description") || null,
        format: deck.commanderLeagueDeck
          ? DeckFormat.COMMANDER
          : enumValue(DeckFormat, formString(fd, "format"), DeckFormat.CASUAL),
        visibility: deck.commanderLeagueDeck ? Visibility.PUBLIC : visibility,
        bracket,
        bracketUpdatedAt:
          bracket !== deck.bracket ? new Date() : deck.bracketUpdatedAt,
        bannerPositionX: formPercent(fd, "bannerPositionX", 50),
        bannerPositionY: formPercent(fd, "bannerPositionY", 50),
        bannerZoom: formRange(fd, "bannerZoom", 100, 60, 500),
        folderId,
      },
    });
    await replaceDeckTags(tx, {
      deckId,
      ownerUserId: deck.ownerUserId,
      tags,
    });
      const existingDeckLocation = await tx.inventoryLocation.findUnique({
      where: { deckId },
    });
    if (existingDeckLocation) {
      await ensureDeckLocation(tx, {
        id: deckId,
        name,
        visibility,
        ownerUser: { playerId: deck.ownerUser.playerId },
      });
    }
  });
  revalidatePath("/decks");
  revalidatePath(`/decks/${deckId}`);
}

export async function deleteDeck(fd: FormData) {
  const deckId = formString(fd, "deckId");
  const { adminMode, user, deck } = await requireManagedDeck(deckId);
  const destinationLocationId = formString(fd, "destinationLocationId");
  const strongConfirmation = formString(fd, "strongConfirmation");
  if (adminMode && deck.ownerUserId !== user.id) {
    console.info("admin_delete_deck", { deckId, changedByUserId: user.id });
  }
  const undoToken = await prisma.$transaction(async (tx) => {
    await lockWritableDeck(tx, deckId, deck.ownerUserId);
    const { playerId: ownerPlayerId } = await tx.user.findUniqueOrThrow({
      where: { id: deck.ownerUserId }, select: { playerId: true },
    });
    const storage = await prepareDeckStorage(tx, deckId, ownerPlayerId, destinationLocationId);
    const committedQuantity = ownerPlayerId
      ? (await getDeckCommittedSummary(tx, { deckId, ownerPlayerId })).committedQuantity
      : 0;
    if (committedQuantity > 0 && !destinationLocationId) {
      throw new Error(
        `This deck has ${committedQuantity} committed physical cards. Choose a destination location before deleting it.`,
      );
    }
    if (committedQuantity > 0 && strongConfirmation !== "DELETE") {
      throw new Error(
        "Type DELETE to confirm returning committed inventory and deleting this deck.",
      );
    }
    const token = await captureDeckList(tx, deckId, user.id, adminMode, storage?.id);
    if (ownerPlayerId && committedQuantity > 0) {
      await returnCommittedInventoryFromDeckTx(tx, {
        actorUserId: user.id,
        ownerPlayerId,
        deckId,
        deckName: deck.name,
        destinationLocationId,
        destinationLocationSection: formString(fd, "destinationLocationSection"),
        mode: "returned_from_deck_for_delete",
        beforeReturn: storage?.beforeReturn,
        reason: `Returned committed inventory before deleting deck “${deck.name}”.`,
      });
    }
    if (storage) {
      if (!token) throw new DeckStorageConflict("The deck storage changed before deletion.");
      const remaining = await tx.inventoryItem.count({
        where: { locationId: storage.id, quantity: { gt: 0 } },
      });
      if (remaining > 0) {
        throw new Error(
          "Cannot delete deck while committed inventory remains in its deck location.",
        );
      }
      const finishLinks = await captureLocationLinks(tx, storage.id);
      await tx.inventoryLocation.delete({ where: { id: storage.id } });
      await storage.finish(token, await finishLinks());
    }
    await tx.deck.delete({ where: { id: deckId } });
    return token;
  }, { timeout: 30_000 });
  revalidatePath("/decks");
  revalidatePath("/inventory");
  revalidatePath("/locations");
  const league = deck.commanderLeagueDeck?.league;
  const deletedQuery = undoToken ? '?deletedDeck=' + encodeURIComponent(undoToken) : '';
  if (league?.members.length) {
    revalidatePath(`/league/${league.id}/decks`);
    redirect(`/league/${league.id}/decks${deletedQuery}`);
  }
  redirect('/decks' + deletedQuery);
}

export async function undoDeckDeletion(fd: FormData) {
  const user = await requireLogin();
  const scope = await getAccessScope(user);
  let deckId: string;
  try {
    deckId = await prisma.$transaction(tx => restoreDeckList(tx, user.id, formString(fd, "token"), scope?.mode === "admin"), { timeout: 30_000 });
  } catch (error) {
    // Missing catalog rows and reused IDs are conflicts. The transaction rolls
    // back the entire restore, including its receipt, on either condition.
    const constraint = error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2010"
      && ["23503", "23505"].includes(String(error.meta?.code));
    if (error instanceof DeckUndoConflict || error instanceof DeckStorageConflict || error instanceof LocationDeletionError ||
        error instanceof InventoryDeleteUndoError || constraint) redirect("/decks?deckUndo=unavailable");
    throw error;
  }
  revalidatePath("/decks");
  revalidatePath('/decks/' + deckId);
  revalidatePath("/inventory");
  revalidatePath("/locations");
  const leagueDeck = await prisma.commanderLeagueDeck.findUnique({
    where: { archiveDeckId: deckId }, select: { leagueId: true },
  });
  if (leagueDeck) revalidatePath(`/league/${leagueDeck.leagueId}/decks`);
  redirect('/decks/' + deckId);
}

export async function returnAllCommittedDeckInventory(fd: FormData) {
  const deckId = formString(fd, "deckId");
  const destinationLocationId = formString(fd, "destinationLocationId");
  const { user, deck } = await requireManagedDeck(deckId);
  rejectLeagueInventoryCommitment(deck);
  const ownerPlayerId = deck.ownerUser.playerId;
  if (!ownerPlayerId)
    throw new Error("Deck owner does not have an inventory owner profile.");
  await prisma.$transaction(async (tx) => {
    await lockWritableDeck(tx, deckId, deck.ownerUserId);
    return returnCommittedInventoryFromDeckTx(tx, {
      actorUserId: user.id,
      ownerPlayerId,
      deckId,
      deckName: deck.name,
      destinationLocationId,
      destinationLocationSection: formString(fd, "destinationLocationSection"),
      mode: "bulk_returned_from_deck",
    });
  });
  revalidatePath(`/decks/${deckId}`);
  revalidatePath("/inventory");
  revalidatePath("/locations");
}

export async function addDeckCard(fd: FormData) {
  const deckId = formString(fd, "deckId");
  await requireManagedDeck(deckId);
  const cardId = formString(fd, "cardId");
  const scryfallId = formString(fd, "scryfallId");
  const cardName = formString(fd, "cardName");
  const section = enumValue(
    DeckSection,
    formString(fd, "section"),
    DEFAULT_DECK_CARD_SECTION,
  );
  const quantity = normalizePositiveQuantity(fd.get("quantity"));
  const commitImmediately = formString(fd, "commitImmediately") === "on";
  const inventoryItemId = formString(fd, "inventoryItemId");
  const addInventoryCopy = formString(fd, "addInventoryCopy") === "on";
  const commitNewInventoryCopy =
    addInventoryCopy && formString(fd, "commitNewInventoryCopy") === "on";
  const inventoryLocationId = formString(fd, "inventoryLocationId");
  const inventoryQuantity = addInventoryCopy
    ? normalizeManualInventoryQuantity(fd.get("inventoryQuantity"))
    : 0;
  const notes = formString(fd, "notes") || null;

  let card = cardId
    ? await prisma.card.findUnique({ where: { id: cardId } })
    : null;
  if (!card && scryfallId) {
    const match = await findOrImportCard({
      scryfallId,
      name: cardName || scryfallId,
    });
    card = match.card;
  }
  if (!card)
    throw new Error(
      "Select a specific card printing before adding it to the deck.",
    );

  const { user, deck } = await requireManagedDeck(deckId);
  if (deck.commanderLeagueDeck) {
    await requireLeaguePrinting(deck.commanderLeagueDeck.leagueId, card.id);
  }
  if (deck.commanderLeagueDeck && (commitImmediately || addInventoryCopy)) {
    rejectLeagueInventoryCommitment(deck);
  }
  if (commitImmediately && !deck.ownerUser.playerId) {
    throw new Error("Deck owner is not linked to an inventory owner.");
  }
  if (commitImmediately && !inventoryItemId) {
    throw new Error("Choose an owned inventory location to commit from.");
  }
  if (addInventoryCopy && !deck.ownerUser.playerId) {
    throw new Error("Deck owner is not linked to an inventory owner.");
  }
  if (addInventoryCopy && !inventoryLocationId) {
    throw new Error(
      "Choose a destination location for the new inventory copy.",
    );
  }
  if (commitImmediately && addInventoryCopy) {
    throw new Error(
      "Choose either an existing inventory copy or a newly added physical copy.",
    );
  }
  if (commitNewInventoryCopy && inventoryQuantity > quantity) {
    throw new Error(
      "Newly committed physical copies cannot exceed the deck quantity being added.",
    );
  }

  await prisma.$transaction(async (tx) => {
    await lockWritableDeck(tx, deckId, deck.ownerUserId);
    await addDeckPrinting(tx,deckId,card,section,quantity,notes);

    if (addInventoryCopy) {
      const added = await addInventoryCardToLocation(tx, {
        ownerPlayerId: deck.ownerUser.playerId!,
        cardId: card.id,
        locationId: inventoryLocationId,
        quantity: inventoryQuantity,
        foilStatus: formString(fd, "inventoryFoilStatus") || FoilStatus.NONFOIL,
        condition: formString(fd, "inventoryCondition") || "NM",
        language: formString(fd, "inventoryLanguage") || "EN",
        notes,
        actingUserId: user.id,
        reason: `Added physical copy while adding ${card.name} to ${deck.name}.`,
      });

      if (commitNewInventoryCopy) {
        const deckLocation = await ensureDeckLocation(tx, deck);
        const move = await moveInventoryQuantityWithinTransaction(tx, {
          inventoryItemId: added.inventory.id,
          toLocationId: deckLocation.id,
          quantity: inventoryQuantity,
        });
        const metadata = deckMoveAuditMetadata({
          deckId: deck.id,
          deckName: deck.name,
          cardName: card.name,
          sourceLocationId: added.location.id,
          sourceLocationName: added.location.name,
          destinationLocationId: deckLocation.id,
          destinationLocationName: deckLocation.name,
          quantityMoved: inventoryQuantity,
          beforeSourceQuantity: move.source.quantity,
          afterSourceQuantity: move.sourceAfterQuantity,
          beforeDestinationQuantity: move.destinationBeforeQuantity,
          afterDestinationQuantity: move.destinationAfterQuantity,
        });
        await recordInventoryAudit({
          tx,
          inventoryItemId: move.auditInventoryItemId,
          actingUserId: user.id,
          action: inventoryAuditAction.committedToDeck,
          before: auditDeckMoveSnapshot(move.source, metadata),
          after: auditDeckMoveSnapshot(
            {
              ...move.source,
              locationId: deckLocation.id,
              quantity: inventoryQuantity,
            },
            metadata,
          ),
          reason: `Added and committed ${inventoryQuantity} new ${card.name} to ${deck.name}.`,
        });
      }
    }

    if (!commitImmediately) return;

    const source = await tx.inventoryItem.findFirst({
      where: {
        id: inventoryItemId,
        currentOwnerId: deck.ownerUser.playerId!,
        cardId: card.id,
        quantity: { gte: quantity },
      },
      include: { card: true, location: true },
    });
    if (!source || source.location?.kind === InventoryLocationKind.DECK) {
      throw new Error("Available matching inventory copy not found.");
    }
    const deckLocation = await ensureDeckLocation(tx, deck);
    const move = await moveInventoryQuantityWithinTransaction(tx, {
      inventoryItemId: source.id,
      toLocationId: deckLocation.id,
      quantity,
    });
    const metadata = deckMoveAuditMetadata({
      deckId: deck.id,
      deckName: deck.name,
      cardName: card.name,
      sourceLocationId: source.locationId,
      sourceLocationName: source.location?.name ?? "Unassigned",
      destinationLocationId: deckLocation.id,
      destinationLocationName: deckLocation.name,
      quantityMoved: quantity,
      beforeSourceQuantity: source.quantity,
      afterSourceQuantity: move.sourceAfterQuantity,
      beforeDestinationQuantity: move.destinationBeforeQuantity,
      afterDestinationQuantity: move.destinationAfterQuantity,
    });
    await recordInventoryAudit({
      tx,
      inventoryItemId: move.auditInventoryItemId,
      actingUserId: user.id,
      action: inventoryAuditAction.committedToDeck,
      before: auditDeckMoveSnapshot(source, metadata),
      after: auditDeckMoveSnapshot(
        { ...source, locationId: deckLocation.id, quantity },
        metadata,
      ),
      reason: `Added and committed ${quantity} ${card.name} to ${deck.name}.`,
    });
  });
  revalidatePath(`/decks/${deckId}`);
  revalidatePath("/inventory");
  revalidatePath("/locations");
}

export async function updateDeckCard(fd: FormData) {
  const deckId = formString(fd, "deckId");
  const deckCardId = formString(fd, "deckCardId");
  const section = enumValue(
    DeckSection,
    formString(fd, "section"),
    DEFAULT_DECK_CARD_SECTION,
  );
  const quantity = normalizePositiveQuantity(fd.get("quantity"));
  const notes = formString(fd, "notes") || null;
  const { user, deck } = await requireManagedDeck(deckId);
  const maybeboardCommittedMode = formString(fd, "maybeboardCommittedMode");
  const destinationLocationId = formString(fd, "destinationLocationId");
  const ownerPlayerId = deck.ownerUser.playerId;
  await prisma.$transaction(async (tx) => {
    await lockWritableDeck(tx, deckId, deck.ownerUserId);
    const deckCard = await tx.deckCard.findFirst({
      where: { id: deckCardId, deckId },
    });
    if (!deckCard) throw new Error("Deck card not found.");
    if (
      section === DeckSection.MAYBEBOARD &&
      deckCard.section !== DeckSection.MAYBEBOARD &&
      ownerPlayerId
    ) {
      const { quantities } = await selectedDeckStock(tx, deckId, ownerPlayerId, [deckCard.id]);
      if (quantities.size) {
        if (maybeboardCommittedMode === "return") {
          await returnCommittedInventoryFromDeckTx(tx, {
            actorUserId: user.id,
            ownerPlayerId,
            deckId,
            deckName: deck.name,
            destinationLocationId,
            destinationLocationSection: formString(fd, "destinationLocationSection"),
            mode: "returned_from_deck_for_maybeboard",
            quantities,
            reason: `Returned committed copies before moving ${deckCard.cardName} to maybeboard.`,
          });
        } else if (maybeboardCommittedMode !== "keep") {
          throw new Error(
            "Return committed copies to inventory or explicitly keep them committed before moving this card to Maybeboard.",
          );
        }
      }
    }
    if (ownerPlayerId && quantity < deckCard.quantity) {
      const stock = await selectedDeckStock(tx, deckId, ownerPlayerId, [deckCard.id]);
      const committed = [...stock.quantities.values()].reduce((total, copies) => total + copies, 0);
      if (quantity < committed) {
        throw new Error(`This row has ${committed} committed copies. Return copies to inventory before lowering the listed quantity.`);
      }
    }
    const duplicate = deckCard.cardId
      ? await tx.deckCard.findFirst({
          where: {
            deckId,
            cardId: deckCard.cardId,
            section,
            id: { not: deckCard.id },
          },
        })
      : null;
    if (duplicate) {
      await tx.deckCard.update({
        where: { id: duplicate.id },
        data: {
          quantity: duplicate.quantity + quantity,
          notes: notes || duplicate.notes,
          isCommander:
            duplicate.isCommander || section === DeckSection.COMMANDER,
        },
      });
      await tx.deckCard.delete({ where: { id: deckCard.id } });
    } else {
      await tx.deckCard.update({
        where: { id: deckCard.id },
        data: {
          quantity,
          section,
          isCommander: section === DeckSection.COMMANDER,
          notes,
        },
      });
    }
  });
  revalidatePath(`/decks/${deckId}`);
}

export async function removeDeckCard(fd: FormData) {
  const deckId = formString(fd, "deckId");
  const deckCardId = formString(fd, "deckCardId");
  const destinationLocationId = formString(fd, "destinationLocationId");
  const { user, deck } = await requireManagedDeck(deckId);
  const ownerPlayerId = deck.ownerUser.playerId;
  await prisma.$transaction(async (tx) => {
    await lockWritableDeck(tx, deckId, deck.ownerUserId);
    const deckCard = await tx.deckCard.findFirst({
      where: { id: deckCardId, deckId },
    });
    if (!deckCard) return;
    if (ownerPlayerId) {
      const { quantities } = await selectedDeckStock(tx, deckId, ownerPlayerId, [deckCard.id]);
      if (quantities.size) {
        if (!destinationLocationId) {
          throw new Error(
            "This card has committed copies in the deck. Return them to inventory before removing it.",
          );
        }
        await returnCommittedInventoryFromDeckTx(tx, {
          actorUserId: user.id,
          ownerPlayerId,
          deckId,
          deckName: deck.name,
          destinationLocationId,
          destinationLocationSection: formString(fd, "destinationLocationSection"),
          mode: "returned_from_deck_for_remove",
          quantities,
          reason: `Returned committed copies before removing ${deckCard.cardName} from the deck list.`,
        });
      }
    }
    await tx.deckCard.deleteMany({ where: { id: deckCardId, deckId } });
  });
  revalidatePath(`/decks/${deckId}`);
  revalidatePath("/inventory");
  revalidatePath("/locations");
}

export async function addRealCopyToDeck(fd: FormData) {
  const deckId = formString(fd, "deckId");
  const deckCardId = formString(fd, "deckCardId");
  const cardId = formString(fd, "cardId");
  const quantity = normalizeManualInventoryQuantity(fd.get("quantity"));
  const { user, deck } = await requireManagedDeck(deckId);
  rejectLeagueInventoryCommitment(deck);
  if (!deck.ownerUser.playerId) {
    throw new Error("Deck owner is not linked to an inventory owner.");
  }
  if (!cardId) throw new Error("Select a printing before adding inventory.");

  await prisma.$transaction(async (tx) => {
    await lockWritableDeck(tx, deckId, deck.ownerUserId);
    const [deckCard, selectedCard] = await Promise.all([
      tx.deckCard.findFirst({ where: { id: deckCardId, deckId } }),
      tx.card.findUnique({ where: { id: cardId } }),
    ]);
    if (!deckCard) throw new Error("Deck card not found.");
    if (!selectedCard)
      throw new Error("Selected card printing no longer exists.");
    const selectedCardMatchesRow =
      deckCard.oracleId && selectedCard.oracleId
        ? deckCard.oracleId === selectedCard.oracleId
        : normalizeCardName(deckCard.cardName) ===
          normalizeCardName(selectedCard.name);
    if (!selectedCardMatchesRow) {
      throw new Error("Choose a printing of this deck card.");
    }

    const [defaultLocation, deckLocation] = await Promise.all([
      ensureDefaultLocation(tx, deck.ownerUser.playerId!),
      ensureDeckLocation(tx, deck),
    ]);
    const remainingNeeded = Math.max(
      0,
      deckCard.quantity -
        (await getDeckRowCommittedQuantity(
          tx,
          deck.id,
          deckCard.id,
          await tx.inventoryItem.findMany({
            where: {
              currentOwnerId: deck.ownerUser.playerId!,
              quantity: { gt: 0 },
              locationId: deckLocation.id,
            },
            include: { card: true, location: true },
          }),
        )),
    );
    if (quantity > remainingNeeded) {
      throw new Error(
        `Only ${remainingNeeded} more cards can be committed for this deck row.`,
      );
    }

    const added = await addInventoryCardToLocation(tx, {
      ownerPlayerId: deck.ownerUser.playerId!,
      cardId: selectedCard.id,
      locationId: defaultLocation.id,
      quantity,
      foilStatus: formString(fd, "foilStatus") || FoilStatus.NONFOIL,
      condition: formString(fd, "condition") || "NM",
      language: formString(fd, "language") || "EN",
      notes: formString(fd, "notes") || null,
      actingUserId: user.id,
      reason: `Added real copy to commit to ${deck.name}.`,
    });

    if (deckCard.cardId !== selectedCard.id) {
      await tx.deckCard.update({
        where: { id: deckCard.id },
        data: {
          cardId: selectedCard.id,
          scryfallId: selectedCard.scryfallId,
          oracleId: selectedCard.oracleId,
          cardName: selectedCard.name,
        },
      });
    }

    const move = await moveInventoryQuantityWithinTransaction(tx, {
      inventoryItemId: added.inventory.id,
      toLocationId: deckLocation.id,
      quantity,
    });
    const metadata = deckMoveAuditMetadata({
      deckId: deck.id,
      deckName: deck.name,
      cardName: selectedCard.name,
      sourceLocationId: added.location.id,
      sourceLocationName: added.location.name,
      destinationLocationId: deckLocation.id,
      destinationLocationName: deckLocation.name,
      quantityMoved: quantity,
      beforeSourceQuantity: move.source.quantity,
      afterSourceQuantity: move.sourceAfterQuantity,
      beforeDestinationQuantity: move.destinationBeforeQuantity,
      afterDestinationQuantity: move.destinationAfterQuantity,
    });
    await recordInventoryAudit({
      tx,
      inventoryItemId: move.auditInventoryItemId,
      actingUserId: user.id,
      action: inventoryAuditAction.committedToDeck,
      before: auditDeckMoveSnapshot(move.source, metadata),
      after: auditDeckMoveSnapshot(
        { ...move.source, locationId: deckLocation.id, quantity },
        metadata,
      ),
      reason: `Added and committed ${quantity} ${selectedCard.name} to ${deck.name}.`,
    });
  });
  revalidatePath(`/decks/${deckId}`);
  revalidatePath("/inventory");
  revalidatePath("/locations");
}

export async function commitDeckCardToDeck(fd: FormData) {
  const deckId = formString(fd, "deckId");
  const deckCardId = formString(fd, "deckCardId");
  const inventoryItemId = formString(fd, "inventoryItemId");
  const quantity = Number(fd.get("quantity"));
  if (!Number.isSafeInteger(quantity) || quantity < 1) throw new Error("Choose a positive whole quantity.");
  const { user, deck } = await requireManagedDeck(deckId);
  rejectLeagueInventoryCommitment(deck);
  if (!deck.ownerUser.playerId) {
    throw new Error("Deck owner is not linked to an inventory owner.");
  }

  await prisma.$transaction(async (tx) => {
    await commitInventoryToDeckRow(tx, user.id, deck.ownerUserId, { deckId, deckCardId, inventoryItemId, quantity,
      sourceRevision: formString(fd, "sourceRevision") || undefined });
  });
  revalidatePath(`/decks/${deckId}`);
  revalidatePath("/inventory");
  revalidatePath("/locations");
}

export async function bulkCommitDeckCardsToDeck(fd: FormData) {
  const deckId = formString(fd, "deckId");
  const raw = formString(fd, "movesJson");
  const moves = JSON.parse(raw || "[]") as Array<{
    deckCardId?: string;
    inventoryItemId?: string;
    sourceRevision?: string;
    quantity?: number;
  }>;
  const validMoves = moves.filter(
    (move) =>
      move.deckCardId &&
      move.inventoryItemId &&
      Number.isInteger(move.quantity) &&
      Number(move.quantity) > 0,
  );
  if (!validMoves.length) throw new Error("No available cards to commit.");
  const { user, deck } = await requireManagedDeck(deckId);
  rejectLeagueInventoryCommitment(deck);
  if (!deck.ownerUser.playerId) {
    throw new Error("Deck owner is not linked to an inventory owner.");
  }

  await prisma.$transaction(async (tx) => {
    await lockWritableDeck(tx, deckId, deck.ownerUserId);
    const deckLocation = await ensureDeckLocation(tx, deck);
    const auditLogs: InventoryAuditCreateManyEntry[] = [];
    // Lock every source lot up front in a stable order, then commit only
    // copies that no active trade holds.
    const sourceIds = [...new Set(validMoves.map((move) => move.inventoryItemId!))].sort();
    const locked = await tx.$queryRaw<Array<{ id: string; updatedAt: Date }>>`
      SELECT id, "updatedAt" FROM "InventoryItem" WHERE id = ANY(${sourceIds}) ORDER BY id FOR UPDATE
    `;
    const revisions = new Map(locked.map(item => [item.id, item.updatedAt.toISOString()]));
    for (const move of validMoves) {
      if (move.sourceRevision && move.sourceRevision !== revisions.get(move.inventoryItemId!))
        throw new Error("A selected copy or its storage section changed. Refresh the deck and review the proposed moves again.");
    }
    const changedRows = new Set<string>();
    const ownerPlayerId = deck.ownerUser.playerId!;
    const [state, sources, reservedBySource] = await Promise.all([
      readDeckPrintingState(tx, deckId, ownerPlayerId),
      tx.inventoryItem.findMany({
        where: { id: { in: sourceIds }, currentOwnerId: ownerPlayerId, quantity: { gt: 0 } },
        include: { card: true, location: true },
      }),
      bulkReservations(tx, sourceIds),
    ]);
    const rowsById = new Map(state.rows.map(row => [row.id, row]));
    const sourcesById = new Map(sources.map(source => [source.id, source]));
    const stockById = new Map(state.stock.map(item => [item.id, item]));
    const committedByRow = new Map(planCommittedDeckPrintings(state.rows, state.stock).map(plan => [plan.rowId, plan.committed]));
    for (const moveInput of validMoves) {
      const quantity = Math.min(999, Number(moveInput.quantity));
      const deckCard = rowsById.get(moveInput.deckCardId!);
      const source = sourcesById.get(moveInput.inventoryItemId!);
      if (!deckCard || !source) continue;
      if (source.location && (!source.location.active || source.location.ownerPlayerId !== deck.ownerUser.playerId))
        throw new Error("This storage location is unavailable.");
      if (source.location?.kind === InventoryLocationKind.DECK) continue;
      const matchType = matchesDeckCardPrinting(deckCard, {
        id: source.id,
        cardId: source.cardId,
        quantity: source.quantity,
        card: source.card,
        location: source.location,
      });
      if (!matchType) continue;
      const committed = committedByRow.get(deckCard.id) ?? 0;
      const quantityToMove = Math.min(
        quantity,
        source.quantity - (reservedBySource.get(source.id) ?? 0),
        Math.max(0, deckCard.quantity - committed),
      );
      if (quantityToMove <= 0) continue;
      if (matchType === "other") changedRows.add(deckCard.id);
      const move = await moveInventoryQuantityWithinTransaction(tx, {
        inventoryItemId: source.id,
        toLocationId: deckLocation.id,
        quantity: quantityToMove,
      });
      const metadata = deckMoveAuditMetadata({
        deckId: deck.id,
        deckName: deck.name,
        cardName: source.card.name,
        sourceLocationId: source.locationId,
        sourceLocationName: source.location?.name ?? "Unassigned",
        destinationLocationId: deckLocation.id,
        destinationLocationName: deckLocation.name,
        quantityMoved: quantityToMove,
        beforeSourceQuantity: source.quantity,
        afterSourceQuantity: move.sourceAfterQuantity,
        beforeDestinationQuantity: move.destinationBeforeQuantity,
        afterDestinationQuantity: move.destinationAfterQuantity,
      });
      auditLogs.push({
        inventoryItemId: move.auditInventoryItemId,
        changedByUserId: user.id,
        changeType: inventoryAuditAction.bulkCommittedToDeck,
        beforeJson: auditDeckMoveSnapshot(source, metadata),
        afterJson: auditDeckMoveSnapshot(
          {
            ...source,
            locationId: deckLocation.id,
            quantity: quantityToMove,
          },
          metadata,
        ),
        reason: `Bulk committed ${quantityToMove} ${source.card.name} to ${deck.name}.`,
      });
      committedByRow.set(deckCard.id, committed + quantityToMove);
      source.quantity = move.sourceAfterQuantity;
      stockById.set(move.destinationInventoryItemId, {
        id: move.destinationInventoryItemId, cardId: source.cardId, card: source.card, quantity: move.destinationAfterQuantity,
      });
    }
    if (changedRows.size) {
      const stock = [...stockById.values()].sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
      await syncCommittedDeckPrintings(tx, deckId, ownerPlayerId, [...changedRows], { rows: state.rows, stock });
    }
    await recordInventoryAuditMany({ tx, entries: auditLogs });
  }, { timeout: 30_000, maxWait: 10_000 });
  revalidatePath(`/decks/${deckId}`);
  revalidatePath("/inventory");
  revalidatePath("/locations");
}

export async function movePhysicalDeckCopy(direction: "pull" | "return", fd: FormData) {
  try {
    if (direction === "pull") await commitDeckCardToDeck(fd);
    else if (direction === "return") await returnDeckCardToInventory(fd);
    else return { error: "Choose a move." };
    return { error: null };
  } catch (error) {
    return { error: error instanceof Error && !(error instanceof Prisma.PrismaClientKnownRequestError)
      ? error.message : "The move could not be saved. Refresh the deck and check the selected copies." };
  }
}

export async function returnDeckCardToInventory(fd: FormData) {
  const deckId = formString(fd, "deckId");
  const deckCardId = formString(fd, "deckCardId");
  const inventoryItemId = formString(fd, "inventoryItemId");
  const destinationLocationId = formString(fd, "destinationLocationId");
  const quantity = Number(fd.get("quantity"));
  if (!Number.isSafeInteger(quantity) || quantity < 1) throw new Error("Choose a positive whole quantity.");
  const { user, deck } = await requireManagedDeck(deckId);
  rejectLeagueInventoryCommitment(deck);
  if (!deck.ownerUser.playerId) {
    throw new Error("Deck owner is not linked to an inventory owner.");
  }

  await prisma.$transaction(async (tx) => {
    await lockWritableDeck(tx, deckId, deck.ownerUserId);
    await tx.$queryRaw`SELECT id FROM "InventoryItem" WHERE id=${inventoryItemId} FOR UPDATE`;
    const [deckCard, source, destination] = await Promise.all([
      tx.deckCard.findFirst({ where: { id: deckCardId, deckId } }),
      tx.inventoryItem.findFirst({
        where: {
          id: inventoryItemId,
          currentOwnerId: deck.ownerUser.playerId!,
          quantity: { gt: 0 },
          location: { deckId: deck.id, kind: InventoryLocationKind.DECK },
        },
        include: { card: true, location: true },
      }),
      tx.inventoryLocation.findFirst({
        where: {
          id: destinationLocationId,
          ownerPlayerId: deck.ownerUser.playerId!,
          kind: InventoryLocationKind.NORMAL,
          active: true,
        },
      }),
    ]);
    if (!deckCard) throw new Error("Deck card not found.");
    if (!source) throw new Error("Committed deck inventory not found.");
    const revision = formString(fd, "sourceRevision");
    if (revision && source.updatedAt.toISOString() !== revision) throw new Error("The selected copy changed. Refresh the deck and choose it again.");
    if (!destination)
      throw new Error("Choose an active normal inventory location.");
    if (
      !matchesDeckCardPrinting(deckCard, {
        id: source.id,
        cardId: source.cardId,
        quantity: source.quantity,
        card: source.card,
        location: source.location,
      })
    ) {
      throw new Error(
        "Selected committed inventory does not match this deck card.",
      );
    }

    const held = await bulkReservations(tx, [source.id]);
    if (quantity > source.quantity - (held.get(source.id) ?? 0)) throw new Error("Some copies are reserved in an active trade.");
    const { quantities } = await selectedDeckStock(tx, deckId, deck.ownerUser.playerId!, [deckCardId]);
    if (quantity > (quantities.get(source.id) ?? 0))
      throw new Error("This deck entry no longer has that many copies of the selected printing.");
    const beforeSource = source;
    const move = await moveInventoryQuantityWithinTransaction(tx, {
      inventoryItemId: source.id,
      toLocationId: destination.id,
      toLocationSection: formString(fd, "destinationLocationSection"),
      quantity,
    });
    const metadata = deckMoveAuditMetadata({
      deckId: deck.id,
      deckName: deck.name,
      cardName: source.card.name,
      sourceLocationId: source.locationId,
      sourceLocationName: source.location?.name ?? "Deck location",
      destinationLocationId: destination.id,
      destinationLocationName: [destination.name, formString(fd, "destinationLocationSection")].filter(Boolean).join(" / "),
      quantityMoved: quantity,
      beforeSourceQuantity: beforeSource.quantity,
      afterSourceQuantity: move.sourceAfterQuantity,
      beforeDestinationQuantity: move.destinationBeforeQuantity,
      afterDestinationQuantity: move.destinationAfterQuantity,
    });
    await recordInventoryAudit({
      tx,
      inventoryItemId: move.auditInventoryItemId,
      actingUserId: user.id,
      action: inventoryAuditAction.returnedFromDeck,
      before: auditDeckMoveSnapshot(beforeSource, metadata),
      after: auditDeckMoveSnapshot(
        { ...beforeSource, locationId: destination.id, quantity },
        metadata,
      ),
      reason: `Returned ${quantity} ${source.card.name} from ${deck.name} to ${destination.name}.`,
    });
  });
  revalidatePath(`/decks/${deckId}`);
  revalidatePath("/inventory");
  revalidatePath("/locations");
}

export async function commitDeckImport(fd: FormData): Promise<{ error: string } | void> {
  const deckId = formString(fd, "deckId");
  const { user, deck } = await requireManagedDeck(deckId);
  const mode = formString(fd, "mode") === "replace" ? "replace" : "merge";
  if (mode === "replace") {
    const ownerPlayerId = deck.ownerUser.playerId;
    if (ownerPlayerId) {
      const committed = await getDeckCommittedSummary(prisma, {
        deckId,
        ownerPlayerId,
      });
      if (committed.committedQuantity > 0) {
        throw new Error(
          "Return committed physical cards to inventory before replacing this deck list.",
        );
      }
    }
  }
  const unresolvedIncludedCount = Number(
    fd.get("unresolvedIncludedCount") || 0,
  );
  if (unresolvedIncludedCount > 0) {
    throw new Error(
      `Resolve or exclude ${unresolvedIncludedCount} unresolved lines before committing.`,
    );
  }
  const raw = formString(fd, "linesJson");
  const parsed = JSON.parse(raw || "[]") as Array<{
    cardId?: string | null;
    quantity?: number | null;
    section?: DeckSection | null;
    included?: boolean;
    notes?: string;
    physicalQuantity?: number;
    physicalFoilStatus?: FoilStatus | string;
    physicalCondition?: string;
    physicalLanguage?: string;
  }>;
  const lines = parsed
    .filter(
      (line) =>
        line.included !== false &&
        Boolean(line.cardId) &&
        Number.isInteger(line.quantity) &&
        Number(line.quantity) > 0 &&
        Boolean(line.section),
    )
    .map((line) => {
      const quantity = Number(line.quantity);
      const physicalQuantity = Number(line.physicalQuantity ?? 0);
      if (
        !Number.isInteger(physicalQuantity) ||
        physicalQuantity < 0 ||
        physicalQuantity > quantity
      ) {
        throw new Error(
          "Physical copy quantities must be whole numbers no greater than their deck-list quantities.",
        );
      }
      const physicalFoilStatus = Object.values(FoilStatus).includes(
        line.physicalFoilStatus as FoilStatus,
      )
        ? (line.physicalFoilStatus as FoilStatus)
        : FoilStatus.NONFOIL;
      const physicalCondition = ["NM", "LP", "MP", "HP", "DMG"].includes(
        line.physicalCondition || "",
      )
        ? line.physicalCondition!
        : "NM";
      return {
        cardId: line.cardId!,
        quantity,
        section: line.section!,
        notes: line.notes,
        physicalQuantity,
        physicalFoilStatus,
        physicalCondition,
        physicalLanguage:
          line.physicalLanguage?.trim().toUpperCase().slice(0, 8) || "EN",
      };
    });
  if (lines.length === 0)
    throw new Error("No resolved decklist lines to commit.");
  // A League decklist can include cards outside its current pool. Availability
  // is displayed from live stock; it must not prevent saving the list.
  const physicalCopyCount = lines.reduce(
    (total, line) => total + line.physicalQuantity,
    0,
  );
  if (deck.commanderLeagueDeck && physicalCopyCount > 0) {
    rejectLeagueInventoryCommitment(deck);
  }
  if (physicalCopyCount > 0 && !deck.ownerUser.playerId) {
    throw new Error("Deck owner is not linked to an inventory owner.");
  }
  // A full deck creates receipts, movements and audits in one atomic batch.
  // Allow bounded database contention beyond the default five-second budget.
  await prisma.$transaction(async (tx) => {
    await lockWritableDeck(tx, deckId, deck.ownerUserId);
    if (mode === "replace") {
      await tx.deckCard.deleteMany({ where: { deckId } });
    }
    const inventoryLocations =
      physicalCopyCount > 0
        ? await Promise.all([
            ensureDefaultLocation(tx, deck.ownerUser.playerId!),
            ensureDeckLocation(tx, deck),
          ])
        : null;
    for (const line of lines) {
      const card = await tx.card.findUnique({
        where: { id: line.cardId },
        select: { id: true, name: true, scryfallId: true, oracleId: true },
      });
      if (!card) continue;
      const existing = await tx.deckCard.findFirst({
        where: { deckId, cardId: card.id, section: line.section },
      });
      if (existing) {
        await tx.deckCard.update({
          where: { id: existing.id },
          data: {
            quantity: { increment: line.quantity },
            notes: line.notes || existing.notes,
          },
        });
      } else {
        await tx.deckCard.create({
          data: {
            deckId,
            cardId: card.id,
            scryfallId: card.scryfallId,
            oracleId: card.oracleId,
            cardName: card.name,
            section: line.section,
            quantity: line.quantity,
            isCommander: line.section === DeckSection.COMMANDER,
            notes: line.notes || null,
          },
        });
      }
      if (line.physicalQuantity > 0 && inventoryLocations) {
        const [defaultLocation, deckLocation] = inventoryLocations;
        const added = await addInventoryCardToLocation(tx, {
          ownerPlayerId: deck.ownerUser.playerId!,
          cardId: card.id,
          locationId: defaultLocation.id,
          quantity: line.physicalQuantity,
          foilStatus: line.physicalFoilStatus,
          condition: line.physicalCondition,
          language: line.physicalLanguage,
          notes: line.notes || null,
          actingUserId: user.id,
          reason: `Added during deck import for ${deck.name}.`,
        });
        const move = await moveInventoryQuantityWithinTransaction(tx, {
          inventoryItemId: added.inventory.id,
          toLocationId: deckLocation.id,
          quantity: line.physicalQuantity,
        });
        const metadata = deckMoveAuditMetadata({
          deckId: deck.id,
          deckName: deck.name,
          cardName: card.name,
          sourceLocationId: added.location.id,
          sourceLocationName: added.location.name,
          destinationLocationId: deckLocation.id,
          destinationLocationName: deckLocation.name,
          quantityMoved: line.physicalQuantity,
          beforeSourceQuantity: move.source.quantity,
          afterSourceQuantity: move.sourceAfterQuantity,
          beforeDestinationQuantity: move.destinationBeforeQuantity,
          afterDestinationQuantity: move.destinationAfterQuantity,
        });
        await recordInventoryAudit({
          tx,
          inventoryItemId: move.auditInventoryItemId,
          actingUserId: user.id,
          action: inventoryAuditAction.committedToDeck,
          before: auditDeckMoveSnapshot(move.source, metadata),
          after: auditDeckMoveSnapshot(
            {
              ...move.source,
              locationId: deckLocation.id,
              quantity: line.physicalQuantity,
            },
            metadata,
          ),
          reason: `Imported and committed ${line.physicalQuantity} ${card.name} to ${deck.name}.`,
        });
      }
    }
  }, { timeout: 30_000 });
  revalidatePath(`/decks/${deckId}`);
  if (physicalCopyCount > 0) {
    revalidatePath("/inventory");
    revalidatePath("/locations");
  }
  redirect(`/decks/${deckId}`);
}
