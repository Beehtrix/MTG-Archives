import type { Prisma } from "@prisma/client";
import { z } from "zod";

const movement = z.object({
  mtgjsonUuid: z.string(),
  cardId: z.string().nullable(),
  cardName: z.string().nullable(),
  setCode: z.string().nullable(),
  collectorNumber: z.string().nullable(),
  startPrice: z.number(),
  currentPrice: z.number(),
  absoluteChange: z.number(),
  percentChange: z.number().nullable(),
  priorDate: z.string(),
  currentDate: z.string(),
  ownedQuantity: z.number(),
  collectionImpact: z.number(),
  isCorrection: z.boolean().optional(),
});
const digest = z.object({
  observedDate: z.string(),
  importedDate: z.string().optional(),
  isCatchup: z.boolean().optional(),
  provider: z.string(),
  finish: z.string(),
  priceType: z.string(),
  currency: z.string(),
  totalMovers: z.number(),
  generatedAt: z.string(),
  shownMovers: z.array(movement).max(100),
  retractedMovers: z.array(movement.extend({ previouslyAlertedPrice: z.number() })).max(100).optional(),
});

export async function readPriceDigest(db: Pick<Prisma.TransactionClient, "notification">, userId: string, observedDate: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(observedDate)) return null;
  const notification = await db.notification.findUnique({
    where: {
      recipientUserId_sourceType_sourceId: {
        recipientUserId: userId,
        sourceType: "pricing_digest",
        sourceId: observedDate,
      },
    },
    select: { metadataJson: true, title: true },
  });
  if (!notification) return null;
  const parsed = digest.safeParse(notification.metadataJson);
  if (!parsed.success || parsed.data.observedDate !== observedDate) return null;
  return { title: notification.title, data: parsed.data };
}
