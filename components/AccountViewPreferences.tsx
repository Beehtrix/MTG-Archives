"use client";

import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { browserPreference, preferenceSchemas, type PreferenceKey, type ViewPreferences } from "@/lib/view-preferences";

type Save = <K extends PreferenceKey>(key: K, value: ViewPreferences[K] | null) => void;
const PreferenceContext = createContext<{ values: ViewPreferences; save: Save }>({ values: {}, save: () => {} });

function legacyValues(): ViewPreferences {
  const entries = Object.keys(preferenceSchemas).flatMap(key => {
    const field = key as PreferenceKey;
    try {
      const value = browserPreference(field, localStorage.getItem(field));
      return value === undefined ? [] : [[field, value]];
    } catch { return []; }
  });
  return Object.fromEntries(entries);
}

export function AccountViewPreferences({ viewer, initial, children }: {
  viewer: string | null; initial: ViewPreferences; children: ReactNode;
}) {
  const [values, setValues] = useState(initial);
  const confirmed = useRef(initial);
  const [errors, setErrors] = useState<Partial<Record<PreferenceKey, boolean>>>({});
  const queued = useRef(new Map<PreferenceKey, Promise<void>>());
  useEffect(() => {
    if (viewer) return;
    function restore() { setValues(legacyValues()); }
    restore();
    window.addEventListener("storage", restore);
    return () => window.removeEventListener("storage", restore);
  }, [viewer]);

  const save: Save = (key, value) => {
    setValues(previous => ({ ...previous, [key]: value ?? undefined }));
    if (!viewer) {
      try {
        if (value == null) localStorage.removeItem(key);
        else localStorage.setItem(key, typeof value === "string" ? value : JSON.stringify(value));
      } catch { /* The view still applies in this tab. */ }
      return;
    }
    const previous = queued.current.get(key) ?? Promise.resolve();
    const write = previous.then(async () => {
      try {
        const response = await fetch("/api/account/view-preference", {
          method: "PATCH", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ viewer, key, value }), keepalive: true,
        });
        if (!response.ok) throw Error();
        confirmed.current = { ...confirmed.current, [key]: value ?? undefined };
        setErrors(prior => ({ ...prior, [key]: false }));
      } catch {
        if (queued.current.get(key) === write) {
          setValues(prior => ({ ...prior, [key]: confirmed.current[key] }));
          setErrors(prior => ({ ...prior, [key]: true }));
        }
      } finally {
        if (queued.current.get(key) === write) queued.current.delete(key);
      }
    });
    queued.current.set(key, write);
  };
  return <PreferenceContext.Provider value={{ values, save }}>
    {Object.values(errors).some(Boolean) && <p role="alert">Could not save the view preference. Choose it again to retry.</p>}
    {children}
  </PreferenceContext.Provider>;
}

export function useViewPreference<K extends PreferenceKey>(key: K) {
  const { values, save } = useContext(PreferenceContext);
  return [values[key], (value: ViewPreferences[K] | null) => save(key, value)] as const;
}

function subscribeToBrowserPreferences(notify: () => void) {
  window.addEventListener("storage", notify);
  return () => window.removeEventListener("storage", notify);
}

export function ImportBrowserViewPreferences() {
  const { values, save } = useContext(PreferenceContext);
  const snapshot = useSyncExternalStore(subscribeToBrowserPreferences,
    () => JSON.stringify(legacyValues()), () => "{}");
  const legacy = JSON.parse(snapshot) as ViewPreferences;
  const keys = (Object.keys(legacy) as PreferenceKey[]).filter(key => values[key] === undefined);
  if (!keys.length) return null;
  return <button type="button" className="rounded border px-3 py-2" onClick={() => {
    for (const key of keys) save(key, legacy[key]);
  }}>Copy this browser&apos;s previous view choices to my account</button>;
}
