import test from "node:test";
import assert from "node:assert/strict";
import { formatMoney } from "../lib/format-money";

test("prices share cents, grouping, sign placement and currency codes", () => {
  assert.equal(formatMoney(1234.565), "$1,234.57");
  assert.equal(formatMoney(-12.3), "-$12.30");
  assert.equal(formatMoney(0), "$0.00");
  assert.equal(formatMoney(-0.001), "$0.00");
  assert.equal(formatMoney(-12.345, " cad "), "-CAD 12.35");
  assert.equal(formatMoney(1.25, "TIX"), "TIX 1.25");
});

test("unavailable prices stay distinct from a known zero price", () => {
  for (const value of [undefined, null, NaN, Infinity]) {
    assert.equal(formatMoney(value), "\u2014");
  }
});
