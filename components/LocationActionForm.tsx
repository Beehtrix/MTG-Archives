"use client";

import { useState, useTransition, type ReactNode } from "react";
import { ManagedFormPending } from "./feedback/SubmitButton";

export type LocationFormResult = { error: string } | { message: string };

export function LocationActionForm({ action, label, className, children }: {
  action: (data: FormData) => Promise<LocationFormResult>;
  label: string;
  className: string;
  children: ReactNode;
}) {
  const [result, setResult] = useState<LocationFormResult | null>(null);
  const [pending, startTransition] = useTransition();
  return (
    <ManagedFormPending.Provider value={pending}>
      <form aria-label={label} aria-busy={pending} className={className} onSubmit={event => {
        event.preventDefault();
        if (pending) return;
        const data = new FormData(event.currentTarget);
        startTransition(async () => setResult(await action(data)));
      }}>
        {children}
        {result && ("error" in result
          ? <p role="alert" className="text-sm text-red-300 md:col-span-2">{result.error}</p>
          : <p role="status" className="text-sm md:col-span-2">{result.message}</p>)}
      </form>
    </ManagedFormPending.Provider>
  );
}
