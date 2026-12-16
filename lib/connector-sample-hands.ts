import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { DeckSnapshotEntry } from "./deck-snapshot";
import { MemberInputError } from "./connector-input-error";
import {
  createSampleHandState, drawSampleHandCard, keepSampleHand, mulliganSampleHand, requiredMulliganBottomCount,
  sampleFaceTypeLines, summarizeSampleHand, typeLineIsLand, type SimulatedDeckCard,
} from "./sample-hands";

const id = z.string().min(1).max(200);
export const sampleHandInput = z.object({
  deckId: id, seed: z.string().trim().min(1).max(200).optional(), revision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  mulligans: z.number().int().min(0).max(25).default(0), bottomInstanceIds: z.array(z.string().min(1).max(230)).max(7).optional(),
  drawCount: z.number().int().min(0).max(500).default(0),
});
export const openingOddsInput = z.object({
  deckId: id, match: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("land_capable") }).strict(),
    z.object({ kind: z.literal("deck_rows"), rowIds: z.array(id).min(1).max(500) }).strict(),
  ]), atLeast: z.number().int().min(0).max(7),
});

function packCard({ entry, instanceId }: SimulatedDeckCard) {
  return { instanceId, deckRowId: entry.id, cardId: entry.cardId, name: entry.cardName,
    setCode: entry.card?.setCode ?? null, collectorNumber: entry.card?.collectorNumber ?? null };
}

export function sampleDeckHand(entries: DeckSnapshotEntry[], input: z.infer<typeof sampleHandInput>) {
  const playable = entries.filter(row => row.quantity > 0 && (row.section === "MAINBOARD" || row.section === "COMMANDER" || row.isCommander));
  if (!playable.some(row => row.section === "MAINBOARD" && !row.isCommander)) throw new MemberInputError("Add a mainboard card to sample a hand.");
  if (playable.reduce((count, row) => count + row.quantity, 0) > 50_000)
    throw new MemberInputError("The deck is too large to shuffle in chat. Opening-hand odds can still be calculated.");
  const revision = createHash("sha256").update(JSON.stringify(playable)).digest("hex");
  if (input.revision && revision !== input.revision) throw new MemberInputError("The deck changed. Deal a new opening hand.");
  const seed = input.seed ?? randomUUID();
  let state = createSampleHandState(playable, seed);
  for (let turn = 0; turn < input.mulligans; turn++) state = mulliganSampleHand(state);
  if (input.bottomInstanceIds !== undefined || input.drawCount > 0) {
    const choices = input.bottomInstanceIds ?? [];
    if (new Set(choices).size !== choices.length || choices.length !== requiredMulliganBottomCount(state))
      throw new MemberInputError("Select the required number of different hand copies to put on the bottom.");
    if (choices.some(id => !state.hand.some(card => card.instanceId === id))) throw new MemberInputError("Only cards in the current hand can be put on the bottom.");
    state = keepSampleHand(state, choices);
    if (input.drawCount) state = drawSampleHandCard(state, input.drawCount);
  }
  return { seed, revision, mulligans: state.mulliganCount, kept: state.kept,
    requiredBottom: state.kept ? 0 : requiredMulliganBottomCount(state), bottomedInstanceIds: state.bottomedInstanceIds,
    hand: state.hand.map(packCard), remainingLibrary: state.library.length,
    commanders: playable.filter(row => row.isCommander || row.section === "COMMANDER").map(row => ({ deckRowId: row.id, name: row.cardName, quantity: row.quantity })),
    summary: summarizeSampleHand(state) };
}

// The seven draws are without replacement. After each draw, track the chance of exactly k matches.
function atLeastProbability(copies: number, matches: number, threshold: number) {
  const size = Math.min(7, copies);
  if (threshold === 0 || size - (copies - matches) >= threshold) return 1;
  if (Math.min(matches, size) < threshold) return 0;
  let chances = [1];
  for (let drawn = 0; drawn < size; drawn++) {
    const next = new Array<number>(drawn + 2).fill(0);
    for (let hits = 0; hits <= drawn; hits++) {
      if (!chances[hits]) continue;
      const hit = (matches - hits) / (copies - drawn);
      next[hits] += chances[hits] * (1 - hit);
      next[hits + 1] += chances[hits] * hit;
    }
    chances = next;
  }
  return Math.min(1, chances.slice(threshold).reduce((a, b) => a + b, 0));
}

export function openingHandOdds(entries: DeckSnapshotEntry[], { match, atLeast }: z.infer<typeof openingOddsInput>) {
  const requested = new Set(match.kind === "deck_rows" ? match.rowIds : []);
  const knownIds = new Set(entries.map(row => row.id));
  if ([...requested].some(id => !knownIds.has(id))) throw new MemberInputError("Choose rows from this deck.");
  let libraryCopies = 0, matchingCopies = 0, unknownCopies = 0;
  for (const row of entries) {
    if (row.section !== "MAINBOARD" || row.isCommander || row.quantity <= 0) continue;
    libraryCopies += row.quantity;
    if (match.kind === "deck_rows") {
      if (requested.has(row.id)) matchingCopies += row.quantity;
    } else {
      const types = sampleFaceTypeLines(row);
      if (types.some(typeLineIsLand)) matchingCopies += row.quantity;
      else if (!types.length || types.some(line => !line.trim())) unknownCopies += row.quantity;
    }
  }
  return { libraryCopies, handSize: Math.min(7, libraryCopies), matchingCopies, unknownCopies, atLeast,
    minimumProbability: atLeastProbability(libraryCopies, matchingCopies, atLeast),
    maximumProbability: atLeastProbability(libraryCopies, matchingCopies + unknownCopies, atLeast) };
}
