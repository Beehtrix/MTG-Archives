type CardIdentitySource = {
  name: string;
  layout?: string | null;
  oracle_id?: string | null;
  card_faces?: ReadonlyArray<{ name?: unknown; oracle_id?: unknown }> | null;
};

function nonemptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** A reversible printing can have two illustrations of the same game card.
 * Do not assign a face's identity to a real two-card printing, or guess when
 * face metadata is missing or conflicts with the provider's top-level ID. */
export function scryfallCardIdentity(card: CardIdentitySource) {
  const original = { name: card.name, oracleId: card.oracle_id ?? null };
  if (card.layout !== "reversible_card" || !Array.isArray(card.card_faces) || card.card_faces.length !== 2)
    return original;
  const [front, back] = card.card_faces;
  if (!front || !back || !nonemptyString(front.name) ||
      !nonemptyString(front.oracle_id) || front.name !== back.name ||
      front.oracle_id !== back.oracle_id ||
      (original.oracleId !== null && original.oracleId !== front.oracle_id))
    return original;
  if (card.name !== front.name && card.name !== `${front.name} // ${front.name}`)
    return original;
  return { name: front.name, oracleId: front.oracle_id };
}

/** For presentation only. Keep original provider JSON and fingerprint intact. */
export function withScryfallCardIdentity<T extends CardIdentitySource>(card: T): T {
  const identity = scryfallCardIdentity(card);
  if (identity.name === card.name && identity.oracleId === (card.oracle_id ?? null))
    return card;
  return { ...card, name: identity.name, oracle_id: identity.oracleId ?? undefined };
}
