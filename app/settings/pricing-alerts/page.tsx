export const dynamic = "force-dynamic";

import { ViewerTime } from "@/components/ViewerTime";
import { AccountSettingsNav } from "@/components/AccountSettingsNav";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { Nav } from "@/components/Nav";
import { SubmitButton } from "@/components/feedback/SubmitButton";
import { requireLogin } from "@/lib/auth";
import { queryPricingJson } from "@/lib/pricing-db-query";
import { prisma } from "@/lib/prisma";

import { finishes, providers, readPriceAlertForm, savePriceAlerts, thresholdLimits } from "@/lib/pricing-alert-preferences";

const invalidMessages: Record<string, string> = {
  minAbsolute: "Enter a minimum per-card change from 0 to 100,000 with up to two decimal places.",
  minPercent: "Enter a minimum percent from 0 to 10,000 with up to two decimal places.",
  minPriorPrice: "Enter a minimum prior price from 0 to 100,000 with up to two decimal places.",
};

async function savePricingAlerts(form: FormData) {
  "use server";
  const user = await requireLogin();
  if (!user.playerId)
    throw new Error("An inventory owner is required for pricing alerts.");
  const parsed = readPriceAlertForm(form);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "settings");
    redirect("/settings/pricing-alerts?invalid=" + encodeURIComponent(field));
  }
  await prisma.$transaction(tx => savePriceAlerts(tx, user.id, parsed.data));
  revalidatePath("/settings/pricing-alerts");
  redirect("/settings/pricing-alerts?saved=1");
}

export default async function PricingAlertsPage({
  searchParams,
}: {
  searchParams: Promise<{ saved?: string; invalid?: string }>;
}) {
  const user = await requireLogin();
  const [{ saved, invalid }, preference, recent] = await Promise.all([
    searchParams,
    prisma.pricingAlertPreference.findUnique({ where: { userId: user.id } }),
    prisma.notification.findMany({
      where: { recipientUserId: user.id, sourceType: "pricing_digest" },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: {
        id: true,
        title: true,
        message: true,
        createdAt: true,
        href: true,
      },
    }),
  ]);
  let sourceStatus: string | null = null;
  let sourceUpdatedAt: Date | null = null;
  if (preference?.enabled) {
    try {
      const [source] = await queryPricingJson<{ latestEpoch: number | null; ageSeconds: number | null }>(
        `SELECT EXTRACT(EPOCH FROM MAX(latest_ingested_at))::float8 AS "latestEpoch",
                EXTRACT(EPOCH FROM now() - MAX(latest_ingested_at))::float8 AS "ageSeconds"
         FROM price_scope_summary
         WHERE provider = '${preference.provider.replace(/'/g, "''")}'
           AND finish = '${preference.finish.replace(/'/g, "''")}'
           AND price_type = '${preference.priceType.replace(/'/g, "''")}'
           AND currency = '${preference.currency.replace(/'/g, "''")}'`,
        { timeoutMs: 3_000 },
      );
      if (source?.latestEpoch == null) {
        sourceStatus = "No prices have arrived for the selected source and currency.";
      } else {
        sourceUpdatedAt = new Date(source.latestEpoch * 1000);
        sourceStatus = (source.ageSeconds ?? 0) >= 72 * 60 * 60
          ? "Selected price source is stale. Last update"
          : "Selected price source last updated";
      }
    } catch {
      sourceStatus = "Selected price source status is unavailable. Check Pricing data status.";
    }
  }
  return (
    <main className="task-workspace min-w-0 space-y-4 p-4 sm:p-8">
      <Nav />
      <AccountSettingsNav current="/settings/pricing-alerts" />
      <section className="space-y-2 rounded border border-zinc-800 bg-zinc-950/60 p-4">
        <h1 className="collection-heading">Price alerts</h1>
        <p className="text-sm text-zinc-400">
          The daily digest checks owned copies in one finish. Choose non-foil, foil or etched to get alerts when those copies cross your price threshold.
        </p>
        {invalid && <p role="alert" className="text-amber-200">{Object.hasOwn(invalidMessages, invalid) ? invalidMessages[invalid] : "Choose a valid provider, finish, price type, currency and threshold rule."}</p>}
        {saved === "1" ? (
          <p role="status" className="text-emerald-200">
            Preferences saved.
          </p>
        ) : null}
        {preference?.lastSentAt ? (
          <p className="text-sm text-zinc-400">
            Last digest sent <ViewerTime value={preference.lastSentAt} />.
          </p>
        ) : null}
        {preference?.lastError ? (
          <p role="status" className="text-sm text-amber-200">
            The last digest check failed. It will retry automatically; check the
            notification worker log if this continues.
          </p>
        ) : null}
        {sourceStatus ? (
          <p className="text-sm text-amber-200" role="status">{sourceStatus}{sourceUpdatedAt && <> <ViewerTime value={sourceUpdatedAt} />. A source outage does not create a movement alert.</>}</p>
        ) : null}
      </section>
      <form
        action={savePricingAlerts}
        className="grid gap-4 rounded border border-zinc-800 bg-zinc-950/60 p-4 sm:grid-cols-2 xl:grid-cols-4"
      >
        <label className="flex items-center gap-2 text-sm sm:col-span-2 xl:col-span-4">
          <input
            type="checkbox"
            name="enabled"
            defaultChecked={preference?.enabled ?? false}
            disabled={!user.playerId}
          />
          Enable daily in-app Pricing digests
        </label>
        <label className="text-sm">
          Provider
          <select
            name="provider"
            defaultValue={preference?.provider ?? "tcgplayer"}
            className="mt-1 block w-full rounded border border-zinc-700 bg-zinc-950 p-2"
          >
            {providers.map((provider) => (
              <option key={provider}>{provider}</option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          Finish to monitor
          <select
            name="finish"
            defaultValue={preference?.finish ?? "normal"}
            className="mt-1 block w-full rounded border border-zinc-700 bg-zinc-950 p-2"
          >
            {finishes.map((finish) => (
              <option key={finish} value={finish}>
                {{ normal: "Non-foil", foil: "Foil", etched: "Etched" }[finish]}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          Price type
          <select
            name="priceType"
            defaultValue={preference?.priceType ?? "retail"}
            className="mt-1 block w-full rounded border border-zinc-700 bg-zinc-950 p-2"
          >
            <option value="retail">Retail</option>
            <option value="buylist">Buylist</option>
          </select>
        </label>
        <label className="text-sm">
          Currency
          <input
            name="currency"
            maxLength={3}
            pattern="[A-Za-z]{3}"
            defaultValue={preference?.currency ?? "USD"}
            className="mt-1 block w-full rounded border border-zinc-700 bg-zinc-950 p-2"
          />
        </label>
        <details className="app-panel p-3 sm:col-span-2 xl:col-span-4">
          <summary className="cursor-pointer font-medium">Example price change</summary>
          <p className="mt-2">With a USD 2 minimum change, a printing that rises from USD 5 to USD 7 qualifies. With a 25% minimum, that same 40% increase qualifies if the prior price meets your minimum.</p>
        </details>
        <label className="text-sm">
          Threshold rule
          <select
            name="thresholdMode"
            defaultValue={preference?.thresholdMode ?? "absolute"}
            className="mt-1 block w-full rounded border border-zinc-700 bg-zinc-950 p-2"
          >
            <option value="absolute">Currency change</option>
            <option value="percent">Percent change</option>
            <option value="either">Either threshold</option>
          </select>
        </label>
        <label className="text-sm">
          Minimum per-card change
          <input
            name="minAbsolute"
            required
            max={thresholdLimits.minAbsolute}
            type="number"
            min="0"
            step="0.01"
            defaultValue={String(preference?.minAbsolute ?? 2)}
            className="mt-1 block w-full rounded border border-zinc-700 bg-zinc-950 p-2"
          />
        </label>
        <label className="text-sm">
          Minimum percent
          <input
            name="minPercent"
            required
            max={thresholdLimits.minPercent}
            type="number"
            min="0"
            step="0.01"
            defaultValue={String(preference?.minPercent ?? 25)}
            className="mt-1 block w-full rounded border border-zinc-700 bg-zinc-950 p-2"
          />
        </label>
        <label className="text-sm">
          Minimum prior price for percent
          <input
            name="minPriorPrice"
            required
            max={thresholdLimits.minPriorPrice}
            type="number"
            min="0"
            step="0.01"
            defaultValue={String(preference?.minPriorPrice ?? 1)}
            className="mt-1 block w-full rounded border border-zinc-700 bg-zinc-950 p-2"
          />
        </label>
        <div className="sm:col-span-2 xl:col-span-4">
          <SubmitButton pendingLabel="Saving digest…">
            Save Pricing digest
          </SubmitButton>
        </div>
      </form>
      <section className="space-y-2 rounded border border-zinc-800 bg-zinc-950/60 p-4">
        <h2 className="text-lg font-semibold">Recent digests</h2>
        {recent.length ? (
          recent.map((item) => (
            <p key={item.id} className="text-sm text-zinc-300">
              <span className="text-zinc-500">
                <ViewerTime value={item.createdAt} /> ·{" "}
              </span>
              {item.href ? (
                <a href={item.href} className="text-sky-200 underline">
                  {item.title}
                </a>
              ) : (
                item.title
              )}
              {item.message ? ` — ${item.message}` : ""}
            </p>
          ))
        ) : (
          <p className="text-sm text-zinc-400">No Pricing digests yet.</p>
        )}
      </section>
    </main>
  );
}
