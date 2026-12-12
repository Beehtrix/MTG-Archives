/** Names come from the active owner projection and are already distinct and sorted. */
export function matchingCardNames(names: readonly string[], input: string) {
  const term = input.trim().toLowerCase();
  const options: { value: string; label: string }[] = [];
  if (!term) return options;
  for (const name of names) {
    if (!name.toLowerCase().includes(term)) continue;
    options.push({ value: name, label: name });
    if (options.length === 12) break;
  }
  return options;
}
