import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { EMAIL_CATEGORIES } from "./email-config";

export const TRADE_NOTIFICATION_CATEGORY = "trades";
export const WISHLIST_DIGEST_NOTIFICATION_CATEGORY = "wishlist_digest";

export const LOCAL_NOTIFICATION_CATEGORIES = [
  TRADE_NOTIFICATION_CATEGORY,
  WISHLIST_DIGEST_NOTIFICATION_CATEGORY,
] as const;

export const WEBHOOK_NOTIFICATION_CATEGORIES = [
  TRADE_NOTIFICATION_CATEGORY,
  WISHLIST_DIGEST_NOTIFICATION_CATEGORY,
] as const;

type PreferenceStore = Pick<Prisma.TransactionClient, "notificationPreference">;

export async function getEmailNotificationPreferences(
  userId: string,
  store: PreferenceStore = prisma,
) {
  const preferences = await store.notificationPreference.findMany({
    where: { userId, category: { in: [...EMAIL_CATEGORIES] } },
    select: { category: true, emailEnabled: true },
  });
  return {
    trades:
      preferences.find((row) => row.category === "trades")?.emailEnabled ??
      false,
    wishlistDigest:
      preferences.find((row) => row.category === "wishlist_digest")
        ?.emailEnabled ?? false,
    cardRequests:
      preferences.find((row) => row.category === "card_requests")
        ?.emailEnabled ?? false,
  };
}

export async function setEmailNotificationPreferences(
  userId: string,
  input: { trades: boolean; wishlistDigest: boolean; cardRequests?: boolean },
  store: PreferenceStore = prisma,
) {
  for (const [category, enabled] of [
    ["trades", input.trades],
    ["wishlist_digest", input.wishlistDigest],
    ...(input.cardRequests === undefined ? [] : [["card_requests", input.cardRequests] as const]),
  ] as const) {
    await store.notificationPreference.upsert({
      where: { userId_category: { userId, category } },
      update: { emailEnabled: enabled },
      create: { userId, category, emailEnabled: enabled },
    });
  }
}

export async function notificationCategoryEnabled(
  userId: string,
  category: string,
  store: PreferenceStore = prisma,
) {
  const preference = await store.notificationPreference.findUnique({
    where: { userId_category: { userId, category } },
    select: { inAppEnabled: true },
  });
  return preference?.inAppEnabled ?? true;
}

export async function getLocalNotificationPreferences(userId: string, store: PreferenceStore = prisma) {
  const preferences = await store.notificationPreference.findMany({
    where: {
      userId,
      category: { in: [...LOCAL_NOTIFICATION_CATEGORIES] },
    },
    select: { category: true, inAppEnabled: true },
  });
  const byCategory = new Map(
    preferences.map((preference) => [
      preference.category,
      preference.inAppEnabled,
    ]),
  );
  return {
    trades: byCategory.get(TRADE_NOTIFICATION_CATEGORY) ?? true,
    wishlistDigest:
      byCategory.get(WISHLIST_DIGEST_NOTIFICATION_CATEGORY) ?? true,
  };
}

export async function setLocalNotificationPreferences(
  userId: string,
  input: { trades: boolean; wishlistDigest: boolean },
  store: PreferenceStore = prisma,
) {
  const values = [
    {
      category: TRADE_NOTIFICATION_CATEGORY,
      inAppEnabled: input.trades,
    },
    {
      category: WISHLIST_DIGEST_NOTIFICATION_CATEGORY,
      inAppEnabled: input.wishlistDigest,
    },
  ];
  await Promise.all(
    values.map((value) =>
      store.notificationPreference.upsert({
        where: { userId_category: { userId, category: value.category } },
        update: { inAppEnabled: value.inAppEnabled },
        create: {
          userId,
          category: value.category,
          inAppEnabled: value.inAppEnabled,
        },
      }),
    ),
  );
}

export async function getWebhookNotificationPreferences(userId: string) {
  const preferences = await prisma.notificationPreference.findMany({
    where: {
      userId,
      category: { in: [...WEBHOOK_NOTIFICATION_CATEGORIES] },
    },
    select: { category: true, webhookEnabled: true },
  });
  const byCategory = new Map(
    preferences.map((preference) => [
      preference.category,
      preference.webhookEnabled,
    ]),
  );
  return {
    trades: byCategory.get(TRADE_NOTIFICATION_CATEGORY) ?? false,
    wishlistDigest:
      byCategory.get(WISHLIST_DIGEST_NOTIFICATION_CATEGORY) ?? false,
  };
}

export async function setWebhookNotificationPreferences(
  userId: string,
  input: { trades: boolean; wishlistDigest: boolean },
  store: PreferenceStore = prisma,
) {
  const values = [
    { category: TRADE_NOTIFICATION_CATEGORY, enabled: input.trades },
    {
      category: WISHLIST_DIGEST_NOTIFICATION_CATEGORY,
      enabled: input.wishlistDigest,
    },
  ];
  await Promise.all(
    values.map((value) =>
      store.notificationPreference.upsert({
        where: { userId_category: { userId, category: value.category } },
        update: { webhookEnabled: value.enabled },
        create: {
          userId,
          category: value.category,
          webhookEnabled: value.enabled,
        },
      }),
    ),
  );
}
