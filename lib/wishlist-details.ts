const fields = ["priority", "notes", "desiredFinish", "desiredCondition", "desiredLanguage"] as const;

export function wishlistDetails(fd: FormData, operation: "add" | "edit") {
  const changes: Partial<Record<(typeof fields)[number], string | null>> = {};
  for (const field of fields) {
    const submitted = fd.get(field);
    if (typeof submitted !== "string") continue;
    const value = submitted.trim();
    // Empty Search fields are defaults. An empty Edit field is an explicit clear.
    if (value || operation === "edit") changes[field] = value || null;
  }
  return changes;
}
