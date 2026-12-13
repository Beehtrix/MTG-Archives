"use client";
import { Children, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { filterButtonClass, filterPanelClass, filterPrimaryButtonClass } from "./filterStyles";

type GroupProps = { label: string; children: ReactNode;
  /** Optional marker on the group's button: done (✓) or needs attention (!). */
  status?: "done" | "attention" };
export function ScanGroup({ children }: GroupProps) {
  return <>{children}</>;
}

// Keep a single mounted editor when moving its controls between the card and the toolbar.
// Recreating it here would lose unsaved selections and interrupt image/correction work.
export function ScanCardWorkspace({ destination, children }: {
  destination: HTMLElement | null;
  children: ReactNode;
}) {
  const inline = useRef<HTMLDivElement>(null);
  const [host] = useState(() => typeof document === "undefined" ? null : document.createElement("div"));
  useLayoutEffect(() => {
    const parent = destination ?? inline.current;
    if (!host || !parent) return;
    parent.appendChild(host);
    const frame = destination ? requestAnimationFrame(() => {
      const panel = destination.closest<HTMLElement>(".scan-tool-panel");
      if (panel) panel.scrollTop += destination.getBoundingClientRect().top - panel.getBoundingClientRect().top;
      destination.focus({ preventScroll: true });
    }) : null;
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      host.remove();
    };
  }, [host, destination]);
  return <div ref={inline}>{host && createPortal(children, host)}</div>;
}

export function ScanToolbar({ children, active, onChange, footer, label = "Scanning controls" }: {
  children: ReactNode;
  active: string | null;
  onChange: (label: string | null) => void;
  label?: string;
  footer?: ReactNode;
}) {
  const id = useId();
  const bar = useRef<HTMLElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const groups = Children.toArray(children).filter(element => isValidElement<GroupProps>(element));

  useLayoutEffect(() => {
    const element = bar.current;
    const root = element?.closest<HTMLElement>(".scan-workspace");
    if (!element || !root) return;
    const measure = () => root.style.setProperty(
      "--scan-toolbar-offset", Math.ceil(element.getBoundingClientRect().height + 8) + "px",
    );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--scan-toolbar-offset");
    };
  }, []);

  // Existing scanner and inventory handoffs can point into a closed tool group.
  useEffect(() => {
    const element = bar.current;
    function reveal(hash: string) {
      const target = document.getElementById(hash.slice(1));
      const panel = target?.closest<HTMLElement>(".scan-tool-panel");
      if (!target || !panel || !element?.contains(panel)) return;
      onChange(panel.dataset.group ?? null);
      requestAnimationFrame(() => target.scrollIntoView({ block: "nearest" }));
    }
    function onHash() { if (location.hash) reveal(location.hash); }
    function onLink(event: MouseEvent) {
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href^="#"]') : null;
      if (link && !event.defaultPrevented) reveal(link.hash);
    }
    onHash();
    element?.addEventListener("click", onLink);
    window.addEventListener("hashchange", onHash);
    return () => {
      element?.removeEventListener("click", onLink);
      window.removeEventListener("hashchange", onHash);
    };
  }, [onChange]);

  useEffect(() => {
    const element = bar.current;
    if (!element || !active) return;
    // A docked editor keeps its original React parent. Listen at the actual toolbar.
    function onEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.stopPropagation();
      tabs.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus();
      onChange(null);
    }
    element.addEventListener("keydown", onEscape);
    return () => element.removeEventListener("keydown", onEscape);
  }, [active, onChange]);

  return <section ref={bar} className={filterPanelClass + " scan-workspace-toolbar"} aria-label={label}>
    <div ref={tabs} className="scan-tool-groups">
      {groups.map(({props: {label, status}}, index) => <button type="button" key={label}
        id={id + "-tab-" + index} aria-controls={id + "-tools-" + index}
        aria-expanded={active === label} className={active === label ? filterPrimaryButtonClass : filterButtonClass}
        onClick={() => onChange(active === label ? null : label)}>{label}{status && <span aria-hidden="true"
          data-group-status={status} className={"ml-1.5 inline-flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold align-middle " +
          (status === "done" ? "bg-emerald-500/20 text-emerald-500" : "bg-amber-500/25 text-amber-500")}>{status === "done" ? "✓" : "!"}</span>}</button>)}
    </div>
    {footer}
    {groups.map(({props: {label, children}}, index) => <div key={label} role="region"
      id={id + "-tools-" + index} aria-labelledby={id + "-tab-" + index}
      className="scan-tool-panel" data-group={label} hidden={active !== label}>{children}</div>)}
  </section>;
}
