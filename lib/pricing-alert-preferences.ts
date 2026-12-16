import { type Prisma, type PricingAlertPreference } from "@prisma/client";
import { z } from "zod";

export const providers = ["tcgplayer", "cardmarket", "cardkingdom", "manapool", "mtgo", "cardhoarder"] as const;
export const finishes = ["normal", "foil", "etched"] as const;
export const thresholdLimits = { minAbsolute: 100_000, minPercent: 10_000, minPriorPrice: 100_000 };
const threshold = (maximum: number) => z.number().finite().min(0).max(maximum).multipleOf(0.01);
export const priceAlertSettings = z.object({
  enabled: z.boolean(),
  provider: z.enum(providers),
  finish: z.enum(finishes),
  priceType: z.enum(["retail", "buylist"]),
  currency: z.string().regex(/^[a-zA-Z]{3}$/).transform(value => value.toUpperCase()),
  thresholdMode: z.enum(["absolute", "percent", "either"]),
  minAbsolute: threshold(thresholdLimits.minAbsolute),
  minPercent: threshold(thresholdLimits.minPercent),
  minPriorPrice: threshold(thresholdLimits.minPriorPrice),
}).strict();
export const priceAlertPatch = priceAlertSettings.partial().strict();

export function readPriceAlertForm(form: FormData) {
  const data = Object.fromEntries(Object.keys(priceAlertSettings.shape).map(key => [key, form.get(key)]));
  const amount = (value: FormDataEntryValue | null) =>
    typeof value === "string" && value.trim() ? Number(value) : NaN;
  return priceAlertSettings.safeParse({
    ...data, enabled: data.enabled === "on", minAbsolute: amount(data.minAbsolute),
    minPercent: amount(data.minPercent), minPriorPrice: amount(data.minPriorPrice),
  });
}

export function priceAlertView(row: PricingAlertPreference | null) {
  return {
    enabled: row?.enabled ?? false, provider: row?.provider ?? "tcgplayer", finish: row?.finish ?? "normal",
    priceType: row?.priceType ?? "retail", currency: row?.currency ?? "USD", thresholdMode: row?.thresholdMode ?? "absolute",
    minAbsolute: Number(row?.minAbsolute ?? 2), minPercent: Number(row?.minPercent ?? 25), minPriorPrice: Number(row?.minPriorPrice ?? 1),
    enabledAt: row?.enabledAt ?? null, lastSentAt: row?.lastSentAt ?? null, lastCheckedAt: row?.lastCheckedAt ?? null,
    lastProcessedImportDate: row?.lastProcessedImportDate ?? null,
  };
}

export async function savePriceAlerts(tx: Prisma.TransactionClient, userId: string, changes: z.infer<typeof priceAlertPatch>) {
  // Serialize saves even for an owner who has no preferences row yet.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${userId}, 261216))`;
  const previous = await tx.pricingAlertPreference.findUnique({ where: { userId } });
  const enabled = changes.enabled ?? previous?.enabled ?? false;
  // Omit worker progress columns from ordinary edits. A digest may advance while the form is open.
  const window = enabled && (!previous?.enabled || !previous.enabledAt)
    ? { enabledAt: new Date(), lastProcessedImportDate: null, lastCheckedAt: null, lastSentAt: null }
    : enabled ? {} : { enabledAt: null };
  const data = { ...changes, ...window, lastError: null };
  const saved = await tx.pricingAlertPreference.upsert({ where: { userId }, create: { userId, ...data }, update: data });
  return priceAlertView(saved);
}
