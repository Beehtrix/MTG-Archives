import { getAccessScope, requireLogin } from "@/lib/auth";
import { buildCsv, csvDownload } from "@/lib/list-csv";
import { browseLocations } from "@/lib/location-browser";
import { readLocationStock } from "@/lib/location-browser-stock";
import { prisma } from "@/lib/prisma";

export async function GET(request: Request) {
  const user = await requireLogin();
  const scope = await getAccessScope(user);
  const params = Object.fromEntries(new URL(request.url).searchParams);
  const { locationsWithPaths, quantityByLocation } = await readLocationStock(
    prisma,
    scope?.mode === "admin" ? null : (user.playerId ?? ""),
  );
  const decks = params.view === "decks";
  const list = browseLocations(
    locationsWithPaths.filter(
      (location) => location.kind === (decks ? "DECK" : "NORMAL"),
    ),
    decks ? { q: params.q } : params,
  );
  return csvDownload(
    decks ? "deck-locations.csv" : "locations.csv",
    buildCsv(
      [
        "Owner",
        "Location",
        "Kind",
        "Type",
        "Status",
        "Copies",
        "Entries",
        "Remaining space",
      ],
      list.matches.map((location) => [
        location.ownerPlayer.displayName,
        location.path,
        location.kind,
        location.type,
        location.active ? "Active" : "Inactive",
        location.quantity,
        quantityByLocation[location.id]?.entries ?? 0,
        location.remainingSpace,
      ]),
    ),
  );
}
