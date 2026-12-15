import { createHash } from "node:crypto";
import { type Prisma } from "@prisma/client";
import { z } from "zod";
import { MemberInputError } from "./connector-input-error";
import { MAX_DECK_TAG_LENGTH, MAX_DECK_TAGS, normalizeDeckTagName, parseDeckTags, replaceDeckTags } from "./deck-tags";
import { assertDeckUnreserved, lockWritableDeck } from "./deck-write-fence";

type Tx = Prisma.TransactionClient;
const tag = z.string().trim().min(1).max(MAX_DECK_TAG_LENGTH).regex(/^[^,;\r\n]+$/);
const labelEdit = z.object({
  deckId: z.string().min(1).max(200),
  sourceRevision: z.string().regex(/^[a-f0-9]{64}$/),
  bracket: z.number().int().min(1).max(5).nullable().optional(),
  addTags: z.array(tag).max(MAX_DECK_TAGS).optional(),
  removeTags: z.array(tag).max(MAX_DECK_TAGS).optional(),
  reason: z.string().trim().min(1).max(300),
}).refine(edit => edit.bracket !== undefined || !!edit.addTags?.length || !!edit.removeTags?.length, "Choose a label change.");

export const deckLabelsChange = z.object({
  kind: z.literal("organize_decks"),
  decks: z.array(labelEdit).min(1).max(12)
    .refine(edits => new Set(edits.map(edit => edit.deckId)).size === edits.length, "Choose each deck once.")
    .refine(edits => Buffer.byteLength(JSON.stringify(edits)) <= 32000, "Use a smaller batch to preview these changes."),
});
type Edit = z.infer<typeof labelEdit>;

export async function deckLabelContext(tx: Tx, userId: string, deckId: string) {
  const deck = await tx.deck.findFirstOrThrow({
    where: { id: deckId, ownerUserId: userId, commanderLeagueDeck: null },
    select: {
      id: true, name: true, format: true, bracket: true,
      tags: { select: { tag: { select: { name: true } } } },
      cards: { orderBy: { id: "asc" }, select: {
        id: true, cardId: true, oracleId: true, cardName: true, section: true,
        isCommander: true, quantity: true, card: { select: { oracleId: true } },
      } },
    },
  });
  const tags = deck.tags.map(row => row.tag.name).sort();
  const rules = await tx.commanderBracketRuleSet.findFirst({
    where: { isActive: true }, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, name: true, version: true, sourceUrl: true, rulesJson: true,
      gameChangers: { select: { cardName: true, oracleId: true } } },
  });
  const byOracle = new Set(rules?.gameChangers.flatMap(row => row.oracleId ? [row.oracleId] : []));
  const byName = new Set(rules?.gameChangers.map(row => row.cardName.toLowerCase()));
  const gameChangers = deck.cards.filter(row =>
    byOracle.has(row.card?.oracleId ?? row.oracleId ?? "") || byName.has(row.cardName.toLowerCase()),
  ).map(({ cardName, quantity, section, isCommander }) => ({ cardName, quantity, section, isCommander }));
  const bracketRules = rules && { name: rules.name, version: rules.version, sourceUrl: rules.sourceUrl, rules: rules.rulesJson };
  const sourceRevision = createHash("sha256")
    .update(JSON.stringify([deck.id, deck.name, deck.format, deck.bracket, tags, deck.cards, rules?.id, bracketRules, gameChangers]))
    .digest("hex");
  return {
    deckId: deck.id, name: deck.name, format: deck.format, bracket: deck.bracket, tags, sourceRevision,
    decklistRows: deck.cards.length,
    unresolvedRows: deck.cards.filter(row => !row.cardId).length,
    bracketRules,
    gameChangers,
  };
}

export async function describeDeckLabels(tx: Tx, userId: string, edits: Edit[], confirming: boolean) {
  if (confirming) {
    for (const deckId of edits.map(edit => edit.deckId).sort()) await lockWritableDeck(tx, deckId, userId);
  }
  const changes = [];
  const canonicalTags = new Map<string, string>();
  for (const edit of edits) {
    const before = await deckLabelContext(tx, userId, edit.deckId);
    if (!confirming) await assertDeckUnreserved(tx, edit.deckId);
    if (before.sourceRevision !== edit.sourceRevision)
      throw new MemberInputError("The deck, labels or bracket rules changed. Read the deck again.");
    const removed = new Set(edit.removeTags?.map(normalizeDeckTagName));
    if (edit.addTags?.some(name => removed.has(normalizeDeckTagName(name))))
      throw new MemberInputError("Choose either add or remove for each tag.");
    const kept = before.tags.filter(name => !removed.has(normalizeDeckTagName(name)));
    const proposed = parseDeckTags([...kept, ...(edit.addTags ?? [])].join(","));
    // Preserve the spelling of existing tags shared with other decks.
    const known = await tx.deckTag.findMany({
      where: { ownerUserId: userId, normalizedName: { in: proposed.map(row => row.normalizedName) } },
      select: { normalizedName: true, name: true },
    });
    for (const row of known) canonicalTags.set(row.normalizedName, row.name);
    for (const row of proposed) {
      if (!canonicalTags.has(row.normalizedName)) canonicalTags.set(row.normalizedName, row.name);
    }
    changes.push({
      deckId: before.deckId, name: before.name, format: before.format, sourceRevision: before.sourceRevision,
      before: { bracket: before.bracket, tags: before.tags },
      after: { bracket: edit.bracket === undefined ? before.bracket : edit.bracket,
        tags: proposed.map(row => canonicalTags.get(row.normalizedName) ?? row.name).sort() },
      reason: edit.reason,
    });
  }
  return changes;
}

export async function applyDeckLabels(tx: Tx, userId: string, changes: Awaited<ReturnType<typeof describeDeckLabels>>) {
  for (const change of changes) {
    if (change.before.bracket !== change.after.bracket)
      await tx.deck.update({ where: { id: change.deckId }, data: { bracket: change.after.bracket, bracketUpdatedAt: new Date() } });
    if (JSON.stringify(change.before.tags) !== JSON.stringify(change.after.tags))
      await replaceDeckTags(tx, { deckId: change.deckId, ownerUserId: userId, tags: parseDeckTags(change.after.tags.join(",")) });
  }
  return changes.map(({ deckId, after }) => ({ deckId, ...after }));
}
