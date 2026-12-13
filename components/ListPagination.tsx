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

type Props = { label: string; page: Page; ariaLabel?: string; summary?: string; previousLabel?: string; nextLabel?: string } & (
  | { onPage: (page: number) => void; onSize?: (size: number) => void; links?: never }
  | { links: Navigation; onPage?: never; onSize?: never }
);

export function ListPageSizeSelect({ value, onChange, disabled, ariaLabel }: {
  value: number; onChange: (size: number) => void; disabled?: boolean; ariaLabel?: string;
}) {
  return <select className={filterSelectClass} value={value} disabled={disabled} aria-label={ariaLabel}
    onChange={event => onChange(Number(event.target.value))}>
    {listPageSizes.map(size => <option key={size} value={size}>{size}</option>)}
  </select>;
}

export function ListPagination({ label, ariaLabel, page, onPage, onSize, links, summary, previousLabel = "Previous", nextLabel = "Next" }: Props) {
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
      {!summary && <span className="app-muted mr-auto" role="status">
        {page.from}–{page.to} of {page.total}
      </span>}
      {(onSize || links?.sizes) && <label className="flex shrink-0 items-center gap-2 whitespace-nowrap">
        Rows per page
        <ListPageSizeSelect value={page.pageSize} disabled={saving} onChange={changeSize} />
      </label>}
      {control(previousLabel, Math.min(page.page - 1, page.totalPages), links?.previous)}
      <span role={summary ? "status" : undefined}>
        {summary ?? `Page ${page.page} of ${page.totalPages}`}
      </span>
      {control(nextLabel, page.page + 1, links?.next)}
      {error && <span role="alert">{error}</span>}
    </nav>
  );
}
