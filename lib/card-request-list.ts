// The guest's request list, kept in the browser for one collection link.
// Pure helpers shared by the request controls and their tests.

export type RequestFinish = "NONFOIL" | "FOIL" | "ETCHED";

export type RequestListItem = {
  key: string;
  cardId: string;
  finish: RequestFinish | null;
  anyPrinting: boolean;
  quantity: number;
  /** Public copies listed when the guest added the card. */
  max: number;
  cardName: string;
  printing: string;
  imageSmall?: string;
};

export type RequestableRow = {
  cardId: string;
  requestCardId?: string;
  cardName: string;
  quantity: number;
  setCode?: string;
  collectorNumber?: string;
  foilStatus?: string | null;
  foil?: boolean;
  displayMode?: "exact" | "grouped";
  rollupPrinting?: boolean;
  printingCount?: number;
  locationBreakdown?: Array<{ foilStatus?: string | null }>;
  imageSmall?: string;
  imageUri?: string;
};

export const REQUEST_LIST_VERSION = 1;
export const REQUEST_LIST_MAX_ITEMS = 200;
export const REQUEST_LIST_MAX_QUANTITY = 999;

export function requestListStorageKey(username: string) {
  return `mtg-card-request:v${REQUEST_LIST_VERSION}:${username}`;
}

const finishLabels: Record<RequestFinish, string> = { NONFOIL: "Nonfoil", FOIL: "Foil", ETCHED: "Etched" };

function rowFinish(row: RequestableRow): RequestFinish | null {
  const finish = row.foilStatus ?? (row.foil ? "FOIL" : row.foil === false ? "NONFOIL" : null);
  if (!finish || !(finish in finishLabels)) return null;
  // A printing row that rolls up several finishes accepts any of them.
  if (row.rollupPrinting && row.locationBreakdown?.some((stack) => stack.foilStatus && stack.foilStatus !== finish))
    return null;
  return finish as RequestFinish;
}

/** What a list entry for this browser row would be, before a quantity. */
export function requestTargetForRow(row: RequestableRow) {
  const anyPrinting = row.displayMode === "grouped";
  const cardId = row.requestCardId || row.cardId;
  const finish = anyPrinting ? null : rowFinish(row);
  const printing = anyPrinting
    ? `Any printing${row.printingCount ? ` (${row.printingCount} listed)` : ""}`
    : [
        row.setCode ? `${row.setCode.toUpperCase()}${row.collectorNumber ? ` #${row.collectorNumber}` : ""}` : "",
        finish ? finishLabels[finish] : "Any finish",
      ].filter(Boolean).join(" · ");
  return {
    key: `${anyPrinting ? "any" : "exact"}:${cardId}:${anyPrinting ? "" : finish ?? "ANY"}`,
    cardId,
    finish,
    anyPrinting,
    max: Math.max(0, Math.min(row.quantity, REQUEST_LIST_MAX_QUANTITY)),
    cardName: row.cardName,
    printing,
    imageSmall: row.imageSmall || row.imageUri || undefined,
  };
}

export function clampQuantity(quantity: number, max: number) {
  if (!Number.isFinite(quantity)) return 1;
  return Math.max(1, Math.min(Math.trunc(quantity), Math.max(1, max), REQUEST_LIST_MAX_QUANTITY));
}

/** Add one copy, or the given quantity, of a row; never past what is listed. */
export function addToRequestList(items: RequestListItem[], row: RequestableRow, quantity = 1) {
  const target = requestTargetForRow(row);
  if (target.max < 1) return items;
  const existing = items.find((item) => item.key === target.key);
  if (existing)
    return items.map((item) =>
      item.key === target.key
        ? (() => {
            // Rows split by condition or language share one printing entry.
            const max = Math.max(item.max, target.max);
            return { ...item, ...target, max, quantity: clampQuantity(item.quantity + quantity, max) };
          })()
        : item,
    );
  if (items.length >= REQUEST_LIST_MAX_ITEMS) return items;
  return [...items, { ...target, quantity: clampQuantity(quantity, target.max) }];
}

export function setRequestQuantity(items: RequestListItem[], key: string, quantity: number) {
  if (quantity < 1) return items.filter((item) => item.key !== key);
  return items.map((item) => (item.key === key ? { ...item, quantity: clampQuantity(quantity, item.max) } : item));
}

export function requestListTotals(items: RequestListItem[]) {
  return {
    lines: items.length,
    cards: items.reduce((total, item) => total + item.quantity, 0),
  };
}

function isItem(value: any): value is RequestListItem {
  return (
    value &&
    typeof value.key === "string" &&
    typeof value.cardId === "string" &&
    typeof value.cardName === "string" &&
    typeof value.printing === "string" &&
    typeof value.anyPrinting === "boolean" &&
    (value.finish === null || value.finish in finishLabels) &&
    Number.isInteger(value.quantity) &&
    Number.isInteger(value.max)
  );
}

/** Read a saved list, dropping anything malformed rather than failing. */
export function parseStoredRequestList(raw: string | null): RequestListItem[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed?.items)) return [];
    const seen = new Set<string>();
    return parsed.items
      .filter(isItem)
      .filter((item: RequestListItem) => !seen.has(item.key) && seen.add(item.key))
      .slice(0, REQUEST_LIST_MAX_ITEMS)
      .map((item: RequestListItem) => ({ ...item, quantity: clampQuantity(item.quantity, item.max) }));
  } catch {
    return [];
  }
}

export function serializeRequestList(items: RequestListItem[]) {
  return JSON.stringify({ version: REQUEST_LIST_VERSION, items });
}

export function requestPayload(items: RequestListItem[], name: string, note: string, website: string, startedAt: number) {
  return {
    name,
    note,
    website,
    startedAt,
    lines: items.map((item) => ({
      cardId: item.cardId,
      finish: item.anyPrinting ? null : item.finish,
      anyPrinting: item.anyPrinting,
      quantity: item.quantity,
    })),
  };
}

export type RequestLineIssue = {
  position: number;
  requested: number;
  available: number;
  reason: "not_listed" | "not_enough";
};

/** Map the server's per-line problems back onto list entries. */
export function issuesByKey(items: RequestListItem[], issues: RequestLineIssue[]) {
  const result = new Map<string, RequestLineIssue>();
  for (const issue of issues) {
    const item = items[issue.position];
    if (item) result.set(item.key, issue);
  }
  return result;
}

/** Apply the fix offered for a problem line: lower to what is left, or remove. */
export function resolveIssue(items: RequestListItem[], key: string, issue: RequestLineIssue) {
  if (issue.reason === "not_listed" || issue.available < 1) return items.filter((item) => item.key !== key);
  return items.map((item) =>
    item.key === key ? { ...item, max: issue.available, quantity: Math.min(item.quantity, issue.available) } : item,
  );
}

/** Plain text a guest can copy for their own records. */
export function requestListText(items: RequestListItem[]) {
  return items.map((item) => `${item.quantity} ${item.cardName} — ${item.printing}`).join("\n");
}
