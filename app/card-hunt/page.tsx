export const dynamic = "force-dynamic";

import { requireLogin } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { Nav } from "@/components/Nav";
import { CardHunt } from "@/components/CardHunt";
import { BulkCleanup } from "@/components/BulkCleanup";
import { deckToolHref } from "@/components/DeckToolsNav";
import { filterButtonClass, filterPrimaryButtonClass } from "@/components/filterStyles";
import Link from "next/link";
import { cardRequestHref, getOwnedCardRequest } from "@/lib/card-request-inbox";

export default async function CardHuntPage({searchParams}: {
  searchParams: Promise<{deckId?: string; from?: string; mode?: string; request?: string}>;
}) {
  const user = await requireLogin();
  const query = await searchParams;
  const decks = await prisma.deck.findMany({where: {ownerUserId: user.id, commanderLeagueDeck: null},
    orderBy: [{name: "asc"}, {id: "asc"}], select: {id: true, name: true}});
  const initialDeckId = decks.find((deck) => deck.id === query.deckId)?.id;
  // Only the signed-in owner's own requests open here.
  const request = query.request && user.playerId ? await getOwnedCardRequest(prisma, user.id, query.request) : null;
  const initialRequest = request ? {
    id: `request:${request.id}`,
    requestId: request.id,
    label: (request.guestName ? `Request ${request.reference} from ${request.guestName}` : `Request ${request.reference}`).slice(0, 100),
    summary: `${request.cardCount} ${request.cardCount === 1 ? "card" : "cards"} in ${request.lineCount} ${request.lineCount === 1 ? "line" : "lines"}`,
  } : undefined;
  const activeMode = query.mode === "alternates" ? "alternates" : query.mode === "bulk" && user.bulkCleanupEnabled ? "bulk" : "find";
  return <main className="task-workspace min-w-0 space-y-4 p-4 sm:p-8">
    <Nav deckHunt={Boolean(initialDeckId && user.playerId)} />
    <div className="mb-6">
      {initialDeckId && user.playerId && (
        <Link href={deckToolHref(initialDeckId, query.from)} className="mb-2 inline-block text-sm underline">Back to deck</Link>
      )}
      {request && <Link href={cardRequestHref(request.id)} className="mb-2 inline-block text-sm underline">Back to request {request.reference}</Link>}
      {query.request && !request && <p role="alert" className="mb-2 text-sm text-amber-500">That card request isn’t one of yours or no longer exists. <Link className="underline" href="/card-requests">Open Card requests</Link></p>}
      <h1 className="text-3xl font-bold">Card Hunt</h1>
      <p className="mt-2 text-sm text-[var(--app-muted)]">Find the boxes and sections to pull your cards from.</p>
    </div>
    {user.playerId && <nav aria-label="Card Hunt mode" className="flex flex-wrap gap-2">
      {(user.bulkCleanupEnabled ? ["find", "alternates", "bulk"] : ["find", "alternates"]).map(mode => {
        const params = new URLSearchParams();
        if (initialDeckId) params.set("deckId", initialDeckId);
        if (query.from) params.set("from", query.from);
        if (mode !== "find") params.set("mode", mode);
        const active = mode === activeMode;
        return <Link key={mode} href={params.size ? "/card-hunt?" + params : "/card-hunt"}
          aria-current={active ? "page" : undefined} className={active ? filterPrimaryButtonClass : filterButtonClass}>
          {mode === "alternates" ? "Alternate prints" : mode === "bulk" ? "Bulk cleanup" : "Find cards"}
        </Link>;
      })}
    </nav>}
    {user.playerId && query.mode === "bulk" && user.bulkCleanupEnabled ? <BulkCleanup actorId={user.id} enabled /> : user.playerId ? <><BulkCleanup actorId={user.id} enabled={false} /><CardHunt key={initialRequest?.id ?? initialDeckId} alternatePrints={activeMode === "alternates"} decks={decks} initialDeckId={initialDeckId}
      initialRequest={activeMode === "find" ? initialRequest : undefined} /></> :
      <p className="app-panel p-4">Link your account to an inventory owner in Settings to hunt cards.</p>}
  </main>;
}
