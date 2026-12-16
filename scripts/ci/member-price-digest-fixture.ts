import type { PrismaClient } from "@prisma/client";

export async function seedMemberPriceDigest(db: PrismaClient, userId: string, observedDate: string, label: string) {
  const movement = {
    mtgjsonUuid: "fixture-1", cardId: null, cardName: label, setCode: "tst", collectorNumber: "1",
    startPrice: 10, currentPrice: 13, absoluteChange: 3, percentChange: 30,
    priorDate: "2026-09-17", currentDate: observedDate, ownedQuantity: 2, collectionImpact: 6,
  };
  return db.notification.create({ data: {
    recipientUserId: userId, sourceId: observedDate, sourceType: "pricing_digest", type: "pricing_digest",
    category: "pricing", title: "Daily price movements", href: "/pricing/digest/" + observedDate,
    metadataJson: {
      observedDate, provider: "tcgplayer", finish: "normal", priceType: "retail", currency: "USD",
      totalMovers: 3, generatedAt: observedDate + "T12:00:00Z", isCatchup: true,
      shownMovers: [movement, { ...movement, mtgjsonUuid: "fixture-2", cardName: label + " second" }],
      retractedMovers: [{ ...movement, mtgjsonUuid: "fixture-3", cardName: label + " corrected", previouslyAlertedPrice: 20 }],
    },
  } });
}
