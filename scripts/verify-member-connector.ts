import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createScanConnectorServer } from "../lib/scan-connector-tools";
import {
  CONNECTOR_CLIENT_ID,
  connectorResource,
  pkceChallenge,
} from "../lib/scan-connector-policy";
import {
  createConnectorAuthorization,
  exchangeConnectorToken,
  revokeConnectorToken,
} from "../lib/scan-connector-auth";

async function connect(
  db: PrismaClient,
  userId: string,
  scope: string,
  write: boolean,
  admin: { adminMode: boolean; userDirectory?: boolean; deliveryHealth?: boolean } = { adminMode: false },
) {
  const verifier = randomUUID() + randomUUID();
  const redirect = "https://chatgpt.com/connector_platform_oauth_redirect";
  const params = new URLSearchParams({
    response_type: "code",
    client_id: CONNECTOR_CLIENT_ID,
    resource: connectorResource(),
    redirect_uri: redirect,
    code_challenge_method: "S256",
    code_challenge: pkceChallenge(verifier),
    scope,
    state: randomUUID(),
  });
  const callback = await createConnectorAuthorization(db, userId, params, {
    archiveWrite: write,
    confirm: false,
    allUsers: false,
    ...admin,
  });
  const issued = await exchangeConnectorToken(
    db,
    new URLSearchParams({
      grant_type: "authorization_code",
      client_id: CONNECTOR_CLIENT_ID,
      resource: connectorResource(),
      redirect_uri: redirect,
      code_verifier: verifier,
      code: new URL(callback).searchParams.get("code")!,
    }),
  );
  assert(issued);
  const server = createScanConnectorServer(db, issued.access_token);
  const client = new Client({ name: "member-connector-test", version: "1" });
  const [front, back] = InMemoryTransport.createLinkedPair();
  await server.connect(back);
  await client.connect(front);
  return {
    token: issued.access_token,
    scopes: issued.scope,
    client,
    call: async (name: string, args: Record<string, unknown> = {}) => {
      const reply = await client.callTool({ name, arguments: args });
      if (reply.isError) throw new Error(JSON.stringify(reply.content));
      const [content] = reply.content as Array<{ text: string }>;
      return JSON.parse(content.text);
    },
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}
export async function verifyMemberConnector(db: PrismaClient) {
  const tag = "member-connector-" + randomUUID(),
    ids = [tag + "-a", tag + "-b"];
  const connections: Awaited<ReturnType<typeof connect>>[] = [];
  const card = await db.card.create({
    data: {
      name: tag,
      typeLine: "Land",
      setCode: "tst",
      collectorNumber: "1",
      rarity: "common",
      lang: "en",
    },
  });
  try {
    for (const id of ids) {
      await db.player.create({ data: { id, name: id, displayName: id } });
      await db.user.create({
        data: {
          id,
          username: id,
          displayName: id,
          passwordHash: "fixture-only",
          playerId: id,
        },
      });
      await db.inventoryLocation.create({
        data: { id, ownerPlayerId: id, name: id, normalizedName: id },
      });
    }
    async function member(id: string, scopes: string, write = false) {
      const linked = await connect(db, id, scopes, write);
      connections.push(linked);
      return linked;
    }
    const old = await member(ids[0], "scans:read"),
      reader = await member(ids[0], "archive:read archive:write");
    const owner = await member(ids[0], "archive:read archive:write", true),
      other = await member(ids[1], "archive:read archive:write", true);
    const directoryScopes = "archive:read admin:users:read";
    const checked = { adminMode: true, userDirectory: true };
    const adminId = tag + "-admin";
    await db.user.create({ data: {
      id: adminId, username: adminId, displayName: adminId, role: "ADMIN", passwordHash: "fixture-only",
    } });
    try {
      await assert.rejects(connect(db, ids[0], directoryScopes, false, checked));
      await assert.rejects(connect(db, adminId, directoryScopes, false, { ...checked, adminMode: false }));
      await assert.rejects(connect(db, adminId, "archive:read", false, checked));
      const unchecked = await connect(db, adminId, directoryScopes, false);
      connections.push(unchecked);
      await assert.rejects(unchecked.call("list_admin_accounts"), /administrator/);
      await assert.rejects(owner.call("list_admin_accounts"), /administrator/);
      const directory = await connect(db, adminId, directoryScopes, false, checked);
      connections.push(directory);
      const first = await directory.call("list_admin_accounts", { search: tag, limit: 1 });
      assert.equal(first.totalAccounts, 3);
      assert.equal(first.rows.length, 1);
      assert.deepEqual(Object.keys(first.rows[0]).sort(), ["id", "username", "displayName", "role", "isActive", "player"].sort());
      const rest = await directory.call("list_admin_accounts", { search: tag, afterId: first.nextAfterId });
      assert.equal(rest.rows.length, 2);
      assert.equal(rest.nextAfterId, null);
      assert.equal((await directory.call("list_admin_accounts", { search: tag, role: "ADMIN" })).rows[0].id, adminId);
      await assert.rejects(directory.call("list_all_open_batches"));
      await assert.rejects(directory.call("create_deck", { name: "Read-only account directory" }));
      const healthScopes = "archive:read admin:deliveries:read";
      const healthOptIn = { adminMode: true, deliveryHealth: true };
      await assert.rejects(connect(db, ids[0], healthScopes, false, healthOptIn));
      await assert.rejects(connect(db, adminId, healthScopes, false, { ...healthOptIn, adminMode: false }));
      await assert.rejects(connect(db, adminId, directoryScopes, false, healthOptIn));
      const noHealth = await connect(db, adminId, healthScopes, false);
      connections.push(noHealth);
      for (const denied of [reader, owner, directory, noHealth]) {
        await assert.rejects(denied.call("get_admin_delivery_health"), /administrator/);
        await assert.rejects(denied.call("list_admin_delivery_attempts", { jobId: "missing" }), /administrator/);
      }
      const health = await connect(db, adminId, healthScopes, false, healthOptIn);
      connections.push(health);
      assert.equal(health.scopes, healthScopes);
      await assert.rejects(health.call("list_admin_accounts"), /administrator/);
      const createdAt = new Date("2026-09-01T00:00:00.000Z");
      const baseJob = { transport: tag, sourceId: tag, payloadJson: { internal: "private fixture" }, createdAt };
      const sent = await db.notificationDeliveryJob.create({ data: { ...baseJob, id: tag + "-z", destinationKey: "first", status: "SENT" } });
      const failed = await db.notificationDeliveryJob.create({ data: {
        ...baseJob, id: tag + "-a", destinationKey: "second", status: "FAILED", attemptCount: 2, lastError: "private fixture",
        attempts: { create: [1, 2].map(attemptNumber => ({ attemptNumber, status: "FAILED" as const, startedAt: createdAt, errorMessage: "private fixture" })) },
      } });
      const healthPage = await health.call("get_admin_delivery_health", { transport: tag, limit: 1 });
      assert.deepEqual(healthPage.byStatus, { PENDING: 0, SENDING: 0, SENT: 1, FAILED: 1 });
      assert.deepEqual(healthPage.rows.map((row: { id: string }) => row.id), [sent.id]);
      const older = await health.call("get_admin_delivery_health", { transport: tag, before: healthPage.nextBefore });
      assert.deepEqual(older.rows.map((row: { id: string }) => row.id), [failed.id]);
      assert.equal(older.nextBefore, null);
      const failedOnly = await health.call("get_admin_delivery_health", { transport: tag, status: "FAILED" });
      assert.deepEqual(failedOnly.byStatus, healthPage.byStatus);
      assert.deepEqual(failedOnly.rows, older.rows);
      for (const field of ["payloadJson", "destinationKey", "lastError", "claimToken"]) assert.ok(!(field in older.rows[0]));
      const attempts = await health.call("list_admin_delivery_attempts", { jobId: failed.id, limit: 1 });
      assert.equal(attempts.rows[0].attemptNumber, 2);
      assert.equal(attempts.rows[0].errorMessage, undefined);
      const earlier = await health.call("list_admin_delivery_attempts", { jobId: failed.id, beforeAttempt: attempts.nextBeforeAttempt });
      assert.deepEqual(earlier.rows.map((row: { attemptNumber: number }) => row.attemptNumber), [1]);
      assert.equal(earlier.nextBeforeAttempt, null);
      const revocable = await connect(db, adminId, healthScopes, false, healthOptIn);
      connections.push(revocable);
      await revokeConnectorToken(db, revocable.token);
      await assert.rejects(revocable.call("get_admin_delivery_health"), /administrator/);
      await db.user.update({ where: { id: adminId }, data: { role: "PLAYER" } });
      await assert.rejects(directory.call("list_admin_accounts"), /administrator/);
      await assert.rejects(health.call("get_admin_delivery_health"), /administrator/);
    } finally {
      await db.notificationDeliveryJob.deleteMany({ where: { transport: tag, sourceId: tag } });
      await db.user.deleteMany({ where: { id: adminId } });
    }
    const discovery = await reader.client.listTools();
    for (const required of [
      "search_inventory",
      "summarize_inventory",
      "get_printing_price",
      "preview_member_change",
      "confirm_member_change",
      "list_open_batches",
    ])
      assert.ok(discovery.tools.some((tool) => tool.name === required));
    assert.equal(reader.scopes, "archive:read");
    await assert.rejects(old.call("search_inventory"), /authorized/);
    await assert.rejects(reader.call("list_open_batches"), /authorized/);
    await assert.rejects(
      reader.call("set_manual_wish", { cardId: card.id, quantity: 2 }),
      /authorized/,
    );
    assert.equal(
      (await owner.call("search_catalog", { name: tag })).rows[0].id,
      card.id,
    );
    const catalog = await reader.call("search_catalog", { setCode: "TST", typeLine: "land", collectorNumber: "1" });
    assert.ok(catalog.rows.some((printing: { id: string }) => printing.id === card.id));
    await owner.call("set_manual_wish", { cardId: card.id, quantity: 2 });
    assert.equal((await owner.call("list_manual_wishes")).rows[0].quantity, 2);
    assert.equal((await other.call("list_manual_wishes")).rows.length, 0);
    const add = {
      requestId: randomUUID(),
      cardId: card.id,
      locationId: ids[0],
      quantity: 4,
    };
    const added = await owner.call("add_inventory_copies", add);
    assert.equal((await owner.call("add_inventory_copies", add)).replay, true);
    await assert.rejects(
      owner.call("add_inventory_copies", { ...add, quantity: 5 }),
    );
    assert.equal((await owner.call("search_inventory")).totalCopies, 4);
    assert.equal((await other.call("search_inventory")).totalCopies, 0);
    assert.equal(
      (await other.call("search_inventory", { scope: "public", cardName: tag }))
        .totalCopies,
      0,
    );
    await assert.rejects(
      other.call("add_inventory_copies", { ...add, requestId: randomUUID() }),
    );
    assert.equal(
      (await owner.call("get_collection_value")).missingPriceCopies,
      4,
    );
    const locations = await owner.call("find_storage_space", {
      onlyWithSpace: false,
    });
    assert.equal(
      locations.rows.find((location: { id: string }) => location.id === ids[0])
        .quantity,
      4,
    );
    const destination = await owner.call("create_location", {
      name: "Second fixture box",
    });
    await owner.call("move_inventory_copies", {
      inventoryItemId: added.inventoryItemId,
      sourceQuantity: 4,
      sourceLocationId: ids[0],
      sourceSection: null,
      destinationLocationId: destination.id,
      quantity: 1,
    });
    assert.equal((await owner.call("search_inventory")).totalCopies, 4);
    const firstStack = await owner.call("search_inventory", {
      limit: 1,
      exactName: true,
      cardName: tag,
    });
    const secondStack = await owner.call("search_inventory", {
      limit: 1,
      exactName: true,
      cardName: tag,
      afterId: firstStack.nextAfterId,
    });
    assert.equal(firstStack.totalCopies, 4);
    assert.equal(secondStack.nextAfterId, null);
    assert.notEqual(firstStack.rows[0].id, secondStack.rows[0].id);
    const grouping = { groupBy: ["section", "printing"], setCode: "TST", typeLine: "land", limit: 1 };
    const summary = await reader.call("summarize_inventory", grouping);
    assert.equal(summary.totalCopies, 4);
    assert.equal(summary.totalStacks, 2);
    assert.equal(summary.rows[0].copies, 3);
    assert.equal(summary.locations[0].id, ids[0]);
    assert.equal(summary.printings[0].id, card.id);
    const lastGroup = await reader.call("summarize_inventory", { ...grouping, offset: summary.nextOffset });
    assert.equal(lastGroup.rows[0].copies, 1);
    assert.equal(lastGroup.locations[0].id, destination.id);
    assert.equal(lastGroup.nextOffset, null);
    assert.equal((await reader.call("search_inventory", { setCode: "no-match" })).totalCopies, 0);
    assert.equal((await other.call("summarize_inventory", { ...grouping, ownerPlayerId: ids[0] })).totalCopies, 0);
    assert.equal((await other.call("summarize_inventory", { ...grouping, scope: "public", ownerPlayerId: ids[0] })).rows.length, 0);
    await assert.rejects(old.call("summarize_inventory", grouping), /authorized/);
    const target = await db.inventoryItem.findFirstOrThrow({
      where: { currentOwnerId: ids[0], locationId: destination.id },
    });
    const change = {
      kind: "delete_stack",
      inventoryItemId: target.id,
      reason: "disposable connector fixture",
    };
    await assert.rejects(other.call("preview_member_change", { change }));
    const first = await owner.call("preview_member_change", { change });
    const realNow = Date.now;
    try {
      Date.now = () => realNow() + 11 * 60_000;
      await assert.rejects(
        owner.call("confirm_member_change", {
          confirmationToken: first.confirmationToken,
        }),
        /expired/,
      );
    } finally {
      Date.now = realNow;
    }

    assert.equal(first.summary.stack.quantity, 1);
    await assert.rejects(
      other.call("confirm_member_change", {
        confirmationToken: first.confirmationToken,
      }),
    );
    await db.inventoryItem.update({
      where: { id: target.id },
      data: { quantity: 2 },
    });
    await assert.rejects(
      owner.call("confirm_member_change", {
        confirmationToken: first.confirmationToken,
      }),
      /changed/,
    );
    assert.equal(
      (await db.inventoryItem.findUniqueOrThrow({ where: { id: target.id } }))
        .quantity,
      2,
    );
    const fresh = await owner.call("preview_member_change", { change });
    const confirmed = { confirmationToken: fresh.confirmationToken };
    assert.equal(
      (await owner.call("confirm_member_change", confirmed)).replay,
      false,
    );
    assert.equal(
      (await owner.call("confirm_member_change", confirmed)).replay,
      true,
    );
    const apply = async (
      who: typeof owner,
      change: Record<string, unknown>,
    ) => {
      const preview = await who.call("preview_member_change", { change });
      assert.ok(preview.summary);
      return (
        await who.call("confirm_member_change", {
          confirmationToken: preview.confirmationToken,
        })
      ).result;
    };
    const deck = await owner.call("create_deck", { name: "Fixture deck" });
    const row = await owner.call("add_deck_printing", {
      deckId: deck.id,
      cardId: card.id,
      quantity: 1,
      expectedQuantity: 0,
    });
    const deckQuery = { deckId: deck.id, includeCardDetails: true };
    assert.equal((await reader.call("list_deck_cards", deckQuery)).rows[0].card.typeLine, "Land");
    assert.equal((await reader.call("list_deck_cards", { deckId: deck.id })).rows[0].card, undefined);
    assert.equal((await other.call("list_deck_cards", deckQuery)).rows.length, 0);
    const second = await owner.call("create_deck", { name: "Second deck" });
    const context = (deckId: string) => reader.call("get_deck_label_context", { deckId });
    await db.commanderBracketRuleSet.create({ data: {
      id: tag, name: "Fixture bracket rules", version: tag, isActive: true, rulesJson: { fixture: true },
      gameChangers: { create: { cardName: card.name } },
    } });
    const firstContext = await context(deck.id), secondContext = await context(second.id);
    assert.equal(firstContext.bracketRules.version, tag);
    assert.deepEqual(firstContext.gameChangers.map((card: { cardName: string }) => card.cardName), [tag]);
    assert.equal(secondContext.gameChangers.length, 0);
    assert.equal(firstContext.decklistRows, 1);
    await assert.rejects(other.call("get_deck_label_context", { deckId: deck.id }));
    const organize = { kind: "organize_decks", decks: [
      { deckId: deck.id, sourceRevision: firstContext.sourceRevision, bracket: 2, addTags: ["Playgroup"], reason: "Member classification" },
      { deckId: second.id, sourceRevision: secondContext.sourceRevision, addTags: ["playgroup"], reason: "Same group" },
    ] };
    await assert.rejects(reader.call("preview_member_change", { change: organize }));
    await assert.rejects(other.call("preview_member_change", { change: organize }));
    const preview = await owner.call("preview_member_change", { change: organize });
    assert.equal((await context(deck.id)).bracket, null);
    assert.equal(preview.summary.decks[0].after.bracket, 2);
    const confirmation = { confirmationToken: preview.confirmationToken };
    const { result } = await owner.call("confirm_member_change", confirmation);
    assert.deepEqual(result.decks.map((d: { tags: string[] }) => d.tags), [["Playgroup"], ["Playgroup"]]);
    assert.equal((await context(deck.id)).bracket, 2);
    assert.equal((await owner.call("confirm_member_change", confirmation)).replay, true);
    const currentDeck = await context(deck.id), secondFresh = await context(second.id);
    const staleBatch = await owner.call("preview_member_change", { change: { ...organize, decks: [
      { ...organize.decks[0], sourceRevision: currentDeck.sourceRevision, bracket: 3 },
      { deckId: second.id, sourceRevision: secondFresh.sourceRevision, removeTags: ["Playgroup"], reason: "Remove label" },
    ] } });
    await owner.call("add_deck_printing", { deckId: second.id, cardId: card.id, quantity: 1, expectedQuantity: 0 });
    await assert.rejects(owner.call("confirm_member_change", { confirmationToken: staleBatch.confirmationToken }), /changed/);
    assert.equal((await context(deck.id)).bracket, 2);
    assert.deepEqual((await context(second.id)).tags, ["Playgroup"]);
    await apply(owner, {
      kind: "commit_to_deck",
      inventoryItemId: added.inventoryItemId,
      deckCardId: row.id,
      quantity: 1,
    });
    await assert.rejects(
      other.call("preview_member_change", {
        change: {
          kind: "wish_from_member",
          inventoryItemId: added.inventoryItemId,
          quantity: 2,
        },
      }),
    );
    await db.inventoryLocation.update({
      where: { id: ids[0] },
      data: { visibility: "PUBLIC" },
    });
    await apply(other, {
      kind: "wish_from_member",
      inventoryItemId: added.inventoryItemId,
      quantity: 1,
    });
    assert.equal(
      (await other.call("get_trade_wishlist_context", { cardName: tag }))
        .rows[0].requested,
      1,
    );
    await assert.rejects(
      owner.call("preview_member_change", {
        change: {
          kind: "commit_to_deck",
          inventoryItemId: added.inventoryItemId,
          deckCardId: row.id,
          quantity: 1,
        },
      }),
      /does not need/,
    );
    const proposal = {
      kind: "propose_trade",
      receiverPlayerId: ids[1],
      offeredLines: [{ inventoryItemId: added.inventoryItemId, quantity: 1 }],
      requestedLines: [],
    };
    const trade = await apply(owner, proposal);
    assert.equal(
      (await other.call("get_trade", { tradeId: trade.id })).lines[0].printing
        .name,
      tag,
    );
    await assert.rejects(
      owner.call("preview_member_change", {
        change: {
          kind: "respond_to_trade",
          tradeId: trade.id,
          decision: "accept",
        },
      }),
    );
    await apply(other, {
      kind: "respond_to_trade",
      tradeId: trade.id,
      decision: "accept",
    });
    assert.equal(
      (await owner.call("get_trade", { tradeId: trade.id })).status,
      "ACCEPTED_PENDING_EXCHANGE",
    );
    const gift = await owner.call("prepare_card_handoff", {
      inventoryItemIds: [added.inventoryItemId],
    });
    const handoff = {
      requestId: gift.requestId,
      inventoryItemId: added.inventoryItemId,
      expectedStamp: gift.lots[0].stamp,
      quantity: 1,
      kind: "GIFT",
      recipient: { type: "ARCHIVE", playerId: ids[1] },
    };
    await apply(owner, { kind: "give_cards", handoff });
    const ownedWarning = "You already own 1 copy of this printing.";
    const wishPreview = await other.call("preview_member_change", {
      change: { kind: "wish_from_member", inventoryItemId: added.inventoryItemId, quantity: 2 },
    });
    assert.equal(wishPreview.summary.ownershipWarning, ownedWarning);
    await other.call("confirm_member_change", { confirmationToken: wishPreview.confirmationToken });
    const wishContext = await other.call("get_trade_wishlist_context", { cardName: tag });
    assert.equal(wishContext.rows[0].ownershipWarning, ownedWarning);

    assert.equal((await other.call("search_inventory")).totalCopies, 1);
    const exchange = {
      kind: "confirm_physical_exchange",
      tradeId: trade.id,
      cardsChangedHands: true,
    };
    assert.equal(
      (await apply(owner, { ...exchange, destinationLocationId: ids[0] }))
        .status,
      "PARTIALLY_COMMITTED",
    );
    assert.equal(
      (await apply(other, { ...exchange, destinationLocationId: ids[1] }))
        .status,
      "COMPLETED",
    );
    assert.equal((await other.call("search_inventory")).totalCopies, 2);
    await revokeConnectorToken(db, owner.token);
    await assert.rejects(owner.call("search_inventory"), /authorized/);
    console.log(
      "Member MCP passed scoped OAuth, discovery, private reads, write opt-in, inventory add and move, wishlist edits, deck commitments, trade proposal, acceptance, physical exchange, gifts, preview freshness, replay and revocation.",
    );
  } finally {
    for (const c of connections) await c.close();
    await db.commanderBracketRuleSet.deleteMany({ where: { id: tag } });
    await db.cardHandoff.deleteMany({ where: { actorUserId: { in: ids } } });
    await db.trade.deleteMany({ where: { proposerPlayerId: { in: ids } } });
    await db.deck.deleteMany({ where: { ownerUserId: { in: ids } } });
    await db.inventoryAuditLog.deleteMany({
      where: { changedByUserId: { in: ids } },
    });
    await db.inventoryItem.deleteMany({
      where: { currentOwnerId: { in: ids } },
    });
    await db.inventoryLocation.deleteMany({
      where: { ownerPlayerId: { in: ids } },
    });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await db.player.deleteMany({ where: { id: { in: ids } } });
    await db.card.delete({ where: { id: card.id } });
  }
}
