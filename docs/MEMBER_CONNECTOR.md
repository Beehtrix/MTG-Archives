# MTG Archives in ChatGPT

Open **Settings → Connections** on the archive to find the server URL and client ID. After adding the server, sign in with the archive account you want to use. Grant archive read access to ask questions. Check **Allow ChatGPT to make changes** if you also want it to act. Existing scan connections can request the expanded permissions by reconnecting.

| Ask ChatGPT | What it can do |
| --- | --- |
| “Where are all my Lightning Bolts? Which boxes have room?” | Search exact names or printings, count matching copies across pages, show owners, locations and sections, and check capacity after pending scans using your scan or move defaults. |
| “What is my collection worth? What about this foil?” | Estimate collection, location or card value using your pricing provider. Collection totals show copies without a usable USD price. |
| Does my mana base support the spells in this deck? | Analyze the same mana curve and land-source counts shown on Deck analysis, with or without commanders. Inspect individual printings to trace the totals and identify missing catalog data. |
| “Which copies should I pull for this deck?” | Read deck plans, plan a card hunt, create a private deck, add a printing and commit physical copies. |
| “What do I still need from this set or deck?” | Calculate deck needs, browse manual wishes and public wishlists, find missing set targets, and update your own wishes. |
| “Which sets do I already have cards from?” | Browse the owned Collector set directory with counts of English copies and distinct printings, then check completion for a chosen set. |
| “Is this wish already in an accepted trade? Who else has it?” | Read wishlist quantities, alternative partners, public stock, both sides of a trade and its current status. |
| “Offer one of these cards to Sam.” | Prepare card proposals and counters, accept, decline or cancel a proposal, or confirm your side of an actual physical exchange. Each participant confirms separately. |
| “Give this copy to Alex.” | Show eligible stock and recipients, record a handoff and look up its history. |
| “Which guest requests are waiting? Can I pull the cards for the oldest one?” | List requests sent to your collection, compare requested quantities with current public stock, and plan a Card Hunt from the request ID. Update its status when you are ready. |
| “Add these copies to my box.” | Create storage, add copies, move stock between locations or sections, or delete a selected stack. |
| Which notifications go to email? | Read and edit personal trade and Wishlist digest preferences for in-app, email and webhook delivery. Guest card-request email has its own switch. |
| “How did our league score? Which rows failed in my import?” | Read games, standings, import status and row messages, check notifications and update workflow defaults. |
| “Mark my current inbox read.” | Read the unread count with `list_notifications`, then pass its `before` cutoff to `mark_inbox_read`. Later arrivals stay unread. |

## Questions across inventory, catalog and decks

Set Completion wishes keep their saved set and finish preferences. A matching copy hides the wish from missing targets in the personal Wishlist, the shared Wishlist and ChatGPT. The wish returns after the last match leaves. A more specific missing variant covers a compatible grouped request for the same card and set.

Ask which Commander decks in your Cube folder still need a bracket. Browse your own folders with `list_deck_folders`, then pass the folder ID, format and a null bracket to `list_decks`. A null tag finds untagged decks. Folder counts cover direct children. Published-deck searches support tags and brackets across visible decklists.

Ask which sections contain the most copies matching a set and card type, or how languages and finishes are distributed across those sections. ChatGPT can use `summarize_inventory` for totals over all matching stacks, then `search_inventory` with the same filters for the physical lots. A section is identified by its location and section label together. These counts describe recorded stock, including reserved copies. Availability for a move, deck commitment or trade is checked by its own workflow.

For deck questions, `list_deck_cards` can include rules text, face data, mana costs, types and color identity for resolved printings. An unresolved row remains visible with its decklist name and quantity. `search_catalog` accepts set, type and Oracle ID filters and can find candidates without a name. Each tool returns a continuation when more results are available.

The [plugin coverage tracker](https://github.com/sefaction/MTG-Archives/issues/1312) includes member workflows, explicitly authorized administrator workflows and verification in ChatGPT. Server tool discovery and the tools enabled in a particular ChatGPT workspace can differ. Workspace owners can check for tool changes in the plugin settings. [ChatGPT custom MCP server guide](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)

## Personal Bulk Cleanup

Ask which excess copies you can pull from the fewest sections or which high-numbered boxes to empty first. ChatGPT can page through the same cleanup plan as the site, exclude locations or sections, and read excess scans from your own batch in physical order. A write-enabled connection can change how many copies to keep and whether deck copies count. After pulling the cards, use the recording workflow below.

## Reading past price alerts

Ask which owned printings contributed the largest changes to a daily price digest, how many copies were counted, or which earlier alerts were corrected. ChatGPT can find your dated digests and page through their stored movements and retractions. Each record reports the provider, finish, currency and time of capture. If a digest retained only its largest movements, the remaining individual movements cannot be reconstructed from that digest. Catch-up digests use the quantities owned when the worker generated them.

## Sample hands and opening odds

Ask to deal a hand from your deck or a published deck. Reuse its seed on the Sample Hands page to see the same draw. ChatGPT can simulate a London mulligan, let you choose the exact copies to put on the bottom, and draw after you keep. The simulation includes the mainboard, with commanders in the command zone and sideboards and maybeboards excluded.

For questions like "What are the odds of opening at least two lands?", ChatGPT can calculate the probability without replacement before mulligans, using up to seven cards. You can also pick specific deck rows. A spell with a land face counts as land-capable. Unknown card types produce lower and upper bounds. Chat simulations support up to 50,000 playable copies, 25 mulligans and 500 additional draws per request. The odds calculation works directly from quantities.

## Confirming changes

For trade actions, partner wishlist activity, gifts, deck commitments and inventory deletion, ChatGPT shows the affected members, cards and quantities. Confirm in the following chat message. A preview expires after ten minutes. A change to the reviewed facts requires a new preview. Retrying a successful confirmation during that window returns its receipt. Claiming a physical exchange requires the member to say that the cards changed hands.

The MCP client presents the summary and collects the chat reply. The server checks the grant, the permitted participant, the signed preview and current records before applying the change. **Settings → Connections → Revoke access** ends that connection.

## Administrator account directory

An administrator can ask which accounts are active or disabled, which have the administrator role, or which player is linked to an account. ChatGPT requests `archive:read` and `admin:users:read` for `list_admin_accounts`. Enable Admin Mode in the archive and check the directory permission on the consent page. Settings ? Connections shows the grant and its revocation control. The directory returns usernames, display names, roles, active status and linked players. Separate permissions govern personal archive changes and all-user scan review.

## Administrator notification delivery health

An administrator can ask how many deliveries are pending, sending, sent or failed, filter by transport and status, and inspect a job's recorded attempts. Connect with Admin Mode enabled and check the notification delivery health permission. Settings > Connections shows the grant and lets you revoke it.

The queue tools require `archive:read` and `admin:deliveries:read`. The counts cover the entire selected transport. Jobs are paged newest-created first, and attempts are paged newest attempt first. ChatGPT receives status, counts and timestamps. The administrator can open Notification delivery on the site for diagnostic details and retry controls. The standard application migration makes the new scope available for consent.

## Exporting a decklist

Ask ChatGPT to export one of your decks or a published deck by name. The download uses the same text as the deck page and preserves sections, quantities, names and known printings. Ordinary lists also appear in chat. Large lists use the complete download link. Open a private download while signed in as its owner.

## Organizing a deck library

ChatGPT can read an owned ordinary deck's assigned tags and bracket, current decklist revision, installed Commander bracket rules and matching Game Changers. Match results include quantities and deck sections so sideboard and maybeboard cards can be treated appropriately. Empty rules metadata or an unresolved printing calls for additional evidence. Use the full decklist and the owner's play intent when making a recommendation.

Ask to add or remove tags, assign or clear a bracket, or organize several decks together. The preview shows each proposed change and reason. ChatGPT can submit up to twelve decks per preview and can prepare more previews for a larger library. Changes are applied together after confirmation and checked against the reviewed decklists. League decks follow their own workflow.

## Recording a Bulk Cleanup pull

After you physically pull excess copies, ChatGPT can record a move to a bulk box or section, a removal, or a gift or immediate trade with another member or a named external recipient. Enable personal Bulk Cleanup and authorize archive changes. Review the printing, source section, quantity and destination for each selection before confirming. The archive checks your current excess-copy plan, including its pull strategy, holds and exclusions. If the selection changes, request a fresh preview. Applied actions and recorded rejections appear in Card Hunt under Recent cleanup history.

## Personal price alerts

Ask ChatGPT to read or change your daily price digest settings, including the provider, finish, currency, price type and movement thresholds. For example, ask to use a 15% threshold for foil cards and keep the minimum prior price at USD 2. The percentage rule also needs the percent or either threshold mode. Changes apply to pending imports. Turning alerts on after a pause begins a new subscription window. You can review the same settings on the Price alerts page.

## Workflows still on the site

Use the site for file uploads, physical scanner controls, advanced deck editing and playtesting, whole-deck trade proposals and receipt settings, league setup and score entry, scan-batch cleanup, delivery destinations and test sends, passwords and account security. Member operations do not confer administration privileges. The existing scan-review tools and their separate permissions are described in the [scan review guide](CHATGPT_BATCH_REVIEW.md).

The standard database migration expands the existing grant scope constraint. The server URL, OAuth client ID and installation settings carry forward.

## Organize Deck Library folders

Ask ChatGPT to create, rename or move one of your folders, file a deck, or delete a folder. It previews the change before asking for confirmation. Deleting a folder moves its direct decks and child folders to its parent, or to the library root. For five minutes you can undo your latest eligible folder move or deletion from ChatGPT or the Deck Library. A changed or expired selection requires a fresh review.
