export type SectionDemand = { needed: number; supply: Map<string, number> };

type Constraint = { spare: number; minimumSections: number; sections: Section[] };
type Section = { id: string; gain: number; links: { constraint: Constraint; copies: number }[] };

// A section can be omitted only when every printing/finish/language that it
// contains still has enough eligible copies elsewhere.
export function chooseBulkSections(
  demands: SectionDemand[], pinned: Set<string>, highestBoxPlan: Set<string>,
  comparePreferred: (a: string, b: string) => number,
) {
  const chosen = new Set(pinned);
  for (const { needed, supply } of demands) {
    const total = [...supply.values()].reduce((sum, count) => sum + count, 0);
    const spare = Math.max(0, total - needed);
    for (const [id, count] of supply) if (count > spare) chosen.add(id);
  }

  const sections = new Map<string, Section>();
  for (const { needed, supply } of demands) {
    let remaining = needed, total = 0;
    for (const [id, count] of supply) {
      if (chosen.has(id)) remaining -= count;
      else total += count;
    }
    if (remaining <= 0) continue;
    // Even without the other printings, this many sections are needed to
    // meet this printing's demand. It also proves single-printing solutions.
    const capacities = [...supply].filter(([id]) => !chosen.has(id)).map(([, count]) => count);
    capacities.sort((a, b) => b - a);
    let copiesNeeded = remaining, minimumSections = 0;
    for (const capacity of capacities) {
      minimumSections++;
      copiesNeeded -= capacity;
      if (copiesNeeded <= 0) break;
    }
    const constraint: Constraint = { spare: Math.max(0, total - remaining), minimumSections, sections: [] };
    for (const [id, copies] of supply) {
      if (chosen.has(id)) continue;
      const section = sections.get(id) ?? { id, gain: 0, links: [] };
      section.gain += Math.min(remaining, copies);
      section.links.push({ constraint, copies });
      constraint.sections.push(section);
      sections.set(id, section);
    }
  }

  // Independent sets of sections can be optimized separately. A collection
  // with thousands of unrelated boxes need not create one huge search.
  const seen = new Set<Section>(), visited = new Set<Constraint>();
  let optimal = true, budget = 500_000;
  for (const root of [...sections.values()].sort((a, b) => comparePreferred(a.id, b.id))) {
    if (seen.has(root)) continue;
    const component = [root];
    let lowerBound = 1;
    seen.add(root);
    for (const section of component) {
      for (const { constraint } of section.links) {
        if (visited.has(constraint)) continue;
        visited.add(constraint);
        lowerBound = Math.max(lowerBound, constraint.minimumSections);
        for (const neighbor of constraint.sections) {
          if (!seen.has(neighbor)) { seen.add(neighbor); component.push(neighbor); }
        }
      }
    }
    component.sort((a, b) => a.gain - b.gain || comparePreferred(b.id, a.id));
    const removable = (s: Section) => s.links.every(({ constraint, copies }) => copies <= constraint.spare);
    const adjust = (s: Section, sign: number) => {
      for (const { constraint, copies } of s.links) constraint.spare += sign * copies;
    };
    const omitted = new Set<Section>();
    for (const section of component) {
      if (removable(section)) { omitted.add(section); adjust(section, -1); }
    }
    let best = new Set(omitted);
    for (const section of omitted) adjust(section, 1);
    omitted.clear();
    const legacy = component.filter(s => !highestBoxPlan.has(s.id));
    if (legacy.length > best.size) best = new Set(legacy);

    // Keep a feasible plan even for unusually interconnected collections.
    // Bound exact search by edge visits, independently of request timing.
    function search(index: number) {
      if (best.size === component.length - lowerBound || omitted.size + component.length - index <= best.size) return;
      if (index === component.length) { best = new Set(omitted); return; }
      const section = component[index];
      budget -= section.links.length + 1;
      if (budget < 0) { optimal = false; return; }
      if (removable(section)) {
        omitted.add(section); adjust(section, -1);
        search(index + 1);
        omitted.delete(section); adjust(section, 1);
      }
      search(index + 1);
    }
    if (best.size < component.length - lowerBound) {
      if (component.length <= 64) search(0);
      else optimal = false;
    }
    for (const section of component) if (!best.has(section)) chosen.add(section.id);
  }
  return { chosen, optimal };
}
