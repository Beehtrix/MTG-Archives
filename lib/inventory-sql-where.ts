import { Prisma } from "@prisma/client";

// Translate only predicates produced by the Inventory readers. An unrecognized
// relation, field or operator sends the entire request through its Prisma path.
const columns = {
  item: { id: "i.id", quantity: "i.quantity", cardId: 'i."cardId"', currentOwnerId: 'i."currentOwnerId"',
    locationId: 'i."locationId"', locationSection: 'i."locationSection"', locationSectionKey: 'i."locationSectionKey"', foilStatus: 'i."foilStatus"::text',
    sourceType: 'i."sourceType"::text', language: "i.language", condition: "i.condition" },
  card: { id: "c.id", name: "c.name", searchName: 'c."searchName"', setCode: 'c."setCode"', collectorNumber: 'c."collectorNumber"',
    typeLine: 'c."typeLine"', oracleText: 'c."oracleText"', setName: 'c."setName"', rarity: "c.rarity", manaValue: 'c."manaValue"' },
  text: { field: "qt.field", value: "qt.value" },
  location: { id: "l.id", ownerPlayerId: 'l."ownerPlayerId"', name: "l.name", normalizedName: 'l."normalizedName"',
    type: "l.type", kind: "l.kind::text", active: "l.active", visibility: "l.visibility::text" },
  player: { id: 'i."currentOwnerId"' },
  deck: { id: "d.id" },
  deckOwner: { id: "du.id", deckDefaultVisibility: 'du."deckDefaultVisibility"::text' },
  user: { isActive: 'u."isActive"', playerId: 'u."playerId"', publicDisplayName: 'u."publicDisplayName"',
    inventoryDefaultVisibility: 'u."inventoryDefaultVisibility"::text' },
};
type Entity = keyof typeof columns;
type Fragment = Prisma.Sql | null;
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const scalar = (v: unknown): v is string | number | boolean => ["string", "number", "boolean"].includes(typeof v);

function combine(parts: Fragment[], join: " AND " | " OR "): Fragment {
  if (parts.some(part => part === null)) return null;
  if (!parts.length) return join === " AND " ? Prisma.sql`TRUE` : Prisma.sql`FALSE`;
  return Prisma.sql`(${Prisma.join(parts as Prisma.Sql[], join)})`;
}

function compare(column: Prisma.Sql, value: unknown): Fragment {
  if (value === null) return Prisma.sql`${column} IS NULL`;
  if (scalar(value)) return Prisma.sql`${column} = ${value}`;
  if (!object(value)) return null;
  const ops = Object.entries(value).filter(([key, arg]) => arg !== undefined && key !== "mode");
  if (!ops.length || (value.mode !== undefined && value.mode !== "insensitive")) return null;
  return combine(ops.map(([key, arg]) => {
    if (key === "contains" && typeof arg === "string") {
      return Prisma.sql`${column} ${value.mode ? Prisma.sql`ILIKE` : Prisma.sql`LIKE`} ${"%" + arg + "%"}`;
    }
    if (key === "equals" && value.mode && typeof arg === "string") return Prisma.sql`${column} ILIKE ${arg}`;
    if (value.mode) return null;
    if (key === "equals" && scalar(arg)) return Prisma.sql`${column} = ${arg}`;
    if (key === "not" && arg === null) return Prisma.sql`${column} IS NOT NULL`;
    if (key === "not" && scalar(arg)) return Prisma.sql`${column} <> ${arg}`;
    if (key === "in" && Array.isArray(arg) && arg.length <= 1000 && arg.every(scalar)) {
      return arg.length ? Prisma.sql`${column} IN (${Prisma.join(arg)})` : Prisma.sql`FALSE`;
    }
    if (typeof arg === "number") {
      if (key === "gt") return Prisma.sql`${column} > ${arg}`;
      if (key === "lt") return Prisma.sql`${column} < ${arg}`;
      if (key === "gte") return Prisma.sql`${column} >= ${arg}`;
      if (key === "lte") return Prisma.sql`${column} <= ${arg}`;
    }
    return null;
  }), " AND ");
}

export function inventorySqlWhere(where: unknown, entity: Entity = "item"): Fragment {
  if (!object(where)) return null;
  const clauses = Object.entries(where).filter(([, value]) => value !== undefined).map(([key, value]) => {
    if (key === "AND" || key === "OR") {
      const terms = Array.isArray(value) ? value : [value];
      return combine(terms.map(term => inventorySqlWhere(term, entity)), key === "AND" ? " AND " : " OR ");
    }
    if ((entity === "text" || entity === "card") && key === "NOT" && object(value)) {
      const inner = inventorySqlWhere(value, entity);
      return inner && Prisma.sql`NOT (${inner})`;
    }
    if (entity === "card" && key === "queryTexts" && object(value) && Object.keys(value).length === 1) {
      const operation = Object.keys(value)[0];
      if (operation !== "some" && operation !== "none") return null;
      const match = inventorySqlWhere(value[operation], "text");
      if (!match) return null;
      const ids = Prisma.sql`SELECT qt."cardId" FROM "CardQueryText" qt WHERE ${match}`;
      return operation === "some" ? Prisma.sql`c.id IN (${ids})` : Prisma.sql`c.id NOT IN (${ids})`;
    }
    if (Object.hasOwn(columns[entity], key)) {
      // Every identifier here is a source constant from the column map.
      return compare(Prisma.raw((columns[entity] as Record<string, string>)[key]), value);
    }
    if (entity === "item" && key === "card") return inventorySqlWhere(value, "card");
    if (entity === "item" && key === "currentOwner") return inventorySqlWhere(value, "player");
    if (entity === "item" && key === "location") return combine([Prisma.sql`l.id IS NOT NULL`, inventorySqlWhere(value, "location")], " AND ");
    if (entity === "location" && key === "deck") return combine([Prisma.sql`d.id IS NOT NULL`, inventorySqlWhere(value, "deck")], " AND ");
    if (entity === "deck" && key === "ownerUser") return inventorySqlWhere(value, "deckOwner");
    if (entity === "player" && key === "users" && object(value) && Object.keys(value).length === 1 && object(value.some)) {
      const members = inventorySqlWhere(value.some, "user");
      return members && Prisma.sql`i."currentOwnerId" IN (SELECT u."playerId" FROM "User" u WHERE ${members})`;
    }
    return null;
  });
  return combine(clauses, " AND ");
}
