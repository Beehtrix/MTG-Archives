"use client";
import type { ReactNode } from "react";
import { filterButtonClass as button } from "./filterStyles";

/** One condition a primary action needs. Every condition that can disable the
 * action must appear here, so a greyed-out button always explains itself. */
export type ActionRequirement = {
  key: string;
  state: "done" | "blocked" | "waiting";
  label: string;
  detail?: ReactNode;
  /** Sentence shown when this is the only open item. Defaults to "<label> to <action>." */
  summary?: string;
  fix?: { label: string; onClick?: () => void; href?: string; disabled?: boolean };
};

const marks = {
  done: { symbol: "✓", className: "border-emerald-500/60 bg-emerald-500/15 text-emerald-500", text: "Done" },
  blocked: { symbol: "!", className: "border-amber-500/70 bg-amber-500/15 text-amber-500", text: "Needs attention" },
  waiting: { symbol: "…", className: "border-[var(--app-border)] bg-[var(--app-control)] text-[var(--app-muted)]", text: "Waiting" },
} as const;

export function actionRequirementsReady(items: ActionRequirement[]) {
  return items.every(item => item.state === "done");
}

/** Summary sentence for the requirements still open, e.g. "Choose a scanner to start." */
export function actionRequirementsSummary(items: ActionRequirement[], action: string) {
  const blocked = items.filter(item => item.state === "blocked");
  if (blocked.length === 1) return blocked[0].summary ?? `${blocked[0].label} to ${action}.`;
  if (blocked.length > 1) return `${blocked.length} things to finish before you can ${action}.`;
  if (items.some(item => item.state === "waiting")) return `Checking before you can ${action}…`;
  return `Ready to ${action}.`;
}

export function ActionRequirements({ items, label, action, hideDone = false }: {
  items: ActionRequirement[];
  /** Accessible name of the checklist, e.g. "Ready to scan". */
  label: string;
  /** Verb phrase for the summary, e.g. "start scanning". */
  action: string;
  hideDone?: boolean;
}) {
  const shown = hideDone ? items.filter(item => item.state !== "done") : items;
  if (!shown.length) return null;
  const ready = actionRequirementsReady(items);
  return <div className="space-y-2 min-w-0" data-action-requirements={ready ? "ready" : "blocked"}>
    <p role="status" aria-live="polite" className={"text-sm font-medium " + (ready ? "text-emerald-500" : "")}>
      {actionRequirementsSummary(items, action)}
    </p>
    <ul aria-label={label} className="space-y-1.5">
      {shown.map(item => {
        const mark = marks[item.state];
        return <li key={item.key} data-requirement={item.key} data-state={item.state}
          className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-1 text-sm">
          <span aria-hidden="true" className={"mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-xs font-bold " + mark.className}>{mark.symbol}</span>
          <span className="sr-only">{mark.text}: </span>
          <span className="min-w-[min(14rem,100%)] flex-1 basis-56">
            <span className={item.state === "done" ? "" : "font-medium"}>{item.label}</span>
            {item.detail && <span className="block text-xs text-[var(--app-muted)]">{item.detail}</span>}
          </span>
          {item.fix && item.state !== "done" && (item.fix.href
            ? <a className={button + " py-1 text-xs ml-7 sm:ml-0"} href={item.fix.href} onClick={item.fix.onClick}>{item.fix.label}</a>
            : <button type="button" className={button + " py-1 text-xs ml-7 sm:ml-0"} disabled={item.fix.disabled} onClick={item.fix.onClick}>{item.fix.label}</button>)}
          {item.fix && item.state === "done" && <button type="button" className="text-xs underline text-[var(--app-muted)]"
            disabled={item.fix.disabled} onClick={item.fix.onClick}>{item.fix.label}</button>}
        </li>;
      })}
    </ul>
  </div>;
}
