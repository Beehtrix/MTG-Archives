"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { NavigationLayout } from "@/lib/navigation-layout";
import { cn, filterButtonClass } from "./filterStyles";

type NavigationLinks = ReadonlyArray<readonly [string, string]>;
export type NavigationScope = {
  name: string;
  home: string;
  activeHref: string;
  destinations: NavigationLinks;
  groups: Record<string, NavigationLinks>;
};

const archiveDestinations = [
  ["/dashboard", "Dashboard"],
  ["/inventory", "Inventory"],
  ["/decks", "Decks"],
  ["/wishlist", "Wishlist"],
  ["/trades", "Trades"],
  ["/public/inventory", "Public"],
  ["/league", "Commander League"],
] as const;

const inventoryLinks = [
  ["/inventory", "Cards"],
  ["/locations", "Locations"],
  ["/collector", "Collector"],
  ["/imports", "Add cards"],
  ["/pricing", "Pricing"],
  ["/card-hunt", "Card Hunt"],
  ["/card-requests", "Card requests"],
] as const;

const archiveSections: Record<string, NavigationLinks> = {
  "/inventory": inventoryLinks,
  "/wishlist": [
    ["/wishlist", "Combined"],
    ["/wishlist?reason=decks", "Deck needs"],
    ["/wishlist?reason=members", "From members"],
    ["/wishlist?reason=sets", "Set Completion"],
    ["/wishlist?reason=manual", "Manual wishes"],
  ],
  "/trades": [
    ["/trades", "Trade Desk"],
    ["/trades?view=wishlist", "Trade Wishlist"],
    ["/trades?view=active", "Active Trades"],
    ["/trades?view=history", "History"],
  ],
  "/public/inventory": [
    ["/public", "Public home"],
    ["/public/inventory", "Public inventory"],
    ["/public/decks", "Public decks"],
  ],
};

function subscribeSidebar(notify: () => void) {
  window.addEventListener("storage", notify);
  window.addEventListener("archive-sidebar-change", notify);
  return () => {
    window.removeEventListener("storage", notify);
    window.removeEventListener("archive-sidebar-change", notify);
  };
}

function useCollapsedSections(userId: string) {
  const storageKey = `archive-sidebar:${userId}`;
  const stored = useSyncExternalStore(subscribeSidebar, () => {
    try { return localStorage.getItem(storageKey) ?? ""; } catch { return ""; }
  }, () => "");
  const [fallback, setFallback] = useState<string | null>(null);
  const collapsed = new Set((fallback ?? stored).split(" ").filter(Boolean));

  function setOpen(section: string, open: boolean) {
    const next = new Set(collapsed);
    if (open) next.delete(section);
    else next.add(section);
    const value = [...next].join(" ");
    try {
      localStorage.setItem(storageKey, value);
      setFallback(null);
      window.dispatchEvent(new Event("archive-sidebar-change"));
    } catch { setFallback(value); }
  }
  return { collapsed, setOpen };
}

function NavigationDestination({ href, label, links, fullPage, current, onNavigate, expanded, setExpanded, sidebar, horizontal, previewed, onPreview, onOpenRow }: {
  href: string;
  label: string;
  current?: "page" | "location";
  links?: NavigationLinks;
  fullPage: boolean;
  onNavigate: () => void;
  expanded: boolean;
  setExpanded: (expanded: boolean) => void;
  sidebar: boolean;
  horizontal: boolean;
  previewed: boolean;
  onPreview: (trigger: HTMLAnchorElement) => void;
  onOpenRow: (trigger: HTMLAnchorElement) => void;
}) {
  const group = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const DestinationLink = fullPage ? "a" : Link;
  const panelId = `archive-submenu-${fullPage ? encodeURIComponent(href) : href.split("/")[1]}`;
  useEffect(() => {
    if (sidebar || !expanded) return;
    const outside = (event: PointerEvent) => {
      if (!group.current?.contains(event.target as Node)) setExpanded(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setExpanded(false);
      if (group.current?.contains(document.activeElement)) button.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [expanded, setExpanded, sidebar]);
  if (horizontal) {
    return (
      <div className="archive-destination">
        <DestinationLink href={href} aria-current={current} data-section-preview={previewed || undefined}
          onPointerEnter={(event) => { if (event.pointerType === "mouse") onPreview(event.currentTarget); }}
          onFocus={(event) => onPreview(event.currentTarget)}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" && links) {
              event.preventDefault();
              onOpenRow(event.currentTarget);
            }
          }} onClick={onNavigate}>{label}</DestinationLink>
      </div>
    );
  }
  return (
    <div ref={group} className="archive-destination"
      onKeyDown={(event) => {
        if (sidebar && links && expanded && event.key === "Escape") {
          event.stopPropagation();
          setExpanded(false);
          button.current?.focus();
        }
      }}
      onBlur={(event) => {
        if (!sidebar && !event.currentTarget.contains(event.relatedTarget)) setExpanded(false);
      }}>
      <div className="archive-destination-heading">
        <DestinationLink href={href} aria-current={current} onClick={onNavigate}>{label}</DestinationLink>
        {links && <button ref={button} type="button" className="archive-submenu-toggle"
          aria-label={`${label} sections`} aria-expanded={expanded} aria-controls={panelId}
          onClick={() => setExpanded(!expanded)}>
          <span aria-hidden="true">⌄</span>
        </button>}
      </div>
      {links && <div id={panelId} className="archive-submenu" hidden={!expanded}>
        {links.map(([target, text]) => <DestinationLink key={target} href={target} onClick={onNavigate}>{text}</DestinationLink>)}
      </div>}
    </div>
  );
}

function inSection(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function ArchiveNavigation({
  appName,
  userId,
  deckHunt = false,
  navigationLayout,
  sectionNavigation,
  scope,
  children,
}: {
  appName: string;
  userId: string;
  deckHunt?: boolean;
  navigationLayout: NavigationLayout;
  sectionNavigation?: ReactNode;
  scope?: NavigationScope;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const destinations = scope?.destinations ?? archiveDestinations;
  const sectionLinks = scope?.groups ?? archiveSections;
  const DestinationLink = scope ? "a" : Link;
  const [expandedDestination, setExpandedDestination] = useState<string | null>(null);
  const [wide, setWide] = useState(navigationLayout === "sidebar");
  const sidebar = navigationLayout === "sidebar" && wide;
  const { collapsed, setOpen } = useCollapsedSections(scope ? `${userId}:${scope.home}` : userId);
  const [preview, setPreview] = useState<{ href: string; pathname: string } | null>(null);
  const row = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLAnchorElement | null>(null);
  const restoringFocus = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const horizontal = navigationLayout === "topbar" && wide;
  const inventoryTab = scope || deckHunt ? undefined : inventoryLinks.find(([href]) => inSection(pathname, href))?.[0];
  const section = scope ? scope.activeHref : deckHunt ? "/decks" : inventoryTab ? "/inventory"
    : destinations.find(([href]) => inSection(pathname, href === "/public/inventory" ? "/public" : href))?.[0];
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 1099px)");
    const resize = () => {
      if (menu.current) menu.current.open = !query.matches;
      setWide(!query.matches);
      setExpandedDestination(null);
      setPreview(null);
    };
    resize();
    query.addEventListener("change", resize);
    return () => query.removeEventListener("change", resize);
  }, []);
  useEffect(() => () => { if (closeTimer.current) clearTimeout(closeTimer.current); }, []);

  function cancelRowClose() {
    if (closeTimer.current) clearTimeout(closeTimer.current);
  }

  function previewSection(href: string, link: HTMLAnchorElement) {
    cancelRowClose();
    if (restoringFocus.current) {
      restoringFocus.current = false;
      return;
    }
    trigger.current = link;
    setPreview(sectionLinks[href] ? { href, pathname } : null);
  }

  function closeCompactMenu() {
    cancelRowClose();
    setPreview(null);
    if (menu.current?.open && window.matchMedia("(max-width: 1099px)").matches) {
      setExpandedDestination(null);
      menu.current.open = false;
      menu.current.querySelector("summary")?.focus();
    }
  }

  const previewHref = horizontal && preview?.pathname === pathname ? preview.href : null;
  const previewLinks = previewHref && previewHref !== section ? sectionLinks[previewHref] : undefined;
  const currentNavigation = sectionNavigation || (scope && horizontal && sectionLinks[scope.activeHref] && (
    <nav className="archive-section-tabs" aria-label="League sections">
      {sectionLinks[scope.activeHref].map(([href, label]) => <a href={href} key={href}>{label}</a>)}
    </nav>
  )) || (inventoryTab && (
    <nav aria-label="Inventory sections" className="archive-section-tabs flex flex-wrap gap-2">
      {inventoryLinks.map(([href, label]) => (
        <Link key={href} href={href} onClick={closeCompactMenu}
          aria-current={inventoryTab === href ? pathname === href ? "page" : "location" : undefined}
          className={cn(filterButtonClass, inventoryTab === href && "border-[var(--app-accent)] bg-[var(--app-accent-soft)] font-semibold")}>
          {label}
        </Link>
      ))}
    </nav>
  ));

  return (
    <>
      <header className="archive-shell" data-navigation-layout={navigationLayout}
        onPointerEnter={cancelRowClose}
        onPointerLeave={() => {
          if (!horizontal) return;
          cancelRowClose();
          closeTimer.current = setTimeout(() => {
            if (!row.current?.contains(document.activeElement)) setPreview(null);
          }, 200);
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setPreview(null);
        }}
        onKeyDown={(event) => {
          if (!horizontal || !previewHref || event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          cancelRowClose();
          if (row.current?.contains(document.activeElement)) {
            restoringFocus.current = true;
            trigger.current?.focus();
          }
          setPreview(null);
        }}>
        <a className="archive-skip" href="#archive-content">Skip navigation</a>
        <details
          open
          className="archive-navigation"
          ref={menu}
          onKeyDown={(event) => {
            if (event.key === "Escape") closeCompactMenu();
          }}
        >
          <summary>Menu</summary>
          <nav aria-label={scope ? "Commander League" : "Archive navigation"} className="archive-rail">
            <DestinationLink href={scope?.home ?? "/dashboard"} className="app-nav-brand" onClick={closeCompactMenu}>
              {scope?.name ?? appName}
            </DestinationLink>
            {destinations.map(([href, label]) => (
              <NavigationDestination
                key={href}
                href={href}
                label={label}
                links={sectionLinks[href]}
                fullPage={!!scope}
                current={section === href ? pathname === href ? "page" : "location" : undefined}
                onNavigate={closeCompactMenu}
                expanded={sidebar ? !collapsed.has(href) : expandedDestination === href}
                setExpanded={(expanded) => sidebar ? setOpen(href, expanded) : setExpandedDestination((current) => expanded ? href : current === href ? null : current)}
                sidebar={sidebar}
                horizontal={horizontal}
                previewed={previewHref === href && href !== section}
                onPreview={(link) => previewSection(href, link)}
                onOpenRow={(link) => {
                  previewSection(href, link);
                  requestAnimationFrame(() => row.current?.querySelector<HTMLAnchorElement>(
                    ".archive-section-preview a, .archive-section-current:not([hidden]) a"
                  )?.focus());
                }}
              />
            ))}
          </nav>
        </details>
        {scope && <a href={scope.home} className="league-compact-brand" title={scope.name}>{scope.name}</a>}
        <div className="archive-utilities">{children}</div>
        <div ref={row} className="archive-section-row" data-empty={!currentNavigation && !previewLinks || undefined}
          hidden={!horizontal && !currentNavigation}>
          <div className="archive-section-current" hidden={Boolean(previewLinks)} onClick={() => setPreview(null)}>
            {currentNavigation}
          </div>
          {previewLinks && <nav className="archive-section-preview" aria-label={`${destinations.find(([href]) => href === previewHref)?.[1]} sections`}>
            {previewLinks.map(([href, label]) => <DestinationLink key={href} href={href} onClick={closeCompactMenu}>{label}</DestinationLink>)}
          </nav>}
        </div>
      </header>
      <span id="archive-content" tabIndex={-1} />
    </>
  );
}
