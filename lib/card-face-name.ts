export function normalizeCardName(name: string) {
  return name
    .trim()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/\s*\/\/\s*/g, " // ")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

export function matchesCardOrFaceName(
  canonicalName: string,
  requestedName: string,
) {
  const canonical = normalizeCardName(canonicalName);
  const requested = normalizeCardName(requestedName);
  return (
    Boolean(requested) &&
    (canonical === requested || canonical.split(" // ").includes(requested))
  );
}

export function cardOrFaceNameWhere(name: string) {
  const normalized = normalizeCardName(name);
  return {
    OR: [
      { name: { equals: normalized, mode: "insensitive" as const } },
      {
        name: { startsWith: `${normalized} // `, mode: "insensitive" as const },
      },
      { name: { endsWith: ` // ${normalized}`, mode: "insensitive" as const } },
      {
        name: {
          contains: ` // ${normalized} // `,
          mode: "insensitive" as const,
        },
      },
    ],
  };
}
