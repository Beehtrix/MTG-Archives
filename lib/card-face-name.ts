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
  faces?: unknown,
) {
  const canonical = normalizeCardName(canonicalName);
  const requested = normalizeCardName(requestedName);
  if (!requested) return false;
  if (canonical === requested || canonical.split(" // ").includes(requested)) return true;
  return Array.isArray(faces) && faces.some(
    face => typeof face?.name === "string" && normalizeCardName(face.name) === requested,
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
