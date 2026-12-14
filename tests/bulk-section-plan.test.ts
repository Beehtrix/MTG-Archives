import assert from "node:assert/strict";
import test from "node:test";
import { chooseBulkSections, type SectionDemand } from "../lib/bulk-section-plan";

function plan(demands: SectionDemand[], pinned = new Set<string>()) {
  const baseline = new Set(pinned);
  for (const { needed, supply } of demands) {
    let remaining = needed;
    for (const [section, count] of [...supply].sort(([a], [b]) => b.localeCompare(a))) {
      if (remaining <= 0) break;
      baseline.add(section);
      remaining -= count;
    }
  }
  return chooseBulkSections(demands, pinned, baseline, (a, b) => b.localeCompare(a));
}

test("30 pulls use two 15-copy sections even when one section can supply 20", () => {
  const demands = ["BZ", "BZ", "BD", "CZ", "CZ", "CE"].map(sections => ({
    needed: 5,
    supply: new Map([...sections].map(section => [section, 5])),
  }));
  assert.deepEqual(plan(demands), { chosen: new Set(["B", "C"]), optimal: true });
});

test("small plans match exhaustive search with pins, partial stacks and unavailable copies", () => {
  let seed = 918;
  const random = (max: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 2 ** 32 * max);
  };
  const sections = [..."ABCDEF"];
  for (let run = 0; run < 250; run++) {
    const demands = Array.from({ length: 1 + random(6) }, () => {
      const supply = new Map<string, number>();
      for (const section of sections) {
        const count = random(5);
        if (count) supply.set(section, count);
      }
      return { needed: random(14), supply };
    });
    const pinned = new Set(sections.filter(() => random(8) === 0));
    const feasible = (set: Set<string>) => [...pinned].every(id => set.has(id)) &&
      demands.every(({ needed, supply }) => {
        let total = 0, available = 0;
        for (const [id, count] of supply) {
          total += count;
          if (set.has(id)) available += count;
        }
        return available >= Math.min(total, needed);
      });
    let minimum = sections.length;
    for (let mask = 0; mask < 2 ** sections.length; mask++) {
      const set = new Set(sections.filter((_, i) => mask & (1 << i)));
      if (set.size < minimum && feasible(set)) minimum = set.size;
    }
    const result = plan(demands, pinned);
    assert.ok(result.optimal && feasible(result.chosen));
    assert.equal(result.chosen.size, minimum);
  }
});

test("equal choices favor higher boxes regardless of input order", () => {
  const demand = { needed: 2, supply: new Map([["A", 2], ["Z", 2]]) };
  assert.deepEqual(plan([demand]).chosen, new Set(["Z"]));
  assert.deepEqual(plan([{ ...demand, supply: new Map([...demand.supply].reverse()) }]).chosen, new Set(["Z"]));
});
