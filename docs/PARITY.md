# Feature parity map

Shared user-facing patterns, the code that implements each, and the pages that
should offer it. Used by the parity check in [WORK_QUEUE.md](WORK_QUEUE.md).
Update this file when a PR adds a reusable pattern or closes a gap.

**Card lists** means: Inventory, league inventory, public inventory, Wishlist,
public wishlist, deck editor, Card Hunt, Pull, Collector and Trades.

| Pattern | Reference implementation | Should be on | Known gaps (December 10, 2026) |
|---|---|---|---|
| Bulk select and actions | `components/InventoryBrowser.tsx` selection bar, "select all matching" | Card lists the owner can edit | Owner Wishlist supports selection across pages, editing manual wishes, removal with undo and export. Deck editor has its own copy. Trades, Card Hunt and Collector have none. |
| Filter panel synced to the URL | `InventoryAdvancedSearch` + `InventoryWorkspace`, `updateBrowseQuery` | Card lists, deck library, Locations | Three URL-sync implementations (`updateBrowseQuery`, `useBrowseQuery`, `LocationBrowseFilters`); owner Wishlist and Trades use plain forms |
| Server-side sort | `inventorySortNavigation` | Card lists, deck library, Trades | Owner Wishlist uses the shared browser with server-side sort in table and binder. Deck library sorts on the client and Trades has no sort. |
| Card-name search with keyboard list | `CardNameSearch` and `/api/cards/search` | Every card-name lookup | Inventory, public lists, Wishlist, Decks, single-card add, Trades and League use the shared keyboard control. Each workflow retains its existing visibility and selection rules. |
| Card detail drawer | `components/CardDetailDrawer.tsx` | Card lists | Wishlist, Trades, Inventory, deck editor, Card Hunt, Pull and Collector use the drawer. Personal collection details appear in private Archive workflows. Public lists and League retain their scoped data. |
| Printing / edition picker | `PrintingPicker` | Deck rows, Card Hunt, League season, scan review, owner Wishlist | Deck, Hunt, League, scan review and both owner Wishlist printing-change forms use the shared picker. |
| Pagination and page size | `ServerListPagination`, `ListPagination` | Every long list | Locations, owner Wishlist, trade history, import history, scan batches, Card requests and Notifications share the pager and remember the account's page size. Inventory retains its workspace controls and infinite browsing. |
| View modes (Compact / Table / Binder) | `CardViewSwitch`, `useCardView` (`WorkflowDefaults.tsx`) | Card lists | Deck editor maps the account default to its equivalent view and offers a separate spoiler view; Card Hunt, Trades, Collector have no switch |
| Saved per-account display choices | `AccountViewPreferences` and `WorkflowDefaultsProvider` | Columns, card size, layouts, default views | Inventory and Wishlist columns and card sizes, Hunt layout and deck view follow the signed-in viewer. Settings can import previous browser choices. |
| Pasted card and face names | `lib/card-face-name.ts` | Deck import and Card Hunt list planning and confirmation | Both recognize the full card name or a complete face name |
| Finish / foil display | `InventoryBrowser` | Every card surface | Wishlist ignores finish |
| Price formatting | `formatMoney` in `lib/format-money.ts` | Everywhere a price shows | Shared across Dashboard, Wishlist, Decks, Pricing, Inventory, public card lists, Trades and pricing notifications. |
| Confirm before destructive actions | `confirmAction` and `SubmitButton` | Deletes, irreversible changes and discarding edits | Deck, playtest, storage layout and owner Wishlist removal use shared browser confirmation. The conflict-safe undo work remains in #1167. |
| Undo after a change | in-place undo in `AcquisitionCapture` | Moves and deletes in Inventory, decks, Wishlist, Locations | Inventory and Locations can undo the latest physical storage move for five minutes. Single and bulk manual Wishlist removals also support five-minute undo. Inventory and Locations offer five-minute undo for selected, matching, and location-wide stock removal. Deck and inventory removal gaps remain. Deck Library restores folder moves and deletions (#1219). Individual Inventory deletion and its historical references can also be restored (#1220). Locations supports parent moves and unused-location deletion (#1223, #1225). Deck Library restores ordinary deleted lists (#1227). |
| Blocked actions explain themselves | `ActionRequirements` (`components/ActionRequirements.tsx`) | Every primary action that can be disabled: start, add to Inventory, commit, import | Scan setup Start and the scan Inventory step list every unmet requirement with a fix button (December 13, 2026). The paired token/art review (#1299), CSV import commit, Card Hunt and Bulk Cleanup still use disabled buttons with separate or no explanation. |
| Scan batch layout | `AcquisitionBatchProgress` strip and the Capture · Review · Send to bulk · Inventory · Batch tabs in `AcquisitionCapture` | Ordinary and paired scan batches | Ordinary batches show the stage, one Next step, filtering counts and per-card excess badges (December 13, 2026). Paired token/art review keeps the older seven tabs (#1299). |
| Guest card request | `CardRequestProvider` and `CardRequestRowControl` (`components/CardRequestList.tsx`), `POST /api/public/inventory/<username>/requests` | A member's personalized public Inventory link when the owner turns on card requests | Table, compact and binder views and the card drawer have Add controls; the list persists in the browser (December 13, 2026, #1302). Intentionally absent from the combined public Inventory, public Wishlist and public decks: a request goes to one owner. Owners work requests in Card requests (`/card-requests`) with New, In progress, Done and Declined, a notification and an optional email; **Open in Card Hunt** plans the request's exact printings and finishes (any-printing lines match the card) and moves a new request to In progress. |
| Loading states | `feedback/BrowseLoading`, `SubmitButton` and `BrowseSubmitButton` | Long-running pages, lookups and actions | Wishlist, public Wishlist, Trades, Locations, Imports, Card Hunt, Collector and Notifications share route loading feedback. Native GET searches and server actions use their corresponding submit controls. |
| CSV export | `buildCsv` in `lib/list-csv.ts` | Inventory, owner Wishlist, trade history, Locations | Filtered and selected exports share CSV quoting and formula protection. Decks also offers an importable text decklist. |
| Phone layout | `InventoryWorkspace` + phone column defaults | Every key workflow | Owner Wishlist uses phone column defaults. Table, binder, editing and keyboard lookup passed at 390 pixels. Deck editor, Trades and Locations still need separate coverage. |

Intentional differences: public pages never show private stock, prices the
owner hid, or edit controls; league views follow league rules for what can be
committed.
