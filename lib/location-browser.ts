import { listPage, listPageInfo, listPageSize } from "./list-browse";

export type BrowsableLocation = {
  id: string;
  name: string;
  path: string;
  parentLocationId?: string | null;
  type?: string | null;
  active?: boolean;
  quantity?: number;
  remainingSpace?: number | null;
};

export type LocationBrowseParams = {
  q?: string;
  parent?: string;
  page?: string;
  treePage?: string;
  pageSize?: string;
  edit?: string;
  selected?: string;
  panel?: string;
  view?: string;
  type?: string;
  space?: string;
  status?: string;
};

export const LOCATION_PAGE_SIZE = 25;

// Input MUST already be restricted to locations the viewer may manage.
// Keep the full hierarchy for paths/counts, but bound the rendered cards/tree.
export function browseLocations<T extends BrowsableLocation>(
  locations: T[],
  params: LocationBrowseParams,
) {
  const byId = new Map(locations.map((location) => [location.id, location]));
  const children = new Map<string | null, T[]>();
  for (const location of locations) {
    const parent =
      location.parentLocationId && byId.has(location.parentLocationId)
        ? location.parentLocationId
        : null;
    const group = children.get(parent) ?? [];
    group.push(location);
    children.set(parent, group);
  }
  const parent = params.parent ? byId.get(params.parent) : undefined;
  const branchIds = new Set<string>();
  const queue = parent ? [parent] : [];
  for (let index = 0; index < queue.length; index++) {
    const location = queue[index];
    if (branchIds.has(location.id)) continue;
    branchIds.add(location.id);
    queue.push(...(children.get(location.id) ?? []));
  }
  const query = params.q?.trim().toLocaleLowerCase() ?? "";
  const matches = locations.filter(
    (location) =>
      (!params.parent || branchIds.has(location.id)) &&
      (!params.type || location.type === params.type) &&
      (params.status !== "active" || location.active !== false) &&
      (params.status !== "inactive" || location.active === false) &&
      (params.space !== "available" || (location.remainingSpace ?? 0) > 0) &&
      (params.space !== "full" || location.remainingSpace === 0) &&
      (params.space !== "unknown" || location.remainingSpace == null) &&
      (params.space !== "empty" || location.quantity === 0) &&
      (!query ||
        `${location.path} ${location.type ?? ""}`
          .toLocaleLowerCase()
          .includes(query)),
  );
  const size = listPageSize(params.pageSize, LOCATION_PAGE_SIZE);
  const list = listPageInfo(matches.length, listPage(params.page), size);
  const page = list.page;
  const treeNodes =
    params.parent && !parent ? [] : (children.get(parent?.id ?? null) ?? []);
  const tree = listPageInfo(treeNodes.length, listPage(params.treePage), size);
  const treePage = tree.page;
  const breadcrumbs: T[] = [];
  const visited = new Set<string>();
  let current = parent;
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    breadcrumbs.unshift(current);
    current = current.parentLocationId
      ? byId.get(current.parentLocationId)
      : undefined;
  }
  return {
    parent,
    breadcrumbs,
    page,
    treePage,
    total: matches.length,
    matches,
    list,
    tree,
    pages: list.totalPages,
    treeTotal: tree.total,
    treePages: tree.totalPages,
    items: matches.slice((page - 1) * size, list.to),
    treeItems: treeNodes.slice((treePage - 1) * size, tree.to),
  };
}

export function locationBrowseHref(
  params: LocationBrowseParams,
  changes: Partial<LocationBrowseParams> = {},
) {
  const next = { ...params, ...changes };
  const query = new URLSearchParams();
  for (const key of [
    "q",
    "parent",
    "page",
    "treePage",
    "pageSize",
    "edit",
    "selected",
    "panel",
    "view",
    "type",
    "space",
    "status",
  ] as const) {
    if (next[key]) query.set(key, next[key]);
  }
  return `/locations${query.size ? `?${query}` : ""}#normal-locations`;
}

// The caller supplies only authorized locations. Explicit unknown selections
// stay empty rather than silently showing a different owner's/requested item.
export function selectedBrowseLocation<T extends BrowsableLocation>(
  locations: T[],
  browser: ReturnType<typeof browseLocations<T>>,
  params: LocationBrowseParams,
) {
  const id = params.selected || params.edit;
  return id
    ? locations.find((location) => location.id === id)
    : browser.items[0];
}
