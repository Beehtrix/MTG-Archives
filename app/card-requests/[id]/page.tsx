export const dynamic = "force-dynamic";

import type { CardRequestStatus } from "@prisma/client";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CopyTextButton } from "@/components/CopyTextButton";
import { Nav } from "@/components/Nav";
import { ViewerTime } from "@/components/ViewerTime";
import { SubmitButton } from "@/components/feedback/SubmitButton";
import { cn, filterButtonClass, filterPrimaryButtonClass, filterTextareaClass } from "@/components/filterStyles";
import { requireLogin } from "@/lib/auth";
import {
  CARD_REQUEST_STATUS_ERRORS,
  CARD_REQUESTS_PATH,
  CARD_REQUEST_TABS,
  cardRequestListText,
  cardRequestStatusLabel,
  getOwnedCardRequest,
} from "@/lib/card-request-inbox";
import { readPublicRequestAvailability } from "@/lib/card-requests";
import { prisma } from "@/lib/prisma";
import { changeCardRequestStatus, openCardRequestHunt } from "../actions";

const finishLabel = { NONFOIL: "Nonfoil", FOIL: "Foil", ETCHED: "Etched" } as const;

const moves: Record<CardRequestStatus, Array<{ to: CardRequestStatus; label: string; primary?: boolean }>> = {
  NEW: [{ to: "IN_PROGRESS", label: "Start gathering" }, { to: "DONE", label: "Mark done" }, { to: "DECLINED", label: "Decline" }],
  IN_PROGRESS: [{ to: "DONE", label: "Mark done" }, { to: "DECLINED", label: "Decline" }, { to: "NEW", label: "Move back to New" }],
  DONE: [{ to: "IN_PROGRESS", label: "Reopen" }],
  DECLINED: [{ to: "NEW", label: "Reopen" }],
};

export default async function CardRequestPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ moved?: string; error?: string }>;
}) {
  const user = await requireLogin();
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const request = await getOwnedCardRequest(prisma, user.id, id);
  if (!request) notFound();

  // What is still listed publicly now, compared with when the guest sent it.
  const { evaluated } = user.playerId
    ? await readPublicRequestAvailability(prisma, user.playerId, request.lines.flatMap((line) =>
      line.cardId ? [{ cardId: line.cardId, finish: line.finish, anyPrinting: line.anyPrinting, quantity: line.quantity }] : []))
    : { evaluated: [] };
  const availableNow = new Map(evaluated.map((entry) => [`${entry.line.cardId}:${entry.line.anyPrinting}:${entry.line.finish}`, entry.available]));
  const listText = cardRequestListText(request.lines);
  const short = request.lines.filter((line) =>
    (availableNow.get(`${line.cardId}:${line.anyPrinting}:${line.finish}`) ?? 0) < line.quantity).length;
  const statusTab = CARD_REQUEST_TABS.find((tab) => tab.status === request.status)!;
  const error = query.error && query.error in CARD_REQUEST_STATUS_ERRORS
    ? CARD_REQUEST_STATUS_ERRORS[query.error as keyof typeof CARD_REQUEST_STATUS_ERRORS] : null;

  return (
    <main className="task-workspace min-w-0 space-y-4 p-4 sm:p-8">
      <Nav />
      <Link href={statusTab.key === "new" ? CARD_REQUESTS_PATH : `${CARD_REQUESTS_PATH}?status=${statusTab.key}`} className="inline-block text-sm underline">
        Back to {statusTab.label.toLowerCase()} requests
      </Link>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-3xl font-bold break-words">{request.guestName ? `Request from ${request.guestName}` : "Card request"}</h1>
          <p className="text-sm app-muted">
            Reference <span className="font-mono tracking-wider">{request.reference}</span> · received <ViewerTime value={request.createdAt} />
            {request.closedAt ? <> · closed <ViewerTime value={request.closedAt} /></> : null}
          </p>
        </div>
        <p className="rounded-full border border-[var(--app-border-strong)] px-3 py-1 text-sm font-medium" data-card-request-status={request.status}>
          {cardRequestStatusLabel(request.status)}
        </p>
      </header>

      {query.moved ? <p role="status" className="text-sm">Request moved to {cardRequestStatusLabel(request.status).toLowerCase()}.</p> : null}
      {error ? <p role="alert" className="text-sm text-amber-500">{error}</p> : null}
      {!request.guestName ? <p className="text-sm app-muted">The guest’s name and note were erased 90 days after this request closed.</p> : null}
      {request.note ? (
        <section aria-label="Guest note" className="app-panel p-3">
          <p className="text-xs font-medium uppercase app-muted">Note</p>
          <p className="whitespace-pre-wrap break-words">{request.note}</p>
        </section>
      ) : null}

      <section aria-labelledby="request-cards-heading" className="space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="request-cards-heading" className="text-xl font-semibold">
            {request.cardCount} {request.cardCount === 1 ? "card" : "cards"}
          </h2>
          {short ? <p className="text-sm text-amber-500">{short === 1 ? "1 card has" : `${short} cards have`} fewer public copies now than requested.</p> : null}
        </div>
        <div className="overflow-x-auto rounded border border-[var(--app-border)]">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left">
                <th className="p-2">Card</th>
                <th className="p-2 text-right">Wanted</th>
                <th className="p-2 text-right">Listed now</th>
              </tr>
            </thead>
            <tbody>
              {request.lines.map((line) => {
                const now = line.cardId ? availableNow.get(`${line.cardId}:${line.anyPrinting}:${line.finish}`) ?? 0 : 0;
                return (
                  <tr key={line.id} className="border-t border-[var(--app-border)]" data-card-request-line={line.cardName}>
                    <td className="p-2">
                      <span className="font-medium">{line.cardName}</span>
                      <span className="block text-xs app-muted">
                        {line.anyPrinting ? "Any printing" : `${line.setCode.toUpperCase()} #${line.collectorNumber} · ${line.finish ? finishLabel[line.finish] : "Any finish"}`}
                      </span>
                    </td>
                    <td className="p-2 text-right tabular-nums">{line.quantity}</td>
                    <td className={cn("p-2 text-right tabular-nums", now < line.quantity && "text-amber-500")}>
                      {now}{now < line.quantity ? <span className="sr-only"> (short)</span> : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="text-xs app-muted">“Listed now” counts copies on your public link. Private stock isn’t included.</p>
      </section>

      <section aria-label="Request actions" className="flex flex-wrap items-center gap-2">
        {request.status === "NEW" || request.status === "IN_PROGRESS" ? (
          user.playerId ? <form action={openCardRequestHunt}>
            <input type="hidden" name="requestId" value={request.id} />
            <SubmitButton className={filterPrimaryButtonClass} pendingLabel="Opening…">Open in Card Hunt</SubmitButton>
          </form> : <p className="text-sm app-muted">Link your account to an inventory owner in Settings to hunt these cards.</p>
        ) : null}
        {moves[request.status].map((move) => (
          <form key={move.to} action={changeCardRequestStatus}>
            <input type="hidden" name="requestId" value={request.id} />
            <input type="hidden" name="status" value={move.to} />
            <SubmitButton className={move.primary ? filterPrimaryButtonClass : filterButtonClass} pendingLabel="Saving…">{move.label}</SubmitButton>
          </form>
        ))}
        <CopyTextButton text={listText} fallbackId="card-request-list-text" />
      </section>
      <details>
        <summary>Show as a card list</summary>
        <textarea id="card-request-list-text" readOnly rows={Math.min(12, request.lines.length + 1)} className={cn(filterTextareaClass, "mt-2 w-full font-mono text-xs")} value={listText} />
        <p className="mt-1 text-xs app-muted">Card Hunt reads this format, including set, collector number and foil markers.</p>
      </details>
    </main>
  );
}
