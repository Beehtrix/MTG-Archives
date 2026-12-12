"use client";
import { LocationActionForm } from "./LocationActionForm";

import { useActionState, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { SubmitButton } from "./feedback/SubmitButton";
import { filterButtonClass } from "./filterStyles";

type Receipt = { token: string; name: string; remainingMs: number };

export function LocationEditForm({ action, children }: {
  action: (form: FormData) => Promise<string | null | { error: string }>;
  children: React.ReactNode;
}) {
  return <LocationActionForm label="Edit location" className="grid gap-3 md:grid-cols-2" action={async form => {
    const result = await action(form);
    if (typeof result === "string") window.location.assign(result);
    if (result && typeof result === "object") return result;
    return { message: "Location saved." };
  }}>{children}</LocationActionForm>;
}

export function LocationParentUndoForm({ receipt, action }: {
  receipt: Receipt | null;
  action: (form: FormData) => Promise<string>;
}) {
  const params = useSearchParams();
  const [expired, setExpired] = useState("");
  const [message, submit] = useActionState(async (_previous: string, form: FormData) => {
    const result = new URL(window.location.href);
    const error = await action(form);
    if (error) return error;
    result.searchParams.set("parentMove", "undone");
    window.location.replace(result);
    return "";
  }, "");
  useEffect(() => {
    if (window.location.hash === "#location-parent-change") {
      const frame = requestAnimationFrame(() => document.getElementById("location-parent-change")?.scrollIntoView({ block: "center" }));
      return () => cancelAnimationFrame(frame);
    }
  }, [receipt?.token]);
  useEffect(() => {
    if (!receipt) return;
    const timer = window.setTimeout(() => setExpired(receipt.token), receipt.remainingMs);
    return () => window.clearTimeout(timer);
  }, [receipt]);
  if (message) return <p role="alert">{message}</p>;
  if (receipt && receipt.token !== expired) return <form id="location-parent-change" action={submit} className="flex flex-wrap items-center gap-2">
    <p role="status">Parent changed for {receipt.name}.</p>
    <input type="hidden" name="token" value={receipt.token} />
    <SubmitButton className={filterButtonClass} pendingLabel="Restoring...">Undo parent change for {receipt.name}</SubmitButton>
  </form>;
  return params.get("parentMove") === "undone" ? <p id="location-parent-change" role="status">Original location parent restored.</p> : null;
}
