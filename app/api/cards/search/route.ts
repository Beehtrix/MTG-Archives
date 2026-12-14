import { NextRequest } from "next/server";
import { GET as inventory } from "@/app/api/inventory/filter-suggestions/route";
import { GET as publicInventory } from "@/app/api/public/inventory/filter-suggestions/route";
import { GET as memberInventory } from "@/app/api/public/inventory/[username]/filter-suggestions/route";
import { GET as publicWishlist } from "@/app/api/public/wishlist/[username]/filter-suggestions/route";
import { GET as catalog } from "@/app/api/decks/card-search/route";
import { GET as catalogNames } from "@/app/api/cards/names/route";
import { GET as leagueDeck } from "@/app/api/league/card-search/route";
import { GET as seasonPrintings } from "@/app/api/league/season-printings/route";
import { GET as trade } from "@/app/api/trades/inventory-search/route";
import { GET as seasonTrade } from "@/app/api/league/[leagueId]/trade-stock/route";

export const dynamic = "force-dynamic";

// Route each search to the existing workflow's authorization and projection.
// Only the server chooses the handler. Never forward a client-supplied URL.
export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const p = url.searchParams;
  const scope = p.get("searchScope");
  const username = p.get("member") ?? "";
  const leagueId = p.get("leagueId") ?? "";
  if (["leagueInventory", "leagueDeck", "season", "seasonTrade"].includes(scope ?? "") && !leagueId) {
    return Response.json({ error: "League required." }, { status: 400 });
  }
  p.delete("public");
  p.set("kind", "cardName");
  if (scope !== "leagueInventory" && scope !== "leagueDeck" && scope !== "season" && scope !== "seasonTrade") p.delete("leagueId");
  const scoped = new NextRequest(url, { headers: request.headers, signal: request.signal });
  const member = { params: Promise.resolve({ username }) };
  let response: Response;
  switch (scope) {
    case "inventory": case "leagueInventory": response = await inventory(scoped); break;
    case "publicInventory": response = await publicInventory(scoped); break;
    case "memberInventory": response = await memberInventory(scoped, member); break;
    case "publicWishlist": response = await publicWishlist(scoped, member); break;
    case "catalog": response = await catalog(scoped); break;
    case "catalogNames": response = await catalogNames(scoped); break;
    case "leagueDeck": response = await leagueDeck(scoped); break;
    case "season": response = await seasonPrintings(scoped); break;
    case "trade": response = await trade(scoped); break;
    case "seasonTrade": response = await seasonTrade(scoped, { params: Promise.resolve({ leagueId }) }); break;
    default: return Response.json({ error: "Unknown card search." }, { status: 400 });
  }
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
