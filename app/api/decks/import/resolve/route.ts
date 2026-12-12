import { browserWriteError } from "@/lib/browser-request";
import { leagueDeckOwnershipWarnings } from "@/lib/league-deck-ownership";
import { prisma } from "@/lib/prisma";
import { NextRequest } from "next/server";
import { getAccessScope, requireLogin } from "@/lib/auth";
import {
  buildDeckImportResolution,
  type DeckImportResolutionPolicy,
  type DeckImportReviewLine,
  parseDecklistText,
  resolveParsedDecklist,
} from "@/lib/deck-import";
import { getDeckManagementPolicy } from "@/lib/deck-management-policy";

function cleanResolutionPolicy(value: unknown): DeckImportResolutionPolicy {
  return value === "owned-only" || value === "cheapest-only"
    ? value
    : "owned-then-cheapest";
}

export async function POST(request: NextRequest) {
  const requestError = browserWriteError(request, true);
  if (requestError) return requestError;
  const user = await requireLogin();
  const body = await request.json().catch(() => ({}));
  const deckId = typeof body.deckId === "string" ? body.deckId : "";
  const scope = await getAccessScope(user);
  const management = deckId
    ? await getDeckManagementPolicy(deckId, user, scope?.mode === "admin")
    : null;
  if (
    deckId &&
    (!management?.deck || !management.canManage || management.locked)
  ) {
    return Response.json({ error: "Deck cannot be edited." }, { status: 403 });
  }
  const leagueId = management?.deck?.commanderLeagueDeck?.leagueId ?? null;
  const text = typeof body.text === "string" ? body.text : "";
  const parsed = parseDecklistText(text);
  if (body.mode === "parse") {
    return Response.json(
      buildDeckImportResolution(parsed.lines, parsed.skippedLines),
    );
  }
  const policy = cleanResolutionPolicy(body.policy);
  const playerId = management?.deck ? management.deck.ownerUser.playerId : user.playerId;
  const resolution = await resolveParsedDecklist(
    body.mode === "resolve-lines" && Array.isArray(body.lines)
      ? (body.lines as DeckImportReviewLine[])
      : parsed,
    playerId,
    policy,
    leagueId,
  );
  const leagueDeck = management?.deck?.commanderLeagueDeck;
  if (
    leagueDeck?.league.seasonLocationTypeId &&
    leagueDeck.league.members.length &&
    playerId
  ) {
    const ids = resolution.lines.flatMap((line) =>
      line.selectedCardId ? [line.selectedCardId] : [],
    );
    const printings = await prisma.card.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true, typeLine: true },
    });
    const byId = new Map(printings.map((card) => [card.id, card]));
    const needed = resolution.lines.flatMap((line) => {
      const card = byId.get(line.selectedCardId ?? "");
      return card && line.included
        ? [
            {
              cardId: card.id,
              cardName: card.name,
              card,
              quantity: line.quantity ?? 1,
              section: line.section ?? "MAINBOARD",
            },
          ]
        : [];
    });
    const warnings = await leagueDeckOwnershipWarnings(
      prisma,
      leagueDeck.leagueId,
      playerId,
      needed,
    );
    for (const line of resolution.lines) {
      const card = byId.get(line.selectedCardId ?? "");
      line.personalBasicLand = Boolean(
        card && /\bBasic\b.*\bLand\b/i.test(card.typeLine),
      );
      const warning = warnings.find((w) => w.name === card?.name);
      line.seasonOwnership = warning
        ? {
            owned: warning.owned,
            pool: warning.pool,
            wishLeagueId:
              user.id === management?.deck?.ownerUserId &&
              warning.pool > warning.owned
                ? leagueDeck.leagueId
                : undefined,
          }
        : undefined;
    }
  }
  return Response.json(resolution);
}
