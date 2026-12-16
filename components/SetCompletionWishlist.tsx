import { ServerListPagination } from "./ServerListPagination";
import { listPage, listPageInfo } from "@/lib/list-browse";
import Link from "next/link";
import { removeSetCompletionWish, updateSetCompletionPreferences } from "@/app/wishlist/set-completion-actions";
import { SubmitButton } from "@/components/feedback/SubmitButton";
import { filterButtonClass } from "@/components/filterStyles";
import { collectorFinishLabels } from "@/lib/collector";
import { prisma } from "@/lib/prisma";
import { countActiveCollectorWishes, listActiveCollectorWishes } from "@/lib/active-collector-wishes";

const setCompletionHref = "/wishlist?reason=sets";

export async function SetCompletionWishlist({
  ownerUserId,
  page,
  preview = false,
  allSaved = false,
  size = 25,
}: {
  ownerUserId: string;
  page?: string;
  preview?: boolean;
  allSaved?: boolean;
  size?: number;
}) {
  const pageSize = preview ? 5 : size;
  const total = preview ? 0 : allSaved ? await prisma.collectorWishlistItem.count({ where: { ownerUserId } })
    : await countActiveCollectorWishes(prisma, ownerUserId);
  const paging = listPageInfo(total, listPage(page), size);
  const slice = { skip: (paging.page - 1) * pageSize, take: pageSize };
  const wishes = allSaved ? await prisma.collectorWishlistItem.findMany({
    where: { ownerUserId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...slice,
  }) : await listActiveCollectorWishes(prisma, ownerUserId, slice);
  return (
    <section aria-labelledby="set-completion-heading" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="set-completion-heading" className="text-xl font-semibold">Set Completion</h2>
        {!preview && <Link href={allSaved ? setCompletionHref : setCompletionHref + "&saved=all"} className={filterButtonClass}>
          {allSaved ? "Show missing wishes" : "Manage all saved wishes"}
        </Link>}
        <Link href={preview ? setCompletionHref : "/collector"} className={filterButtonClass}>
          {preview ? "View all Set Completion wishes" : "Open Collector"}
        </Link>
      </div>
      <p className="text-sm text-[var(--app-muted)]">
        {preview ? "Recent Collector wishes, tracked separately from other reasons."
          : "Saved wishes appear while you need a matching copy. A requested printing also covers an overlapping grouped wish. You can change the accepted sets and finishes."}
      </p>
      {wishes.length === 0 ? <p className="rounded border border-[var(--app-border)] p-3 text-sm">
        {allSaved ? "No saved Set Completion wishes." : "No missing Set Completion wishes."}
      </p> : (
        <ul className="divide-y divide-[var(--app-border)] rounded border border-[var(--app-border)]">
          {wishes.map(wish => {
            const finish = collectorFinishLabels[wish.preferredFinish as keyof typeof collectorFinishLabels];
            return (
              <li key={wish.id} className="space-y-2 break-words p-3">
                <div className="flex flex-wrap justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-medium">{wish.cardName}</p>
                    <p className="text-sm text-[var(--app-muted)]">
                      <Link className="underline" href={{pathname: "/collector", query: {set: wish.setCode, view: wish.mode}}}>
                        {wish.setCode.toUpperCase()}
                      </Link>
                      {wish.mode === "grouped" ? " · Grouped card"
                        : wish.collectorNumber ? ` · #${wish.collectorNumber}` : " · Printing variant"}
                      {" · "}{finish} preferred
                      {wish.allowOtherSets && " · Other sets accepted"}
                      {wish.allowOtherFinishes && " · Other finishes accepted"}
                    </p>
                  </div>
                  <span className="shrink-0 text-sm">{allSaved ? "Saved target" : "Wanted 1"}</span>
                </div>
                {!preview && (
                  <details className="text-sm">
                    <summary className="cursor-pointer font-medium">Preferences for {wish.cardName}</summary>
                    <div className="mt-2 flex flex-wrap items-end gap-3">
                      <form action={updateSetCompletionPreferences} className="space-y-2">
                        <input type="hidden" name="wishId" value={wish.id} />
                        <label className="flex items-center gap-2">
                          <input type="checkbox" name="allowOtherSets" defaultChecked={wish.allowOtherSets} />
                          Allow another set
                        </label>
                        <label className="flex items-center gap-2">
                          <input type="checkbox" name="allowOtherFinishes" defaultChecked={wish.allowOtherFinishes} />
                          Allow a different finish
                        </label>
                        <SubmitButton className={filterButtonClass} pendingLabel="Saving…">Save preferences</SubmitButton>
                      </form>
                      <form action={removeSetCompletionWish}>
                        <input type="hidden" name="wishId" value={wish.id} />
                        <SubmitButton className={filterButtonClass} pendingLabel="Removing…"
                          confirmMessage="Remove this Set Completion wish?">Remove wish</SubmitButton>
                      </form>
                    </div>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {!preview && <ServerListPagination label="Set Completion wish pages" ariaLabel="Set Completion wish pages" path="/wishlist"
        query={{ reason: "sets", saved: allSaved ? "all" : undefined, pageSize: String(size) }} pageKey="setPage" page={paging} rememberSize />}
    </section>
  );
}
