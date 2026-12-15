import { FoilStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { buildPublicInventoryWhere } from "./public-collection";

const id = z.string().min(1).max(200);
const text = z.string().trim().min(1).max(120);
export const inventoryQuery = z.object({
  scope: z.enum(["mine", "public"]).default("mine"),
  cardName: text.optional(),
  exactName: z.boolean().default(false),
  ownerPlayerId: id.optional(),
  cardId: id.optional(),
  locationId: id.optional(),
  section: z.string().max(100).optional(),
  setCode: z.string().trim().min(1).max(12).optional(),
  typeLine: text.optional(),
  finish: z.nativeEnum(FoilStatus).optional(),
  condition: text.optional(),
  language: text.optional(),
});

export function inventoryQueryWhere(input: z.infer<typeof inventoryQuery>, personalOwnerId?: string): Prisma.InventoryItemWhereInput {
  if (input.scope === "mine" && !personalOwnerId) throw new Error("A linked player is required.");
  return {
    AND: [
      input.scope === "public" ? buildPublicInventoryWhere({}) : { currentOwnerId: personalOwnerId },
      {
        quantity: { gt: 0 },
        currentOwnerId: input.ownerPlayerId,
        cardId: input.cardId,
        locationId: input.locationId,
        locationSection: input.section,
        foilStatus: input.finish,
        condition: input.condition ? { equals: input.condition, mode: "insensitive" } : undefined,
        language: input.language ? { equals: input.language, mode: "insensitive" } : undefined,
        card: {
          name: { ...(input.exactName ? { equals: input.cardName } : { contains: input.cardName }), mode: "insensitive" },
          setCode: { equals: input.setCode, mode: "insensitive" },
          typeLine: { contains: input.typeLine, mode: "insensitive" },
        },
      },
    ],
  };
}

const dimensions = {
  printing: "cardId", location: "locationId", section: "locationSection",
  finish: "foilStatus", condition: "condition", language: "language",
} as const;

export const summaryInput = inventoryQuery.extend({
  groupBy: z.array(z.enum(["printing", "location", "section", "finish", "condition", "language"])).min(1).max(6),
  offset: z.number().int().min(0).max(2_147_483_647).default(0),
  limit: z.number().int().min(1).max(100).default(30),
});

export async function summarizeInventory(tx: Prisma.TransactionClient, input: z.infer<typeof summaryInput>, personalOwnerId?: string) {
  const where = inventoryQueryWhere(input, personalOwnerId);
  const fields = new Set(input.groupBy.map(key => dimensions[key]));
  // The same section label in two boxes represents two physical locations.
  if (fields.has("locationSection")) fields.add("locationId");
  const by = [...fields];
  type GroupField = (typeof by)[number];
  const tieBreakers: Partial<Record<GroupField, "asc">>[] = by.map(field => ({ [field]: "asc" }));
  const [totals, groups] = await Promise.all([
    tx.inventoryItem.aggregate({ where, _sum: { quantity: true }, _count: true }),
    tx.inventoryItem.groupBy({
      where, by, _sum: { quantity: true }, _count: { _all: true },
      orderBy: [{ _sum: { quantity: "desc" } }, ...tieBreakers],
      skip: input.offset, take: input.limit + 1,
    }),
  ]);
  const rows = groups.slice(0, input.limit);
  const locationIds = [...new Set(rows.flatMap(row => row.locationId ? [row.locationId] : []))];
  const cardIds = [...new Set(rows.flatMap(row => row.cardId ? [row.cardId] : []))];
  const [locations, printings] = await Promise.all([
    locationIds.length ? tx.inventoryLocation.findMany({ where: { id: { in: locationIds } }, select: { id: true, name: true } }) : [],
    cardIds.length ? tx.card.findMany({ where: { id: { in: cardIds } }, select: { id: true, name: true, setCode: true, collectorNumber: true } }) : [],
  ]);
  return {
    totalCopies: totals._sum.quantity ?? 0, totalStacks: totals._count,
    rows: rows.map(({ _sum, _count, ...group }) => ({ ...group, copies: _sum.quantity, stacks: _count._all })),
    locations, printings,
    nextOffset: groups.length > input.limit ? input.offset + rows.length : null,
  };
}
