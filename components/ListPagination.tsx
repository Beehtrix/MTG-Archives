"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { saveListPageSize } from "@/app/list-preferences/actions";
import { cn, filterButtonClass, filterSelectClass } from "./filterStyles";
import { listPageSizes } from "@/lib/list-browse";

type Page = ReturnType<typeof import("@/lib/list-browse").listPageInfo>;
type Navigation = {
  previous: string;
  next: string;
  sizes?: Record<number, string>;
  clientNavigation?: boolean;
};

type Props = { label: string; page: Page; ariaLabel?: string } & (
  | { onPage: (page: number) => void; onSize: (size: number) => void; links?: never }
  | { links: Navigation; onPage?: never; onSize?: never }
);

export function ListPagination({ label, ariaLabel, page, onPage, onSize, links }: Props) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const button = cn(filterButtonClass, "shrink-0 whitespace-nowrap");

  async function changeSize(size: number) {
    if (onSize) return onSize(size);
    const href = links?.sizes?.[size];
    if (!href) return;
    setSaving(true);
    setError("");
    try {
      await saveListPageSize(size);
      if (links?.clientNavigation) {
        router.push(href, { scroll: false });
        setSaving(false);
      } else {
        window.location.assign(href);
      }
    } catch {
      setError("Could not save the page size. Try again.");
      setSaving(false);
    }
  }

  function control(text: string, target: number, href?: string) {
    const disabled = target < 1 || target > page.totalPages;
    if (href && !disabled) {
      return links?.clientNavigation ? <Link className={button} href={href} scroll={false}>{text}</Link>
        : <a className={button} href={href}>{text}</a>;
    }
    return <button type="button" disabled={disabled} className={button}
      onClick={() => onPage?.(target)}>{text}</button>;
  }
  return (
    <nav
      aria-label={ariaLabel ?? `${label} pagination`}
      className="flex flex-wrap items-center gap-2 py-2 text-sm"
    >
      <span className="app-muted mr-auto" role="status">
        {page.from}–{page.to} of {page.total}
      </span>
      {(onSize || links?.sizes) && <label className="flex shrink-0 items-center gap-2 whitespace-nowrap">
        Rows per page
        <select
          className={filterSelectClass}
          value={page.pageSize}
          disabled={saving}
          onChange={(event) => void changeSize(Number(event.target.value))}
        >
          {listPageSizes.map((size) => (
            <option key={size} value={size}>
              {size}
            </option>
          ))}
        </select>
      </label>}
      {control("Previous", page.page - 1, links?.previous)}
      <span className="whitespace-nowrap">
        Page {page.page} of {page.totalPages}
      </span>
      {control("Next", page.page + 1, links?.next)}
      {error && <span role="alert">{error}</span>}
    </nav>
  );
}
