export const dynamic = "force-dynamic";

import Link from "next/link";
import { ImportBrowserViewPreferences } from "@/components/AccountViewPreferences";
import { AccountSettingsNav } from "@/components/AccountSettingsNav";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { Nav } from "@/components/Nav";
import { BulkCleanupSettings } from "@/components/BulkCleanupSettings";
import { PublicShareLink } from "@/components/PublicShareLink";
import { publicInventoryLink, publicWishlistLink } from "@/lib/public-inventory-link";
import { normalizePublicWishlistCategories, publicWishlistCategories } from "@/lib/public-wishlist";
import { SubmitButton } from "@/components/feedback/SubmitButton";
import {
  cn,
  filterButtonClass,
  filterInputClass,
  filterOptionClass,
  filterPanelClass,
  filterPrimaryButtonClass,
  filterSelectClass,
} from "@/components/filterStyles";
import { getAccessScope, getCurrentUser, requireLogin } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { ACCOUNT_NAME_MAX_LENGTH, AccountValidationError, normalizePublicDisplayName } from "@/lib/account-names";
import {
  normalizePlayerColor,
} from "@/lib/player-colors";
import {
  getLocalNotificationPreferences,
  setLocalNotificationPreferences,
} from "@/lib/notification-preferences";
import { cardViewLabels, cardViews, parseCardView } from "@/lib/card-view";
import { APP_THEMES, normalizeAppTheme } from "@/lib/themes";
import { normalizeNavigationLayout } from "@/lib/navigation-layout";
import { defaultVisibilityLabel } from "@/lib/visibility";
import { DefaultCollectionVisibility } from "@prisma/client";
import { assertDeckDefaultVisibilityWritable, DeckTradeWriteError } from "@/lib/deck-write-fence";

const PRICE_PROVIDERS = [
  { value: "scryfall", label: "Scryfall" },
  { value: "tcgplayer", label: "TCGplayer" },
  { value: "cardmarket", label: "Cardmarket" },
  { value: "cardhoarder", label: "Cardhoarder" },
];

function normalizePriceProvider(value: FormDataEntryValue | null) {
  const provider = String(value || "scryfall").toLowerCase();
  return PRICE_PROVIDERS.some((option) => option.value === provider)
    ? provider
    : "scryfall";
}

function parseDefaultVisibility(value: FormDataEntryValue | null) {
  return value === DefaultCollectionVisibility.PUBLIC
    ? DefaultCollectionVisibility.PUBLIC
    : DefaultCollectionVisibility.PRIVATE;
}

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const params = await searchParams;
  const user = await getCurrentUser();
  if (!user) {
    return (
      <main className="task-workspace p-8 space-y-4">
        <Nav />
        <p className="rounded border border-zinc-800 p-3">
          Log in to manage collection visibility.
        </p>
      </main>
    );
  }
  const scope = await getAccessScope(user);
  const adminModeActive = scope?.mode === "admin";
  async function updatePublicInventoryPricing(fd: FormData) {
    "use server";
    const actor = await requireLogin();
    const hidePricing = fd.get("hidePricing") === "on";
    const acceptRequests = fd.get("acceptCardRequests") === "on";
    await prisma.$transaction(async tx => {
      const before = await tx.user.findUniqueOrThrow({ where: { id: actor.id }, select: { publicInventoryHidePricing: true, publicCardRequestsEnabled: true } });
      await tx.user.update({ where: { id: actor.id }, data: { publicInventoryHidePricing: hidePricing, publicCardRequestsEnabled: acceptRequests } });
      if (before.publicInventoryHidePricing !== hidePricing)
        await tx.inventoryAuditLog.create({ data: { changedByUserId: actor.id, changeType: "public_inventory_pricing_updated", beforeJson: { publicInventoryHidePricing: before.publicInventoryHidePricing }, afterJson: { publicInventoryHidePricing: hidePricing } } });
      // New requests are emailed by default; an existing choice is kept.
      if (acceptRequests && !before.publicCardRequestsEnabled)
        await tx.notificationPreference.upsert({
          where: { userId_category: { userId: actor.id, category: "card_requests" } },
          update: {},
          create: { userId: actor.id, category: "card_requests", emailEnabled: true },
        });
      if (before.publicCardRequestsEnabled !== acceptRequests)
        await tx.inventoryAuditLog.create({ data: { changedByUserId: actor.id, changeType: "public_card_requests_updated", beforeJson: { publicCardRequestsEnabled: before.publicCardRequestsEnabled }, afterJson: { publicCardRequestsEnabled: acceptRequests } } });
    });
    revalidatePath(publicInventoryLink(actor.username));
    revalidatePath("/settings");
    redirect("/settings?inventorySharingSaved=1#public-inventory-sharing");
  }
  async function updatePublicWishlist(fd: FormData) {
    "use server";
    const actor = await requireLogin();
    const categories = normalizePublicWishlistCategories(fd.getAll("publicWishlistCategories"));
    await prisma.$transaction(async tx => {
      const before = await tx.user.findUniqueOrThrow({ where: { id: actor.id }, select: { publicWishlistCategories: true } });
      await tx.user.update({ where: { id: actor.id }, data: { publicWishlistCategories: categories } });
      await tx.inventoryAuditLog.create({ data: {
        changedByUserId: actor.id, changeType: "public_wishlist_categories_updated",
        beforeJson: { publicWishlistCategories: before.publicWishlistCategories },
        afterJson: { publicWishlistCategories: categories },
      } });
    });
    revalidatePath(publicWishlistLink(actor.username));
    revalidatePath("/settings");
    redirect("/settings?wishlistSaved=1#public-wishlist-sharing");
  }
  const notificationPreferences = await getLocalNotificationPreferences(
    user.id,
  );

  async function savePreferences(section: string, fd: FormData) {
    "use server";
    const actor = await requireLogin();
    await prisma.$transaction(async tx => {
      const user = await tx.user.findUniqueOrThrow({ where: { id: actor.id }, include: { player: true } });
      let before: Record<string, string | boolean | null>;
      let after: Record<string, string | boolean | null>;
      switch (section) {
        case "defaults": {
          const defaultCardView = parseCardView(fd.get("defaultCardView"));
          if (!defaultCardView) throw new Error("Choose a card view.");
          before = { defaultCardView: user.defaultCardView, scanOnlyWithSpace: user.scanOnlyWithSpace, moveOnlyWithSpace: user.moveOnlyWithSpace };
          const data = { defaultCardView, scanOnlyWithSpace: fd.get("scanOnlyWithSpace") === "on", moveOnlyWithSpace: fd.get("moveOnlyWithSpace") === "on" };
          await tx.user.update({ where: { id: actor.id }, data });
          after = data;
          break;
        }
        case "appearance": {
          before = { theme: user.theme, navigationLayout: user.navigationLayout };
          const data = { theme: normalizeAppTheme(fd.get("theme")), navigationLayout: normalizeNavigationLayout(fd.get("navigationLayout")) };
          await tx.user.update({ where: { id: actor.id }, data });
          after = data;
          break;
        }
        case "identity": {
          if (!user.player) throw new Error("A linked player is required to save a player color.");
          before = { playerColor: user.player.color };
          const color = normalizePlayerColor(fd.get("playerColor"));
          await tx.player.update({ where: { id: user.player.id }, data: { color } });
          after = { playerColor: color };
          break;
        }
        case "pricing": {
          before = { preferredPriceProvider: user.preferredPriceProvider };
          const data = { preferredPriceProvider: normalizePriceProvider(fd.get("preferredPriceProvider")) };
          await tx.user.update({ where: { id: actor.id }, data });
          after = data;
          break;
        }
        case "notifications": {
          before = await getLocalNotificationPreferences(actor.id, tx);
          const preferences = { trades: fd.get("tradeNotifications") === "on", wishlistDigest: fd.get("wishlistDigestNotifications") === "on" };
          await setLocalNotificationPreferences(actor.id, preferences, tx);
          after = preferences;
          break;
        }
        case "collection": {
          const data = {
            publicDisplayName: normalizePublicDisplayName(fd.get("publicDisplayName")),
            inventoryDefaultVisibility: parseDefaultVisibility(fd.get("inventoryDefaultVisibility")),
            deckDefaultVisibility: parseDefaultVisibility(fd.get("deckDefaultVisibility")),
          };
          await assertDeckDefaultVisibilityWritable(tx, actor.id, data.deckDefaultVisibility);
          before = { publicDisplayName: user.publicDisplayName, inventoryDefaultVisibility: user.inventoryDefaultVisibility, deckDefaultVisibility: user.deckDefaultVisibility };
          await tx.user.update({ where: { id: actor.id }, data });
          after = data;
          break;
        }
        default: throw new Error("Unknown settings section.");
      }
      await tx.inventoryAuditLog.create({ data: {
        changedByUserId: actor.id,
        changeType: section === "collection" ? "collection_visibility_settings_updated" : `account_${section}_updated`,
        beforeJson: before, afterJson: after,
      } });
    }).catch(error => {
      if (error instanceof DeckTradeWriteError || error instanceof AccountValidationError) redirect(`/settings?error=${encodeURIComponent(error.message)}#collection`);
      throw error;
    });
    revalidatePath("/", "layout");
    redirect(`/settings?saved=${section}#${section}`);
  }

  return (
    <main className="task-workspace min-w-0 space-y-6 p-4 sm:p-8">
      <Nav />
      {params.error ? <p role="status" className="rounded border border-amber-800 p-3 text-sm text-amber-200">{params.error}</p> : null}

      <section className="app-panel flex flex-wrap items-start justify-between gap-4 p-4">
        <div className="space-y-1">
          <p className="app-muted text-xs font-medium uppercase tracking-wider">
            Account
          </p>
          <h1 className="collection-heading">Settings</h1>
        </div>
        <AccountSettingsNav current="/settings" />
        <nav
          aria-label="Settings sections"
          className="flex flex-wrap gap-2 text-sm"
        >
          {[
            ["appearance", "Appearance"],
            ["defaults", "My defaults"],
            ["identity", "Identity"],
            ["pricing", "Pricing"],
            ["notifications", "Notifications"],
            ["collection", "Collection"],
            ...(user.playerId ? [["bulk-cleanup", "Bulk cleanup"], ["public-inventory-sharing", "Inventory sharing"]] : []),
            ["public-wishlist-sharing", "Wishlist sharing"],
          ].map(([id, label]) => (
            <a key={id} href={`#${id}`} className={filterButtonClass}>
              {label}
            </a>
          ))}
        </nav>
        {adminModeActive ? (
          <p className="w-full rounded border border-amber-800 bg-amber-950/30 p-3 text-sm text-amber-100">
            Admin mode is active, but these settings update only your own
            account preferences.
          </p>
        ) : null}
      </section>

      <div className="grid items-start gap-4 xl:grid-cols-2">
          <form action={savePreferences.bind(null, "appearance")}
            id="appearance"
            className={cn(filterPanelClass, "space-y-3 xl:col-span-2")}
          >
            <div>
              <p className="app-muted text-xs font-medium uppercase tracking-wider">
                Workspace
              </p>
              <h2 className="text-lg font-semibold">Appearance</h2>
              <p className="app-muted text-sm">
                Appearance is saved to your account and follows you across
                devices.
              </p>
            </div>
            <fieldset className="space-y-2">
              <legend className="font-medium">Main menu layout</legend>
              <p className="app-muted text-sm">
                Choose where the Archive menu appears on desktop. Phones use a
                compact Menu in either layout.
              </p>
              <div className="flex flex-wrap gap-3">
                {(["sidebar", "topbar"] as const).map((layout) => (
                  <label
                    key={layout}
                    className="app-card flex cursor-pointer items-center gap-2 p-3 has-[:checked]:border-[var(--app-accent)] has-[:checked]:bg-[var(--app-accent-soft)]"
                  >
                    <input
                      type="radio"
                      name="navigationLayout"
                      value={layout}
                      defaultChecked={
                        normalizeNavigationLayout(user.navigationLayout) ===
                        layout
                      }
                    />
                    {layout === "sidebar" ? "Sidebar" : "Topbar"}
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset className="grid gap-3 sm:grid-cols-2">
              <legend className="mb-2 font-medium">Color mode</legend>
              {APP_THEMES.map((theme) => (
                <label
                  key={theme.id}
                  className="app-card flex cursor-pointer gap-2 p-2.5 transition-colors has-[:checked]:border-[var(--app-accent)] has-[:checked]:bg-[var(--app-accent-soft)]"
                >
                  <input
                    type="radio"
                    name="theme"
                    value={theme.id}
                    defaultChecked={normalizeAppTheme(user.theme) === theme.id}
                    className="mt-0.5"
                  />
                  <span className="space-y-1">
                    <strong className="block">{theme.label}</strong>
                    <span className="app-muted block text-sm">{theme.description}</span>
                  </span>
                  <span aria-hidden="true" data-theme={theme.id} className="appearance-swatch"><i /><i /><i /></span>
                </label>
              ))}
            </fieldset>
            <div className="flex flex-wrap items-center gap-3">
              <SubmitButton pendingLabel="Saving..." className={filterPrimaryButtonClass}>Save appearance</SubmitButton>
              {params.saved === "appearance" && <span role="status">Saved.</span>}
            </div>
          </form>

          <form id="defaults" action={savePreferences.bind(null, "defaults")} className={cn(filterPanelClass, "space-y-4")}>
            <h2 className="text-xl font-semibold">My defaults</h2>
            <ImportBrowserViewPreferences />
            <label className="block space-y-1">
              <span className="block font-medium">Default card view</span>
              <select className={filterSelectClass} name="defaultCardView" defaultValue={parseCardView(user.defaultCardView) ?? "table"}>
                {cardViews.map(view => <option key={view} value={view}>{cardViewLabels[view]}</option>)}
              </select>
            </label>
            <fieldset className="space-y-2">
              <legend className="font-medium">Only show destinations with free space</legend>
              <label className="flex items-center gap-2"><input type="checkbox" name="scanOnlyWithSpace" defaultChecked={user.scanOnlyWithSpace} />When scanning cards</label>
              <label className="flex items-center gap-2"><input type="checkbox" name="moveOnlyWithSpace" defaultChecked={user.moveOnlyWithSpace} />When moving cards</label>
            </fieldset>
            <SubmitButton pendingLabel="Saving..." className={filterPrimaryButtonClass}>Save defaults</SubmitButton>
            {params.saved === "defaults" && <span role="status" className="ml-2">Saved.</span>}
          </form>
          <form action={savePreferences.bind(null, "identity")} id="identity" className={cn(filterPanelClass, "space-y-4")}>
            <div>
              <p className="app-muted text-xs font-medium uppercase tracking-wider">
                Shared views
              </p>
              <h2 className="text-lg font-semibold">User identity</h2>
              <p className="app-muted text-sm">
                Your player color marks your cards in public inventory and
                multi-user views.
              </p>
            </div>
            <label className="flex flex-wrap items-center justify-between gap-3 text-sm">
              <span>
                <span className="block font-medium">Player color</span>
                <span className="app-muted block text-xs">
                  Used as your visual marker across shared screens.
                </span>
              </span>
              <span className="flex items-center gap-2">
                <input
                  type="color"
                  name="playerColor"
                  defaultValue={normalizePlayerColor(user.player?.color)}
                  className="h-9 w-12 cursor-pointer rounded border border-[var(--app-border)] bg-transparent p-1"
                />
                <span
                  className="inline-flex items-center gap-2 rounded border border-[var(--app-border)] px-2.5 py-1.5 text-sm"
                  style={{
                    borderColor: normalizePlayerColor(user.player?.color),
                  }}
                >
                  <span
                    className="h-3 w-3 rounded-full"
                    style={{
                      backgroundColor: normalizePlayerColor(user.player?.color),
                    }}
                  />
                  {user.displayName}
                </span>
              </span>
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <SubmitButton pendingLabel="Saving..." className={filterPrimaryButtonClass} disabled={!user.playerId}>Save identity</SubmitButton>
              {params.saved === "identity" && <span role="status">Saved.</span>}
            </div>
          </form>

          <form action={savePreferences.bind(null, "pricing")} id="pricing" className={cn(filterPanelClass, "space-y-4")}>
            <div>
              <p className="app-muted text-xs font-medium uppercase tracking-wider">
                Valuation
              </p>
              <h2 className="text-lg font-semibold">Pricing</h2>
              <p className="app-muted text-sm">
                Choose the source used when current pricing is available.
              </p>
            </div>
            <label className="block text-sm">
              Preferred pricing source
              <select
                name="preferredPriceProvider"
                defaultValue={user.preferredPriceProvider || "scryfall"}
                className={cn(filterSelectClass, "mt-1 w-full")}
              >
                {PRICE_PROVIDERS.map((provider) => (
                  <option
                    key={provider.value}
                    className={filterOptionClass}
                    value={provider.value}
                  >
                    {provider.label}
                  </option>
                ))}
              </select>
              <span className="app-muted mt-1 block text-xs">
                Scryfall remains the fallback when the selected provider has no
                current price.
              </span>
            </label>
            <a href="/settings/pricing-alerts" className={filterButtonClass}>
              Configure Pricing movement digest
            </a>
            <div className="flex flex-wrap items-center gap-3">
              <SubmitButton pendingLabel="Saving..." className={filterPrimaryButtonClass}>Save price preference</SubmitButton>
              {params.saved === "pricing" && <span role="status">Saved.</span>}
            </div>
          </form>

          <form action={savePreferences.bind(null, "notifications")}
            id="notifications"
            className={cn(filterPanelClass, "space-y-4")}
          >
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="app-muted text-xs font-medium uppercase tracking-wider">
                    Updates
                  </p>
                  <h2 className="text-lg font-semibold">Notifications</h2>
                </div>
                <a href="/settings/webhooks" className={filterButtonClass}>
                  Manage webhooks
                </a>
                <a href="/settings/email" className={filterButtonClass}>
                  Email notifications
                </a>
              </div>
              <p className="app-muted text-sm">
                Choose which quiet in-app updates appear in the header and
                notification history.
              </p>
            </div>
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
              <label className="app-card flex cursor-pointer items-start gap-2 p-3 text-sm">
                <input
                  type="checkbox"
                  name="tradeNotifications"
                  defaultChecked={notificationPreferences.trades}
                  className="mt-0.5"
                />
                <span>
                  <span className="block font-medium">Trade activity</span>
                  <span className="app-muted block text-xs">
                    Proposals, counters, status changes, and exchanges.
                  </span>
                </span>
              </label>
              <label className="app-card flex cursor-pointer items-start gap-2 p-3 text-sm">
                <input
                  type="checkbox"
                  name="wishlistDigestNotifications"
                  defaultChecked={notificationPreferences.wishlistDigest}
                  className="mt-0.5"
                />
                <span>
                  <span className="block font-medium">Wishlist digest</span>
                  <span className="app-muted block text-xs">
                    Bundle new interest in your public cards into one quiet
                    update per hourly window.
                  </span>
                </span>
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <SubmitButton pendingLabel="Saving..." className={filterPrimaryButtonClass}>Save notifications</SubmitButton>
              {params.saved === "notifications" && <span role="status">Saved.</span>}
            </div>
          </form>

          <form action={savePreferences.bind(null, "collection")}
            id="collection"
            className={cn(filterPanelClass, "space-y-4")}
          >
            <div>
              <p className="app-muted text-xs font-medium uppercase tracking-wider">
                Sharing
              </p>
              <h2 className="text-lg font-semibold">Collection visibility</h2>
              <p className="app-muted text-sm">
                Public decks appear in the public deck list. Inventory in public
                locations appears in the public inventory browser.
              </p>
            </div>

            <label className="block text-sm">
              Public display name
              <input
                name="publicDisplayName"
                defaultValue={user.publicDisplayName ?? ""}
                placeholder={user.displayName}
                maxLength={ACCOUNT_NAME_MAX_LENGTH}
                className={cn(filterInputClass, "mt-1 w-full")}
              />
              <span className="app-muted mt-1 block text-xs">
                Shown beside your cards and decks in public browsing. Leave blank
                to use your display name.
              </span>
            </label>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-sm">
                Inventory default visibility
                <select
                  name="inventoryDefaultVisibility"
                  defaultValue={user.inventoryDefaultVisibility}
                  className={cn(filterSelectClass, "mt-1 w-full")}
                >
                  <option
                    className={filterOptionClass}
                    value={DefaultCollectionVisibility.PRIVATE}
                  >
                    Private by default
                  </option>
                  <option
                    className={filterOptionClass}
                    value={DefaultCollectionVisibility.PUBLIC}
                  >
                    Public by default
                  </option>
                </select>
                <span className="app-muted mt-1 block text-xs">
                  {defaultVisibilityLabel(user.inventoryDefaultVisibility)}:
                  locations that use the account default resolve to this
                  setting.
                </span>
              </label>
              <label className="text-sm">
                Deck default visibility
                <select
                  name="deckDefaultVisibility"
                  defaultValue={user.deckDefaultVisibility}
                  className={cn(filterSelectClass, "mt-1 w-full")}
                >
                  <option
                    className={filterOptionClass}
                    value={DefaultCollectionVisibility.PRIVATE}
                  >
                    Private by default
                  </option>
                  <option
                    className={filterOptionClass}
                    value={DefaultCollectionVisibility.PUBLIC}
                  >
                    Public by default
                  </option>
                </select>
                <span className="app-muted mt-1 block text-xs">
                  Decks that use the account default resolve to this setting.
                </span>
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <SubmitButton pendingLabel="Saving..." className={filterPrimaryButtonClass}>Save collection visibility</SubmitButton>
              {params.saved === "collection" && <span role="status">Saved.</span>}
            </div>
          </form>
        </div>

      {user.playerId && <BulkCleanupSettings enabled={user.bulkCleanupEnabled} maxCopies={user.bulkCleanupMaxCopies}
        includeDecks={user.bulkCleanupIncludeDecks} revision={user.bulkCleanupRevision} />}
      {user.playerId ? <section id="public-inventory-sharing" aria-labelledby="public-inventory-sharing-heading" className="space-y-3 rounded border border-[var(--app-border)] p-4">
        <h2 id="public-inventory-sharing-heading" className="text-xl font-semibold">Public Inventory sharing</h2>
        <p className="text-sm app-muted">Your personalized link stays on your collection. Share it directly or use it as the destination for your store’s QR code.</p>
        <PublicShareLink href={publicInventoryLink(user.username)} label="Your public inventory" />
        {params.inventorySharingSaved === "1" && <p role="status">Inventory sharing saved.</p>}
        <form action={updatePublicInventoryPricing} className="space-y-3">
          <label className="flex min-h-11 items-center gap-2"><input type="checkbox" name="hidePricing" defaultChecked={user.publicInventoryHidePricing} />Hide pricing on my personalized inventory page</label>
          <p className="text-sm app-muted">Removes prices from the table, column choices and card details on this link. Your private Inventory pricing stays available.</p>
          <label className="flex min-h-11 items-center gap-2"><input type="checkbox" name="acceptCardRequests" defaultChecked={user.publicCardRequestsEnabled} />Let visitors send me card requests</label>
          <p className="text-sm app-muted">Visitors to this link can pick cards and quantities and send you the list with their name. Requests don’t hold any cards. Off by default.</p>
          {user.publicCardRequestsEnabled ? <p className="text-sm app-muted">New requests appear in <Link className="underline" href="/card-requests">Card requests</Link> and your notifications. Email is set in <Link className="underline" href="/settings/email">Email notifications</Link>.</p> : null}
          <SubmitButton pendingLabel="Saving…" className={filterPrimaryButtonClass}>Save Inventory sharing</SubmitButton>
        </form>
      </section>
      : null}
      <section id="public-wishlist-sharing" aria-labelledby="public-wishlist-sharing-heading" className="space-y-3 rounded border border-[var(--app-border)] p-4">
        <h2 id="public-wishlist-sharing-heading" className="text-xl font-semibold">Public Wishlist sharing</h2>
        <p className="text-sm app-muted">Choose which categories to share. All categories start private; leave every box unchecked to share none.</p>
        <p className="text-sm app-muted">Visitors see card names, wanted quantities, printing and finish preferences, and category labels. Deck needs includes only public decks, including decks that inherit a public default. Notes, deck names, trade partners and storage details stay private.</p>
        <PublicShareLink href={publicWishlistLink(user.username)} label="Your public Wishlist" />
        {params.wishlistSaved === "1" && <p role="status">Wishlist sharing saved.</p>}
        <form action={updatePublicWishlist} className="space-y-3">
          <fieldset className="space-y-2"><legend className="mb-2 font-medium">Shared Wishlist categories</legend>
            {publicWishlistCategories.map(category => <label key={category.value} className="flex min-h-11 items-center gap-2">
              <input type="checkbox" name="publicWishlistCategories" value={category.value} defaultChecked={user.publicWishlistCategories.includes(category.value)} />
              {category.label}
            </label>)}
          </fieldset>
          <SubmitButton className={filterPrimaryButtonClass} pendingLabel="Saving sharing…">Save Wishlist sharing</SubmitButton>
        </form>
      </section>
    </main>
  );
}
