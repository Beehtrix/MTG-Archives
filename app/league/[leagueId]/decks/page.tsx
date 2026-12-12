export const dynamic = "force-dynamic";

import {
  DeckWorkspace,
  type DeckWorkspaceDeck,
} from "@/components/DeckWorkspace";
import {
  deckLibraryCardSelect,
  deckLibraryCardDetails,
} from "@/lib/deck-library-cards";
import { sharedDeckLibraryTags } from "@/lib/deck-tags";
import { bracketSelectOptions } from "@/lib/deck-brackets";
import { deckFormatLabel } from "@/lib/decks";
import { canonicalBrowseQuery } from "@/lib/list-browse";
import { notFound, redirect } from "next/navigation";
import { LeagueNav } from "@/components/league/LeagueNav";
import { getAccessScope, requireLogin } from "@/lib/auth";
import { DeckDeletionNotice } from "@/components/DeckDeletionNotice";
import { prisma } from "@/lib/prisma";
import { createLeagueDeck } from "../../actions";
export default async function LeagueDecksPage({
  params,
  searchParams,
}: {
  params: Promise<{ leagueId: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const user = await requireLogin();
  const { leagueId } = await params;
  const query = await searchParams;
  const canonical = canonicalBrowseQuery(query, [
    "tag",
    "excludeTag",
    "bracket",
    "excludeBracket",
  ]);
  if (canonical !== null)
    redirect(
      `/league/${encodeURIComponent(leagueId)}/decks${canonical ? `?${canonical}` : ""}`,
    );
  const league = await prisma.commanderLeague.findFirst({
    where: {
      id: leagueId,
      members: { some: { userId: user.id, active: true } },
    },
    include: {
      rounds: { orderBy: { monthNumber: "asc" } },
      members: {
        where: { active: true },
        include: {
          user: { select: { displayName: true } },
          decks: {
            include: {
              archiveDeck: {
                include: {
                  cards: { select: deckLibraryCardSelect },
                  tags: {
                    select: { tag: { select: { name: true } } },
                    orderBy: { tag: { name: "asc" } },
                  },
                },
              },
              round: true,
              _count: { select: { submissions: true } },
            },
            orderBy: [{ round: { monthNumber: "asc" } }, { id: "asc" }],
          },
        },
        orderBy: [{ user: { displayName: "asc" } }, { id: "asc" }],
      },
    },
  });
  if (!league) notFound();
  const myMembership = league.members.find(
    (member) => member.userId === user.id,
  )!;
  const canAssignPlayers = myMembership.role === "ADMIN";
  const undo = query.deletedDeck ? await prisma.deckListUndo.findFirst({
    where: {
      actorId: user.id, token: query.deletedDeck, expiresAt: { gt: new Date() },
      deck: { path: ["leagueDeck", "leagueId"], equals: leagueId },
      ...(canAssignPlayers || (await getAccessScope(user))?.mode === "admin" ? {} : { ownerId: user.id }),
    },
    select: { name: true, token: true, expiresAt: true },
  }) : null;
  const { workspaceTags, deckTags } = sharedDeckLibraryTags(
    league.members.flatMap((member) =>
      member.decks.map((deck) => deck.archiveDeck),
    ),
  );
  const decks: DeckWorkspaceDeck[] = league.members.flatMap((member) =>
    member.decks.map((deck) => {
      const archive = deck.archiveDeck;
      return {
        id: archive.id,
        name: archive.name,
        description: archive.description,
        format: archive.format,
        formatLabel: deckFormatLabel(archive.format),
        visibility: archive.visibility,
        visibilityLabel: "",
        folderId: null,
        folderPath: "",
        tags: deckTags.get(archive.id) ?? [],
        bracket: archive.bracket,
        ...deckLibraryCardDetails(archive.cards, archive.format),
        committedCardCount: 0,
        updatedAt: archive.updatedAt.toISOString(),
        ownerLabel: member.user.displayName,
        leagueEntry: {
          roundId: deck.roundId,
          month: deck.round.name,
          memberId: member.id,
          frozen: deck._count.submissions > 0,
        },
      };
    }),
  );

  return (
    <main className="task-workspace min-w-0 space-y-6 p-4 sm:p-6 lg:p-8">
      <LeagueNav
        leagueId={league.id}
        name={league.name}
        active="decks"
        seasonInventory={!!league.seasonLocationTypeId}
      />
      {query.deletedDeck && (
        <DeckDeletionNotice receipt={undo ? { ...undo, expiresAt: undo.expiresAt.getTime() } : null} />
      )}
      <header>
        <p className="break-words text-sm font-semibold uppercase tracking-[0.2em] text-cyan-300">
          {league.name}
        </p>
        <h1 className="break-words text-3xl font-bold">League Decks</h1>
        <p className="app-muted mt-2 max-w-3xl">
          {league.seasonLocationTypeId
            ? "Build with your personal League cards and basic lands. Submitting a match decklist freezes it."
            : "Build with printings from linked public locations. Recording a game freezes its decklists."}
        </p>
      </header>
      {query.error ? (
        <p className="rounded border border-red-800 bg-red-950/40 p-3 text-red-100">
          {query.error}
        </p>
      ) : null}

      <DeckWorkspace
        decks={decks}
        folders={[]}
        tags={workspaceTags}
        formatOptions={[]}
        visibilityOptions={[]}
        bracketOptions={bracketSelectOptions().filter((option) =>
          decks.some((deck) => String(deck.bracket) === option.value),
        )}
        readOnly
        showOwner
        league={{
          rounds: league.rounds.map((r) => ({ value: r.id, label: r.name })),
          players: league.members.map((m) => ({
            value: m.id,
            label: m.user.displayName,
          })),
        }}
      >
        <details
          className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-4"
          open={Boolean(query.error) || !decks.length}
        >
          <summary className="cursor-pointer font-semibold text-sky-100">
            New deck
          </summary>
          <form
            action={createLeagueDeck}
            className="mt-4 grid gap-3 md:grid-cols-2"
          >
            <input type="hidden" name="leagueId" value={league.id} />
            <label className="block text-sm">
              <span className="app-muted mb-1 block">Player</span>
              <select
                name="memberId"
                defaultValue={
                  canAssignPlayers &&
                  league.members.some((m) => m.id === query.player)
                    ? query.player
                    : myMembership.id
                }
                className="w-full rounded border border-zinc-700 bg-zinc-950 px-3 py-2"
              >
                {(canAssignPlayers ? league.members : [myMembership]).map(
                  (member) => (
                    <option key={member.id} value={member.id}>
                      {member.user.displayName}
                    </option>
                  ),
                )}
              </select>
            </label>
            <label className="block text-sm">
              <span className="app-muted mb-1 block">Submission month</span>
              <select
                name="roundId"
                defaultValue={query.round}
                required
                className="w-full rounded border border-zinc-700 bg-zinc-950 px-3 py-2"
              >
                {league.rounds.map((round) => (
                  <option key={round.id} value={round.id}>
                    {round.name} {league.year}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm">
              <span className="app-muted mb-1 block">Deck name</span>
              <input
                name="name"
                required
                maxLength={120}
                className="w-full rounded border border-zinc-700 bg-zinc-950 px-3 py-2"
              />
            </label>
            <label className="block text-sm">
              <span className="app-muted mb-1 block">Description</span>
              <textarea
                name="description"
                maxLength={500}
                rows={3}
                className="w-full rounded border border-zinc-700 bg-zinc-950 px-3 py-2"
              />
            </label>
            <button className="rounded bg-cyan-700 px-4 py-2 font-semibold text-white hover:bg-cyan-600">
              Create league deck
            </button>
          </form>
        </details>
      </DeckWorkspace>
    </main>
  );
}
