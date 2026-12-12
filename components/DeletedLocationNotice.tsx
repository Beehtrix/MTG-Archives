"use client";

import { useActionState, useEffect, useState, type ReactNode } from "react";
import { SubmitButton } from "./feedback/SubmitButton";
import { filterButtonClass } from "./filterStyles";

export function DeleteUnusedLocationForm({ action, children, className }: {
  action: (data: FormData) => Promise<string>; children: ReactNode; className: string;
}) {
  return <form className={className} action={async data => { window.location.assign(await action(data)); }}>{children}</form>;
}

export function DeletedLocationNotice({ receipt, restored, action }: {
  receipt: { token: string; name: string; remainingMs: number } | null;
  restored: boolean;
  action: (data: FormData) => Promise<{ href: string } | { error: string }>;
}) {
  const [expired, setExpired] = useState("");
  const [error, submit] = useActionState(async (_previous: string, data: FormData) => {
    const result = await action(data);
    if ("error" in result) return result.error;
    window.location.assign(result.href);
    return "";
  }, "");
  useEffect(() => {
    if (!receipt) return;
    const timer = window.setTimeout(() => setExpired(receipt.token), receipt.remainingMs);
    return () => window.clearTimeout(timer);
  }, [receipt]);
  if (error) return <p id="deleted-location" role="alert">{error}</p>;
  if (receipt && expired !== receipt.token) return <form id="deleted-location" action={submit} className="flex flex-wrap items-center gap-2">
    <p role="status">Deleted {receipt.name}.</p>
    <input type="hidden" name="token" value={receipt.token} />
    <SubmitButton className={filterButtonClass} pendingLabel="Restoring...">Undo deletion of {receipt.name}</SubmitButton>
  </form>;
  return restored ? <p id="deleted-location" role="status">Location restored.</p> : null;
}
