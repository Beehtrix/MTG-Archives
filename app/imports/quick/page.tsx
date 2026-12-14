import { InventoryLocationKind } from "@prisma/client";
import { Nav } from "@/components/Nav";
import { ImportTaskNav } from "@/components/ImportTaskNav";
import { QuickAddCards } from "@/components/QuickAddCards";
import { requireLogin } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getLocationsForOwner } from "@/lib/inventory-locations";
import { getStorageLocations } from "@/lib/storage-summary";
import { filterPanelClass } from "@/components/filterStyles";

export const dynamic = "force-dynamic";

export default async function QuickAddPage() {
  const user = await requireLogin();
  const locations = user.playerId
    ? (await getLocationsForOwner(prisma, user.playerId)).filter(
        (location) => location.active && location.kind === InventoryLocationKind.NORMAL && !location.systemManaged,
      )
    : [];
  const storageLocations = locations.length ? await getStorageLocations(prisma, locations) : [];
  return <main className="min-w-0 space-y-4 p-3 sm:p-6">
    <Nav />
    <ImportTaskNav selected="quick" />
    <section aria-labelledby="quick-add-title" className={filterPanelClass + " space-y-3 p-3 sm:p-4"}>
      <div>
        <h1 id="quick-add-title" className="collection-heading">Quick add</h1>
        <p className="text-sm text-[var(--app-muted)]">
          Choose a location once, type a card name, then pick the printing. Each pick is saved to Inventory right away.
        </p>
      </div>
      {user.playerId
        ? <QuickAddCards userId={user.id} locations={storageLocations} />
        : <p role="status">Your account is not linked to an inventory owner, so cards cannot be added. Ask an administrator to link it.</p>}
    </section>
  </main>;
}
