import type { WishlistGroup } from "./wishlist";

function textIncludes(value: unknown, query: string) {
  return String(value || "")
    .toLowerCase()
    .includes(query);
}

function colorIdentityLabel(value: unknown) {
  if (Array.isArray(value)) return value.join("").toLowerCase();
  return String(value || "").toLowerCase();
}

function sourceMatches(group: WishlistGroup, source: string) {
  if (!source) return true;
  return group.sourceLabel.toLowerCase() === source.toLowerCase();
}

function priorityMatches(group: WishlistGroup, priority: string) {
  if (!priority) return true;
  return group.sources.manual.some((item) =>
    textIncludes(item.priority, priority.toLowerCase()),
  );
}

function rangeMatches(
  value: number | null | undefined,
  min: string,
  max: string,
) {
  const numeric = value ?? null;
  if (numeric === null) return !min && !max;
  if (min && numeric < Number(min)) return false;
  if (max && numeric > Number(max)) return false;
  return true;
}

export function filterWishlistGroups(
  all: WishlistGroup[],
  params: Record<string, string | undefined>,
) {
  const availability = params.tab;
  const q = (params.q || "").trim().toLowerCase();
  const source = params.source || "";
  const deck = (params.deck || "").trim().toLowerCase();
  const priority = (params.priority || "").trim().toLowerCase();
  const set = (params.set || "").trim().toLowerCase();
  const rarity = (params.rarity || "").trim().toLowerCase();
  const color = (params.color || "").trim().toLowerCase();
  const type = (params.type || "").trim().toLowerCase();
  const finish = (params.finish || "").trim().toLowerCase();
  let groups = all.filter(
    (group) =>
      (availability !== "available" || group.readyQuantity > 0) &&
      (availability !== "missing" || group.getQuantity > 0),
  );
  if (q) {
    groups = groups.filter(
      (group) =>
        textIncludes(group.card.name, q) ||
        textIncludes(group.card.typeLine, q) ||
        textIncludes(group.card.oracleText, q) ||
        textIncludes(group.card.setCode, q) ||
        textIncludes(group.card.setName, q) ||
        group.sources.decks.some((need) => textIncludes(need.deckName, q)) ||
        group.sources.manual.some((item) => textIncludes(item.notes, q)),
    );
  }
  groups = groups.filter(
    (group) =>
      sourceMatches(group, source) &&
      (!deck ||
        group.sources.decks.some((need) =>
          textIncludes(need.deckName, deck),
        )) &&
      (!params.missingOnly || group.getQuantity > 0) &&
      (!params.availableToCommit || group.readyQuantity > 0) &&
      priorityMatches(group, priority) &&
      (!set ||
        textIncludes(group.card.setCode, set) ||
        textIncludes(group.card.setName, set)) &&
      (!rarity || textIncludes(group.card.rarity, rarity)) &&
      (!color ||
        colorIdentityLabel(group.card.colorIdentity).includes(color)) &&
      (!type || textIncludes(group.card.typeLine, type)) &&
      (!finish ||
        group.sources.manual.some((item) =>
          textIncludes(item.desiredFinish, finish),
        )) &&
      rangeMatches(
        group.card.manaValue ?? null,
        params.manaMin || "",
        params.manaMax || "",
      ) &&
      rangeMatches(
        group.estimatedPrice,
        params.priceMin || "",
        params.priceMax || "",
      ),
  );
  return groups;
}
