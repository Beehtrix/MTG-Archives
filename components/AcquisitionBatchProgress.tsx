"use client";
import type { MouseEvent } from "react";
import type { AcquisitionBatchCounts, AcquisitionBatchStage, AcquisitionNextStep } from "@/lib/acquisition-batch-progress";
import type { AcquisitionReviewFilter } from "@/lib/acquisition-review-display";
import { filterButtonClass as button, filterPrimaryButtonClass as primary } from "./filterStyles";

const stages: { key: AcquisitionBatchStage; label: string }[] = [
  { key: "capture", label: "Scan" },
  { key: "review", label: "Review" },
  { key: "inventory", label: "Add to Inventory" },
  { key: "done", label: "Done" },
];
const format = (count: number) => count.toLocaleString("en-US");

/** Where the batch is, the one recommended next action, and counts that
 * filter the saved cards. Rendered in the sticky scan toolbar. */
export function AcquisitionBatchProgress({ stage, paused, next, counts, filter, onNext, onFilter, pages, nextHref, scanner, excess = null, onBulk, onInventory, waitingFilter }: {
  stage: AcquisitionBatchStage;
  paused: boolean;
  next: AcquisitionNextStep;
  counts: AcquisitionBatchCounts;
  filter: AcquisitionReviewFilter;
  onNext: (step: AcquisitionNextStep) => void;
  onFilter: (filter: AcquisitionReviewFilter) => void;
  pages: number;
  nextHref: string;
  scanner: boolean;
  /** Excess scans headed for a Bulk Box; null when bulk cleanup is off. */
  excess?: number | null;
  onBulk?: () => void;
  onInventory?: () => void;
  waitingFilter?: { active: boolean; select: () => void };
}) {
  const current = stages.findIndex(item => item.key === stage);
  const stageLabel = (key: AcquisitionBatchStage, label: string) =>
    key === "capture" ? paused ? "Paused" : scanner ? "Scan" : "Capture" : label;
  const chips: { filter: AcquisitionReviewFilter; label: string; count: number; tone: string; hideZero?: boolean }[] = [
    { filter: "awaiting", label: "to review", count: counts.toReview, tone: "bg-amber-400" },
    { filter: "awaiting", label: "waiting on batch", count: counts.waiting, tone: "bg-violet-500", hideZero: true },
    { filter: "ready", label: "ready to add", count: counts.ready, tone: "bg-sky-500" },
    { filter: "added", label: "added", count: counts.added, tone: "bg-emerald-500" },
    { filter: "ignored", label: "ignored", count: counts.ignored, tone: "bg-slate-400" },
  ];
  const href = next.kind === "new-batch" ? nextHref : next.kind === "inventory" || next.kind === "waiting" ? "#scan-inventory"
    : next.kind === "review" ? "#scan-review" : next.kind === "bulk" ? "#scan-bulk" : "#scan-capture";
  function follow(event: MouseEvent<HTMLAnchorElement>) {
    if (next.kind === "new-batch") return;
    event.preventDefault();
    onNext(next);
  }
  return <section aria-label="Batch progress" className="mt-2 space-y-2 border-t border-[var(--app-border)] pt-2 min-w-0" data-stage={stage}>
    <ol aria-label="Batch stages" className="hidden sm:flex flex-wrap items-center gap-1 text-xs">
      {stages.map((item, index) => <li key={item.key} aria-current={index === current ? "step" : undefined}
        className={"flex items-center gap-1 " + (index === current ? "font-semibold text-[var(--app-text)]" : "text-[var(--app-muted)]")}>
        <span aria-hidden="true" className={"inline-flex h-5 w-5 items-center justify-center rounded-full border text-[10px] " +
          (index < current ? "border-emerald-500/60 bg-emerald-500/15 text-emerald-500"
            : index === current ? paused ? "border-amber-500 bg-amber-500/20 text-amber-500" : "border-[var(--app-accent)] bg-[var(--app-accent-soft)]"
            : "border-[var(--app-border)]")}>{index < current ? "✓" : index + 1}</span>
        {stageLabel(item.key, item.label)}
        {index < stages.length - 1 && <span aria-hidden="true" className="mx-1 text-[var(--app-muted)]">→</span>}
      </li>)}
    </ol>
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="text-xs font-semibold sm:hidden">Step {current + 1} of {stages.length}: {stageLabel(stages[current].key, stages[current].label)}</span>
      <a className={primary + " inline-flex max-w-full text-sm whitespace-normal"} href={href} onClick={follow}
        data-next-step={next.kind}>{next.label}</a>
      {next.kind === "bulk" && onInventory && <a className={button + " inline-flex max-w-full text-sm whitespace-normal"} href="#scan-inventory"
        onClick={event => { event.preventDefault(); onInventory(); }}>Add all to Inventory instead</a>}
      <p className="min-w-0 flex-1 basis-60 text-xs text-[var(--app-muted)]">{next.detail}</p>
    </div>
    <div role="group" aria-label="Card counts" data-testid="scan-review-summary"
      data-awaiting={counts.toReview + counts.waiting} className="flex flex-wrap items-center gap-1.5 text-xs tabular-nums">
      {chips.filter(chip => !chip.hideZero || chip.count > 0).map(chip => {
        const waiting = chip.label === "waiting on batch" && waitingFilter;
        const active = waiting ? waiting.active : filter === chip.filter && (chip.filter !== "awaiting" || chip.label === "to review");
        return <button key={chip.label} type="button" aria-pressed={active}
          className={button + " inline-flex items-center gap-1.5 px-2 py-1 text-xs " + (active ? "border-[var(--app-accent)] bg-[var(--app-accent-soft)]" : "")}
          onClick={waiting ? waiting.select : () => onFilter(active ? "all" : chip.filter)}>
          <span aria-hidden="true" className={"h-2 w-2 rounded-sm " + chip.tone} />
          {format(chip.count)} {chip.label}
        </button>;
      })}
      {!!excess && onBulk && <button type="button" data-count="bulk"
        className={button + " inline-flex items-center gap-1.5 px-2 py-1 text-xs"} onClick={onBulk}>
        <span aria-hidden="true" className="h-2 w-2 rounded-sm bg-orange-500" />
        {format(excess)} going to bulk
      </button>}
      {pages > 1 && <span className="text-[var(--app-muted)]">Counts cover this page of saved cards.</span>}
    </div>
  </section>;
}
