import { ListPagination } from "./ListPagination";
import { listPageSizes, type listPageInfo } from "@/lib/list-browse";

export function ServerListPagination({
  label, ariaLabel, path, query, page, pageKey = "page", anchor = "", rememberSize = false, clientNavigation = false,
}: {
  label: string;
  ariaLabel?: string;
  path: string;
  query: Record<string, string | string[] | undefined>;
  page: ReturnType<typeof listPageInfo>;
  pageKey?: string;
  anchor?: string;
  rememberSize?: boolean;
  clientNavigation?: boolean;
}) {
  function href(nextPage: number, size?: number) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      for (const entry of Array.isArray(value) ? value : [value]) {
        if (entry) params.append(key, entry);
      }
    }
    if (nextPage <= 1) params.delete(pageKey);
    else params.set(pageKey, String(nextPage));
    if (size !== undefined) {
      params.set("pageSize", String(size));
      params.delete("page");
      params.delete("treePage");
    }
    return path + (params.size ? "?" + params.toString() : "") + anchor;
  }
  const sizes = rememberSize
    ? Object.fromEntries(listPageSizes.map(size => [size, href(1, size)]))
    : undefined;
  return <ListPagination label={label} ariaLabel={ariaLabel} page={page}
    links={{ previous: href(page.page - 1), next: href(page.page + 1), sizes, clientNavigation }} />;
}
