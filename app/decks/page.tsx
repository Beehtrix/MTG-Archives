export const dynamic = "force-dynamic";

import { DeckFormat, DeckSection, Visibility } from "@prisma/client";
import { DeckFolderUndoButton } from "@/components/DeckFolderUndoButton";
import { lastDeckFolderChange } from "@/lib/deck-folder-undo";
import { DeckDeletionNotice } from "@/components/DeckDeletionNotice";
import { Nav } from "@/components/Nav";
import {
  DeckWorkspace,
  type DeckWorkspaceDeck,
  type DeckWorkspaceTag,
} from "@/components/DeckWorkspace";
import { getAccessScope, requireLogin } from "@/lib/auth";
import { isBasicLandCard } from "@/lib/card-types";
import {
  deckLibraryCardSelect,
  deckLibraryCardDetails,
} from "@/lib/deck-library-cards";
import { prisma } from "@/lib/prisma";
import { deckFormatLabel, summarizeEffectiveDeckCoverage } from "@/lib/decks";
import { bracketSelectOptions } from "@/lib/deck-brackets";
import { buildDeckFolderOptions } from "@/lib/deck-folders";
import { visibilityLabel } from "@/lib/visibility";

export default async function DecksPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const params = await searchParams;
  const { folderUndo } = params;
  const user = await requireLogin();
  const scope = await getAccessScope(user);
  const adminModeActive = scope?.mode === "admin";

  const [undo, receipt, folders, tags, decks] = await Promise.all([
    params.deletedDeck ? prisma.deckListUndo.findFirst({
      where: { actorId: user.id, token: params.deletedDeck, expiresAt: { gt: new Date() },
        ...(adminModeActive ? {} : { ownerId: user.id }) },
      select: { token: true, name: true, expiresAt: true },
    }) : null,
    lastDeckFolderChange(prisma, user.id, adminModeActive),
    prisma.deckFolder.findMany({
      where: adminModeActive ? {} : { ownerUserId: user.id },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    }),
    prisma.deckTag.findMany({
      where: adminModeActive ? {} : { ownerUserId: user.id },
      include: {
        ownerUser: { select: { displayName: true } },
        _count: { select: { decks: true } },
      },
      orderBy: [{ name: "asc" }, { ownerUserId: "asc" }],
    }),
    prisma.deck.findMany({
      where: {
        commanderLeagueDeck: { is: null },
        ...(adminModeActive ? {} : { ownerUserId: user.id }),
      },
      include: {
        cards: { select: deckLibraryCardSelect },
        deckLocation: {
          select: {
            inventoryItems: {
              where: { quantity: { gt: 0 } },
              select: { cardId: true, quantity: true },
            },
          },
        },
        ownerUser: { select: { displayName: true } },
        tags: {
          include: { tag: { select: { id: true, name: true } } },
          orderBy: { tag: { name: "asc" } },
        },
      },
      orderBy: { updatedAt: "desc" },
    }),
  ]);

  const folderOptions = buildDeckFolderOptions(folders);
  const folderById = new Map(
    folderOptions.map((folder) => [folder.id, folder]),
  );
  const workspaceTags: DeckWorkspaceTag[] = tags.map((tag) => ({
    id: tag.id,
    name: tag.name,
    count: tag._count.decks,
    ownerLabel: adminModeActive ? tag.ownerUser.displayName : undefined,
  }));
  const workspaceDecks: DeckWorkspaceDeck[] = decks.map((deck) => {
    const primaryCards = deck.cards.filter(
      (deckCard) =>
        deckCard.section === DeckSection.MAINBOARD ||
        deckCard.section === DeckSection.COMMANDER,
    );
    const requiredByCardId = new Map<
      string,
      { quantity: number; isBasicLand: boolean }
    >();
    for (const deckCard of primaryCards) {
      if (!deckCard.cardId) continue;
      const current = requiredByCardId.get(deckCard.cardId);
      requiredByCardId.set(deckCard.cardId, {
        quantity: (current?.quantity ?? 0) + deckCard.quantity,
        isBasicLand:
          Boolean(current?.isBasicLand) || isBasicLandCard(deckCard.card),
      });
    }
    const committedByCardId = new Map<string, number>();
    for (const item of deck.deckLocation?.inventoryItems ?? []) {
      committedByCardId.set(
        item.cardId,
        (committedByCardId.get(item.cardId) ?? 0) + item.quantity,
      );
    }
    const committedCardCount = summarizeEffectiveDeckCoverage(
      [...requiredByCardId].map(([cardId, { quantity, isBasicLand }]) => ({
        quantity,
        exactOwned: 0,
        otherOwned: 0,
        committedToThisDeck: committedByCardId.get(cardId) ?? 0,
        isBasicLand,
      })),
    ).effectiveCommitted;

    return {
      id: deck.id,
      name: deck.name,
      description: deck.description,
      format: deck.format,
      formatLabel: deckFormatLabel(deck.format),
      visibility: deck.visibility,
      visibilityLabel: visibilityLabel(deck.visibility),
      bracket: deck.bracket,
      folderId: deck.folderId,
      folderPath: deck.folderId
        ? (folderById.get(deck.folderId)?.path ?? "Unknown folder")
        : "Uncategorized",
      tags: deck.tags.map(({ tag }) => tag),
      ...deckLibraryCardDetails(deck.cards, deck.format),
      committedCardCount,
      updatedAt: deck.updatedAt.toISOString(),
      ownerLabel: adminModeActive ? deck.ownerUser.displayName : undefined,
    };
  });

  return (
    <main className="task-workspace space-y-6 p-4 sm:p-6 lg:p-8">
      <Nav />
      {undo || params.deckUndo === "unavailable" || params.deletedDeck ? (
        <DeckDeletionNotice receipt={undo ? { ...undo, expiresAt: undo.expiresAt.getTime() } : null} />
      ) : null}
      <section className="flex flex-col gap-2 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="text-3xl font-bold">Decks</h1>
          <p className="mt-1 text-zinc-400">
            Browse, organize, and update your decks from one workspace.
          </p>
        </div>
        <div className="flex gap-4 text-sm text-zinc-500">
          <span>
            <strong className="text-zinc-200">{workspaceDecks.length}</strong>{" "}
            decks
          </span>
          <span>
            <strong className="text-zinc-200">{folderOptions.length}</strong>{" "}
            folders
          </span>
          <span>
            <strong className="text-zinc-200">{workspaceTags.length}</strong>{" "}
            tags
          </span>
        </div>
      </section>
      {adminModeActive ? (
        <p className="rounded border border-amber-800 bg-amber-950/30 p-3 text-sm text-amber-100">
          Admin mode is active. This workspace includes decks across users.
        </p>
      ) : null}
      {folderUndo === "moved" && <p role="status">Folder move saved.</p>}
      {folderUndo === "deleted" && <p role="status">Folder deleted.</p>}
      {folderUndo === "restored" && <p role="status">Folder change undone.</p>}
      {folderUndo === "changed" && <p role="alert">This folder change could not be undone. Check the current folder, deck memberships and reservations.</p>}
      {folderUndo === "unavailable" && <p role="alert">This folder undo is no longer available.</p>}
      {receipt && <DeckFolderUndoButton key={receipt.token} receipt={receipt} />}
      <DeckWorkspace
        decks={workspaceDecks}
        folders={folderOptions}
        tags={workspaceTags}
        formatOptions={Object.values(DeckFormat).map((format) => ({
          value: format,
          label: deckFormatLabel(format),
        }))}
        visibilityOptions={Object.values(Visibility).map((visibility) => ({
          value: visibility,
          label: visibilityLabel(visibility),
        }))}
        bracketOptions={bracketSelectOptions()}
        adminModeActive={adminModeActive}
      />
    </main>
  );
}
