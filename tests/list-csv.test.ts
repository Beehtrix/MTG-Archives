import assert from "node:assert/strict";
import test from "node:test";
import Papa from "papaparse";
import { buildCsv, csvDownload } from "../lib/list-csv";
import { wishlistCsv } from "../lib/wishlist-csv";

test("CSV quotes separators, line breaks and quotes while preserving numbers and literal text", () => {
  const csv = buildCsv(
    ["Field", "Value"],
    [
      ["One, two", 'Row "A"\nRow B'],
      ["=label", -4],
      ["\tlabel", "@label"],
      ["  +label", "-label"],
      [null, 0],
    ],
  );
  const parsed = Papa.parse<string[]>(csv, { skipEmptyLines: true });
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.data, [
    ["Field", "Value"],
    ["One, two", 'Row "A"\nRow B'],
    ["'=label", "-4"],
    ["'\tlabel", "'@label"],
    ["'  +label", "'-label"],
    ["", "0"],
  ]);
});

test("empty exports have headers and private attachment responses", async () => {
  const res = csvDownload("wishlist.csv", wishlistCsv([]));
  assert.equal(res.headers.get("Cache-Control"), "private, no-store");
  assert.match(
    res.headers.get("Content-Disposition") ?? "",
    /attachment; filename="wishlist.csv"/,
  );
  assert.deepEqual(
    Papa.parse(await res.text(), { skipEmptyLines: true }).data,
    [
      [
        "Card",
        "Set",
        "Collector number",
        "Manual quantity",
        "Deck need",
        "Ready",
        "Missing",
      ],
    ],
  );
});
