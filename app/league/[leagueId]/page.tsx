import { ViewerTime } from "@/components/ViewerTime";
import { LeaguePicker } from "@/components/league/LeaguePicker";
export const dynamic = "force-dynamic";

import Link from "next/link";
import { notFound } from "next/navigation";
import { DefaultCollectionVisibility, Visibility } from "@prisma/client";
import { GameEntryForm } from "@/components/league/GameEntryForm";
import { LeagueNav } from "@/components/league/LeagueNav";
import { requireLogin } from "@/lib/auth";
import { seasonRanks } from "@/lib/league-season";
import { compareSeasonRank, podStatusLabel } from "@/lib/league-season-rules";
import { buildLeagueStandings } from "@/lib/commander-league";
import { prisma } from "@/lib/prisma";
import {
  addLeagueLocation,
  addLeagueMember,
  createLeagueGame,
  removeLeagueLocation,
} from "../actions";

function dateLabel(value: Date, seasonPod: boolean) {
  if (!seasonPod) return <ViewerTime value={value} format="date" />;
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(value);
}

export default async function CommanderLeagueDashboard({
  params,
  searchParams,
}: {
  params: Promise<{ leagueId: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const user = await requireLogin();
  const { leagueId } = await params;
  const query = await searchParams;
  const league = await prisma.commanderLeague.findFirst({
    where: {
      id: leagueId,
      members: { some: { userId: user.id, active: true } },
    },
    include: {
      members: {
        where: { active: true },
        include: {
          user: {
            include: { player: true },
          },
          decks: {
            include: { archiveDeck: { select: { name: true } } },
            orderBy: { name: "asc" },
          },
        },
        orderBy: { user: { displayName: "asc" } },
      },
      rounds: { orderBy: { monthNumber: "asc" } },
      locations: {
        include: {
          location: {
            include: {
              inventoryItems: {
                where: { quantity: { gt: 0 } },
                select: { quantity: true },
              },
              ownerPlayer: {
                include: { users: { where: { isActive: true } } },
              },
            },
          },
        },
        orderBy: { addedAt: "asc" },
      },
      games: {
        where: { status: "COMPLETED" },
        orderBy: { playedAt: "desc" },
        include: {
          round: true,
          participants: {
            include: {
              member: { include: { user: true } },
              deckSubmission: {
                select: {
                  deckName: true,
                  cards: query.view === "history" && { select: { quantity: true } },
                },
              },
            },
          },
        },
      },
    },
  });
  if (!league) notFound();

  const isAdmin = league.members.some(
    (member) => member.userId === user.id && member.role === "ADMIN",
  );
  const view =
    query.view === "history" ||
    query.view === "manage" ||
    (query.view === "record" && isAdmin && !league.seasonLocationTypeId)
      ? query.view
      : "standings";
  const today = new Date();
  const currentRound = league.rounds.find(round => round.startDate <= today && today <= round.endDate);
  const seasonRound = league.seasonLocationTypeId && view === "standings"
    ? league.rounds.find(round => round.endDate >= today) ?? league.rounds.at(-1)
    : undefined;
  const pods = seasonRound
    ? await prisma.commanderLeagueGame.findMany({
        where: { roundId: seasonRound.id, podNumber: { not: null } },
        orderBy: { podNumber: "asc" },
        select: { podNumber: true, status: true, outcomeRecorded: true },
      })
    : [];
  const myDeck = currentRound && league.members.find(member => member.userId === user.id)
    ?.decks.find(deck => deck.roundId === currentRound.id);
  const selectedRound = league.rounds.find((round) => round.id === query.round);
  const historyGames = selectedRound
    ? league.games.filter((game) => game.roundId === selectedRound.id)
    : league.games;
  const existingUserIds = league.members.map((member) => member.userId);
  const availableUsers = isAdmin
    ? await prisma.user.findMany({
        where: {
          isActive: true,
          playerId: { not: null },
          id: { notIn: existingUserIds },
        },
        orderBy: { displayName: "asc" },
      })
    : [];
  const linkedLocationIds = new Set(
    league.locations.map((entry) => entry.locationId),
  );
  const availableLocations = league.members.flatMap((member) => {
    const playerId = member.user.playerId;
    if (!playerId) return [];
    return [] as { id: string; name: string; ownerName: string }[];
  });
  if (isAdmin) {
    const memberLocations = await prisma.user.findMany({
      where: { id: { in: existingUserIds }, playerId: { not: null } },
      include: {
        player: {
          include: {
            inventoryLocations: {
              where: { active: true, kind: "NORMAL" },
              orderBy: { name: "asc" },
            },
          },
        },
      },
    });
    for (const member of memberLocations) {
      for (const location of member.player?.inventoryLocations || []) {
        const isPublic =
          location.visibility === Visibility.PUBLIC ||
          (location.visibility === Visibility.INHERIT &&
            member.inventoryDefaultVisibility ===
              DefaultCollectionVisibility.PUBLIC);
        if (isPublic && !linkedLocationIds.has(location.id)) {
          availableLocations.push({
            id: location.id,
            name: location.name,
            ownerName: member.displayName,
          });
        }
      }
    }
  }

  const standings = league.seasonLocationTypeId ? await seasonRanks(prisma, leagueId, 12) : buildLeagueStandings(
    league.games.flatMap((game) =>
      game.participants.map((participant) => ({
        memberId: participant.memberId,
        displayName: participant.member.user.displayName,
        result: participant.result,
        pointsAwarded: participant.pointsAwarded,
        finishPosition: participant.finishPosition,
        finishGroupSize: participant.finishGroupSize,
        participantCount: game.participants.length,
      })),
    ),
  );
  const locationCardCount = league.locations.reduce(
    (total, entry) =>
      total +
      entry.location.inventoryItems.reduce(
        (sum, item) => sum + item.quantity,
        0,
      ),
    0,
  );
  const gameMembers = league.members.map((member) => ({
    id: member.id,
    name: member.user.displayName,
    decks: member.decks.map((deck) => ({
      id: deck.id,
      name: deck.archiveDeck.name,
      roundId: deck.roundId,
    })),
  }));

  return (
    <main className="task-workspace mx-auto max-w-7xl min-w-0 space-y-4 p-4 sm:p-8">
      <LeagueNav leagueId={league.id} name={league.name} active="dashboard" seasonInventory={!!league.seasonLocationTypeId} />
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-semibold uppercase tracking-[0.2em] text-cyan-300">
            {league.year} Commander League
          </p>
          <h1 className="break-words text-3xl font-bold">{league.name}</h1>
          {league.description ? (
            <p className="app-muted mt-2 max-w-3xl">{league.description}</p>
          ) : null}
        </div>
        <div className="rounded border border-zinc-800 px-4 py-3 text-sm">
          <p>
            <strong>{league.winPoints}</strong> win ·{" "}
            <strong>{league.drawPoints}</strong> draw ·{" "}
            <strong>{league.lossPoints}</strong> loss
          </p>
          <p className="app-muted">Tiebreak: cumulative elimination finish</p>
        </div>
      </header>
      {!league.seasonLocationTypeId && currentRound && <section className="app-panel flex flex-wrap items-center justify-between gap-3 p-4" aria-label="Current round">
        <h2 className="font-semibold">Current round &middot; {currentRound.name}</h2>
        <Link className="underline" href={myDeck ? `/decks/${myDeck.archiveDeckId}` : `/league/${league.id}/decks?round=${currentRound.id}`}>
          {myDeck ? `My deck: ${myDeck.archiveDeck.name}` : "Choose a round deck"}
        </Link>
      </section>}
      {query.error ? (
        <p className="rounded border border-red-800 bg-red-950/40 p-3 text-red-100">
          {query.error}
        </p>
      ) : null}

      <nav
        aria-label="Season tasks"
        className="flex flex-wrap gap-2 border-b border-[var(--app-border)] pb-3"
      >
        <a
          className="app-nav-link"
          aria-current={view === "standings" ? "page" : undefined}
          href={`/league/${league.id}`}
        >
          Season standings
        </a>
        {league.seasonLocationTypeId ? (
          <a className="app-nav-link" href={`/league/${league.id}/season`}>Season play</a>
        ) : isAdmin ? (
          <a
            className="app-nav-link"
            aria-current={view === "record" ? "page" : undefined}
            href={`/league/${league.id}?view=record`}
          >
            Record game
          </a>
        ) : null}
        <a
          className="app-nav-link"
          aria-current={view === "history" ? "page" : undefined}
          href={`/league/${league.id}?view=history`}
        >
          Game history
        </a>
        <a
          className="app-nav-link"
          aria-current={view === "manage" ? "page" : undefined}
          href={`/league/${league.id}?view=manage`}
        >
          {isAdmin ? "Manage season" : "Players & locations"}
        </a>
      </nav>
      <p className="app-muted text-sm">
        {isAdmin ? "League organizer" : "League member"} · {league.year} season.
        League decks do not reserve physical inventory.
      </p>
      {view === "standings" ? (
        <>
          {!league.seasonLocationTypeId && <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {[
              ["Players", league.members.length],
              ["Games", league.games.length],
              [
                "Frozen decks",
                league.games.reduce(
                  (sum, game) =>
                    sum +
                    game.participants.filter((item) => item.deckSubmission)
                      .length,
                  0,
                ),
              ],
              ["League inventory", locationCardCount],
            ].map(([label, value]) => (
              <div key={String(label)} className="app-card p-4">
                <p className="app-muted text-sm">{label}</p>
                <p className="text-2xl font-bold">{value}</p>
              </div>
            ))}
          </section>}
          {seasonRound && (
            <section aria-label="Monthly pods" className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm">
              <h2 className="font-semibold">{seasonRound.name} pods</h2>
              {pods.length ? pods.map(pod => (
                <span key={pod.podNumber}>
                  Pod {pod.podNumber} · {podStatusLabel(pod)}
                </span>
              )) : <span className="app-muted">Seats pending</span>}
              <a className="underline" href={`/league/${league.id}/season?tab=pods&month=${seasonRound.monthNumber}`}>
                Pods &amp; decklists
              </a>
            </section>
          )}
          <section className={league.seasonLocationTypeId ? undefined : "grid gap-6 xl:grid-cols-[1.15fr_0.85fr]"}>
            <div className="app-panel min-w-0 overflow-hidden">
              <div className="border-b border-zinc-800 p-4">
                <h2 className="text-2xl font-semibold">Standings</h2>
                <p className="app-muted text-sm">
                  Points first; elimination finish score breaks ties.
                </p>
              </div>
              <div
                className="max-h-[32rem] overflow-auto"
                role="region"
                aria-label="Season standings table"
                tabIndex={0}
              >
                <table className="w-full">
                  <thead>
                    <tr>
                      <th className="p-3 text-left">Rank</th>
                      <th className="p-3 text-left">Player</th>
                      <th className="p-3 text-right">GP</th>
                      <th className="p-3 text-right">W</th>
                      <th className="p-3 text-right">L</th>
                      <th className="p-3 text-right">D</th>
                      <th className="p-3 text-right">Finish</th>
                      <th className="p-3 text-right">Pts</th>
                    </tr>
                  </thead>
                  <tbody>
                    {standings.map((row, index) => (
                      <tr key={row.memberId}>
                        <td className="p-3">{league.seasonLocationTypeId ? standings.findIndex(other => compareSeasonRank(row, other) === 0) + 1 : index + 1}</td>
                        <td className="p-3 font-medium">{row.displayName}</td>
                        <td className="p-3 text-right">{row.games}</td>
                        <td className="p-3 text-right">{row.wins}</td>
                        <td className="p-3 text-right">{row.losses}</td>
                        <td className="p-3 text-right">{row.draws}</td>
                        <td className="p-3 text-right">{row.finishScore}</td>
                        <td className="p-3 text-right font-bold">
                          {row.points}
                        </td>
                      </tr>
                    ))}
                    {!standings.length ? (
                      <tr>
                        <td colSpan={8} className="p-5 text-center app-muted">
                          Record the first game to create standings.
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
            </div>
            {!league.seasonLocationTypeId && <div className="app-panel min-w-0 p-4">
              <h2 className="text-2xl font-semibold">Monthly rounds</h2>
              <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-4">
                {league.rounds.map((round) => {
                  const count = league.games.filter(
                    (game) => game.roundId === round.id,
                  ).length;
                  return (
                    <a
                      href={`/league/${league.id}?view=history&round=${round.id}`}
                      key={round.id}
                      className="rounded border border-zinc-800 p-3"
                    >
                      <p className="font-medium">{round.name.slice(0, 3)}</p>
                      <p className="app-muted text-xs">
                        {count} {count === 1 ? "game" : "games"}
                      </p>
                    </a>
                  );
                })}
              </div>
            </div>}
          </section>
        </>
      ) : null}
      {view === "record" && isAdmin ? (
        <section className="app-panel min-w-0 p-4">
          <h2 className="text-2xl font-semibold">Record a completed game</h2>
          <p className="app-muted mb-4 text-sm">
            Recording permanently locks each submitted deck and saves an
            immutable game snapshot. This cannot be undone here. No physical
            inventory is committed or moved.
          </p>
          <GameEntryForm
            leagueId={league.id}
            members={gameMembers}
            rounds={league.rounds.map((round) => ({
              id: round.id,
              name: round.name,
              monthNumber: round.monthNumber,
            }))}
            action={createLeagueGame}
          />
        </section>
      ) : null}

      {view === "history" ? (
        <section className="app-panel min-w-0 p-4">
          <h2 className="text-2xl font-semibold">Game history</h2>
          <form className="mt-3 flex flex-wrap items-end gap-2">
            <input type="hidden" name="view" value="history" />
            <label className="min-w-0 text-sm">
              Round
              <select
                name="round"
                aria-label="Round"
                defaultValue={selectedRound?.id || ""}
                className="ml-2 rounded border border-zinc-700 bg-zinc-950 px-3 py-2"
              >
                <option value="">All rounds</option>
                {league.rounds.map((round) => (
                  <option key={round.id} value={round.id}>
                    {round.name}
                  </option>
                ))}
              </select>
            </label>
            <button className="rounded border border-cyan-700 px-3 py-2">
              View history
            </button>
          </form>
          <p className="app-muted mt-2 text-sm">
            {historyGames.length} recorded games ·{" "}
            {selectedRound?.name || "all rounds"}. Completed games are
            read-only.
          </p>
          <div
            className="mt-4 max-h-[36rem] space-y-4 overflow-auto"
            role="region"
            aria-label="Recorded games"
            tabIndex={0}
          >
            {historyGames.map((game) => (
              <article
                key={game.id}
                className="rounded border border-zinc-800 p-4"
              >
                <div className="flex flex-wrap justify-between gap-2">
                  <h3 className="font-semibold">
                    {game.round.name} {game.podNumber ? `pod ${game.podNumber}` : "game"} · {dateLabel(game.playedAt, !!game.podNumber)}
                  </h3>
                  {game.notes ? (
                    <p className="app-muted text-sm">{game.notes}</p>
                  ) : null}
                </div>
                <ol className="mt-3 grid gap-2 md:grid-cols-2">
                  {[...game.participants]
                    .sort(
                      (a, b) =>
                        (a.finishPosition || 99) - (b.finishPosition || 99),
                    )
                    .map((participant) => (
                      <li
                        key={participant.id}
                        className="rounded bg-zinc-950/50 p-3"
                      >
                        <div className="flex justify-between gap-2">
                          <span>
                            <strong>
                              {participant.finishPosition
                                ? `#${participant.finishPosition} `
                                : ""}
                              {participant.member.user.displayName}
                            </strong>
                            <span className="app-muted">
                              {" "}
                              · {participant.absent ? "absence concession" : participant.result.toLowerCase()}
                            </span>
                          </span>
                          <span className="font-semibold">
                            {participant.pointsAwarded} pts
                          </span>
                        </div>
                        <p className="app-muted mt-1 text-sm">
                          {participant.absent ? "Absent · Pre-filed deck" : "Frozen deck"}:{" "}
                          {participant.deckSubmission?.deckName || "None"} ·{" "}
                          {participant.deckSubmission?.cards.reduce(
                            (sum, card) => sum + card.quantity,
                            0,
                          ) || 0}{" "}
                          cards
                        </p>
                      </li>
                    ))}
                </ol>
              </article>
            ))}
            {!historyGames.length ? (
              <p className="app-muted text-sm">No games have been recorded.</p>
            ) : null}
          </div>
        </section>
      ) : null}

      {view === "manage" ? (
        <section className="grid min-w-0 gap-4 lg:grid-cols-2">
          <div className="app-panel min-w-0 p-4">
            <h2 className="text-2xl font-semibold">League players</h2>
            <ul className="mt-3 max-h-72 space-y-2 overflow-auto">
              {league.members.map((member) => (
                <li
                  key={member.id}
                  className="flex flex-wrap justify-between gap-2 border-b border-zinc-800 pb-2"
                >
                  <span>{member.user.displayName}</span>
                  <span className="app-muted text-sm">
                    {member.role.toLowerCase()} · {member.decks.length} league
                    decks
                  </span>
                </li>
              ))}
            </ul>
            {isAdmin && availableUsers.length ? (
              <form
                action={addLeagueMember}
                className="mt-4 flex flex-wrap items-end gap-2"
              >
                <input type="hidden" name="leagueId" value={league.id} />
                <LeaguePicker
                  name="userId"
                  label="Archive user"
                  options={availableUsers.map((candidate) => ({
                    value: candidate.id,
                    label: candidate.displayName,
                  }))}
                />
                <button className="rounded border border-cyan-700 px-3 py-2">
                  Add
                </button>
              </form>
            ) : null}
          </div>
          <div className="app-panel min-w-0 p-4">
            <h2 className="text-2xl font-semibold">
              League inventory locations
            </h2>
            <p className="app-muted text-sm">
              {league.seasonLocationTypeId
                ? "Each player’s season location contributes to the League pool."
                : "Only explicitly linked public locations are part of this league."}
            </p>
            <ul className="mt-3 max-h-72 space-y-2 overflow-auto">
              {league.locations.map((entry) => {
                const owner =
                  entry.location.ownerPlayer.users[0]?.displayName ||
                  entry.location.ownerPlayer.displayName;
                const quantity = entry.location.inventoryItems.reduce(
                  (sum, item) => sum + item.quantity,
                  0,
                );
                return (
                  <li
                    key={entry.locationId}
                    className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 pb-2"
                  >
                    <span>
                      {league.seasonLocationTypeId ? (
                        <Link className="underline" href={`/league/${league.id}/inventory?locationId=${entry.locationId}`}>
                          {owner} · {entry.location.name}
                        </Link>
                      ) : <>{owner} · {entry.location.name}</>}
                      <span className="app-muted text-sm">
                        {" "}
                        · {quantity} cards
                      </span>
                    </span>
                    {isAdmin && !league.seasonLocationTypeId ? (
                      <form action={removeLeagueLocation}>
                        <input
                          type="hidden"
                          name="leagueId"
                          value={league.id}
                        />
                        <input
                          type="hidden"
                          name="locationId"
                          value={entry.locationId}
                        />
                        <button className="text-sm text-red-300">Remove</button>
                      </form>
                    ) : null}
                  </li>
                );
              })}
              {!league.locations.length ? (
                <li className="app-muted text-sm">
                  {league.seasonLocationTypeId ? "No season locations are linked." : "No public inventory locations are linked."}
                </li>
              ) : null}
            </ul>
            {isAdmin && !league.seasonLocationTypeId && availableLocations.length ? (
              <form
                action={addLeagueLocation}
                className="mt-4 flex flex-wrap items-end gap-2"
              >
                <input type="hidden" name="leagueId" value={league.id} />
                <LeaguePicker
                  name="locationId"
                  label="Public member location"
                  options={availableLocations.map((location) => ({
                    value: location.id,
                    label: `${location.ownerName} · ${location.name}`,
                  }))}
                />
                <button className="rounded border border-cyan-700 px-3 py-2">
                  Add
                </button>
              </form>
            ) : null}
          </div>
        </section>
      ) : null}
    </main>
  );
}
