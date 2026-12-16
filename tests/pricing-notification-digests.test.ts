import assert from "node:assert/strict";
import { test } from "node:test";
import {
  dailyPricingMovementSql,
  pendingPricingImportDaysSql,
  pricingRetractionSql,
  priorUtcDay,
} from "../lib/pricing-notification-digests";

import { readPriceAlertForm, priceAlertView } from "../lib/pricing-alert-preferences";

test("Price alert forms reject invalid thresholds and accept both endpoints", () => {
  const form = new FormData();
  for (const [key, value] of Object.entries(priceAlertView(null))) form.set(key, String(value));
  for (const [field, maximum] of [["minAbsolute", 100_000], ["minPercent", 10_000], ["minPriorPrice", 100_000]] as const) {
    for (const value of ["", "-1", "0.001", "invalid", "Infinity", String(maximum + 0.01)]) {
      form.set(field, value);
      assert.equal(readPriceAlertForm(form).success, false, field + " " + value);
    }
    for (const value of [0, 0.01, 1.15, maximum]) {
      form.set(field, String(value));
      const result = readPriceAlertForm(form);
      assert.ok(result.success);
      assert.equal(result.data[field], value);
    }
  }
});

test("Pricing digest uses the previous UTC observation day at date boundaries", () => {
  assert.equal(priorUtcDay(new Date("2026-01-01T02:00:00Z")), "2025-12-31");
  assert.equal(priorUtcDay(new Date("2026-03-01T23:59:59Z")), "2026-02-28");
});

test("Pricing digest recovery scans only enabled, unprocessed import days in a bounded window", () => {
  const sql = pendingPricingImportDaysSql({
    enabledAt: new Date("2026-09-20T15:00:00Z"),
    lastProcessedImportDate: new Date("2026-09-21T00:00:00Z"),
    latestImportDate: "2026-09-24",
    provider: "tcgplayer",
    finish: "normal",
    priceType: "retail",
    currency: "USD",
  });
  assert.match(sql, /created_at >= '2026-09-20T15:00:00.000Z'/);
  assert.match(sql, /\(created_at AT TIME ZONE 'UTC'\)::date > '2026-09-21'::date/);
  assert.match(sql, /created_at < '2026-09-25T00:00:00.000Z'/);
  assert.match(sql, /observed_date BETWEEN \(created_at AT TIME ZONE 'UTC'\)::date - INTERVAL '90 days'/);
  assert.match(sql, /LIMIT 4/);
  const bounded = pendingPricingImportDaysSql({
    enabledAt: new Date("2020-01-01T00:00:00Z"),
    lastProcessedImportDate: null,
    latestImportDate: "2026-09-24",
    provider: "tcgplayer",
    finish: "normal",
    priceType: "retail",
    currency: "USD",
  });
  assert.doesNotMatch(bounded, /2020-01-01/);
  const sameDay = pendingPricingImportDaysSql({
    enabledAt: new Date("2026-09-20T15:00:00Z"),
    lastProcessedImportDate: new Date("2026-09-24T00:00:00Z"),
    latestImportDate: "2026-09-24",
    provider: "tcgplayer",
    finish: "normal",
    priceType: "retail",
    currency: "USD",
  });
  assert.match(sameDay, /\(created_at AT TIME ZONE 'UTC'\)::date >= '2026-09-24'::date/);
});

test("Pricing retraction query only revisits previously alerted exact observations corrected on the import day", () => {
  const sql = pricingRetractionSql({
    alerted: [{ mtgjsonUuid: "printing-1", currentObservedDate: "2026-09-22", currentPrice: 13 }],
    importedDate: "2026-09-23",
    provider: "tcgplayer",
    finish: "normal",
    priceType: "retail",
    currency: "USD",
  });
  assert.ok(sql);
  assert.match(sql, /\('printing-1', '2026-09-22'::date, 13::numeric\)/);
  assert.match(sql, /d\.source_revision_count > 0 AND d\.price <> a\.alerted_price/);
  assert.match(sql, /d\.created_at >= '2026-09-23T00:00:00.000Z'/);
  assert.match(sql, /d\.created_at < '2026-09-24T00:00:00.000Z'/);
  assert.equal(pricingRetractionSql({
    alerted: [], importedDate: "2026-09-23", provider: "tcgplayer", finish: "normal", priceType: "retail", currency: "USD",
  }), null);
});

test("Pricing digest query scopes exact owned printings, source and per-card thresholds", () => {
  const sql = dailyPricingMovementSql({
    owned: [
      { mtgjsonUuid: "owned-1", quantity: 3 },
      { mtgjsonUuid: "empty", quantity: 0 },
    ],
    observedDate: "2026-09-23",
    enabledAt: new Date("2026-09-22T02:00:00Z"),
    provider: "tcgplayer",
    finish: "foil",
    priceType: "retail",
    currency: "USD",
    thresholdMode: "either",
    minAbsolute: 2,
    minPercent: 25,
    minPriorPrice: 1,
  });
  assert.ok(sql);
  assert.match(sql, /\('owned-1', 3::int\)/);
  assert.doesNotMatch(sql, /empty/);
  assert.match(sql, /d\.provider = 'tcgplayer'/);
  assert.match(sql, /d\.finish = 'foil'/);
  assert.match(sql, /d\.price_type = 'retail'/);
  assert.match(sql, /d\.currency = 'USD'/);
  assert.match(sql, /d\.created_at >= '2026-09-23T00:00:00.000Z'::timestamptz/);
  assert.match(sql, /d\.created_at < '2026-09-24T00:00:00.000Z'::timestamptz/);
  assert.match(sql, /ABS\("absoluteChange"\) >= 2 OR/);
  assert.match(sql, /"startPrice" >= 1 AND ABS\("percentChange"\) >= 25/);
  assert.match(sql, /p\.observed_date < d\.observed_date/);
  assert.match(sql, /d\.source_revision_count > 0/);
  assert.match(sql, /'2026-09-23'::date - INTERVAL '90 days'/);
  assert.match(sql, /COUNT\(\*\) OVER\(\)::int/);
});

test("Pricing digest does not query without owned matches", () => {
  const sql = dailyPricingMovementSql({
    owned: [],
    observedDate: "2026-09-23",
    enabledAt: new Date("2026-09-22T02:00:00Z"),
    provider: "tcgplayer",
    finish: "normal",
    priceType: "retail",
    currency: "USD",
    thresholdMode: "absolute",
    minAbsolute: 2,
    minPercent: 25,
    minPriorPrice: 1,
  });
  assert.equal(sql, null);
});
