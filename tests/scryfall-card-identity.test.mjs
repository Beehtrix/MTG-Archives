import assert from "node:assert/strict";
import test from "node:test";
import { scryfallCardIdentity, withScryfallCardIdentity } from "../lib/scryfall-card-identity.ts";

const shared = "00000000-0000-0000-0000-000000000001";
const different = "00000000-0000-0000-0000-000000000002";
const reversible = {
  id: "printing-1",
  layout: "reversible_card",
  name: "Sol Ring // Sol Ring",
  card_faces: [
    { name: "Sol Ring", oracle_id: shared, image_uris: { normal: "front" } },
    { name: "Sol Ring", oracle_id: shared, image_uris: { normal: "back" } },
  ],
};

test("same-card reversible printing shares one game identity without losing either face", () => {
  const before = JSON.stringify(reversible);
  assert.deepEqual(scryfallCardIdentity(reversible), { name: "Sol Ring", oracleId: shared });
  const normalized = withScryfallCardIdentity(reversible);
  assert.equal(normalized.name, "Sol Ring");
  assert.equal(normalized.oracle_id, shared);
  assert.equal(normalized.id, reversible.id);
  assert.equal(normalized.card_faces, reversible.card_faces);
  assert.equal(JSON.stringify(reversible), before);
  assert.equal(withScryfallCardIdentity(normalized), normalized);
});

test("ordinary layouts never inherit a face identity or lose a face name", () => {
  for (const layout of ["transform", "modal_dfc", "split", "adventure", "double_faced_token", "art_series"]) {
    const card = { ...reversible, layout };
    assert.deepEqual(scryfallCardIdentity(card), { name: card.name, oracleId: null });
  }
});

test("conflicting IDs, distinct names, missing metadata and unrelated top-level names are preserved", () => {
  for (const card of [
    { ...reversible, oracle_id: different },
    { ...reversible, card_faces: [reversible.card_faces[0], { name: "Sol Ring", oracle_id: different }] },
    { ...reversible, card_faces: [reversible.card_faces[0], { name: "Mana Vault", oracle_id: shared }] },
    { ...reversible, card_faces: [reversible.card_faces[0], { name: "Sol Ring" }] },
    { ...reversible, card_faces: [reversible.card_faces[0]] },
    { ...reversible, card_faces: undefined },
    { ...reversible, name: "Unrelated card" },
  ]) {
    assert.deepEqual(scryfallCardIdentity(card), { name: card.name, oracleId: card.oracle_id ?? null });
    assert.equal(withScryfallCardIdentity(card), card);
  }
});

test("top-level oracle identity is retained on normal cards and already canonical names", () => {
  assert.deepEqual(scryfallCardIdentity({ name: "Sol Ring", oracle_id: shared, layout: "normal" }), { name: "Sol Ring", oracleId: shared });
  assert.deepEqual(scryfallCardIdentity({ ...reversible, name: "Sol Ring" }), { name: "Sol Ring", oracleId: shared });
  assert.deepEqual(scryfallCardIdentity({ ...reversible, oracle_id: shared }), { name: "Sol Ring", oracleId: shared });
});
