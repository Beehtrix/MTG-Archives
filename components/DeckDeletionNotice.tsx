"use client";

import { useEffect, useRef, useState } from "react";
import { undoDeckDeletion } from "@/app/decks/actions";
import { SubmitButton } from "@/components/feedback/SubmitButton";

type Receipt = { token: string; name: string; expiresAt: number };

export function DeckDeletionNotice({ receipt }: { receipt: Receipt | null }) {
  const notice = useRef<HTMLDivElement>(null);
  const [expiredToken, setExpiredToken] = useState("");
  useEffect(() => {
    notice.current?.focus({ preventScroll: true });
    notice.current?.scrollIntoView({ block: "nearest" });
    if (!receipt) return;
    const timeout = window.setTimeout(() => setExpiredToken(receipt.token), Math.max(0, receipt.expiresAt - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [receipt]);

  return (
    <div ref={notice} tabIndex={-1} role="status" className="rounded border border-zinc-700 p-3">
      {receipt && receipt.token !== expiredToken ? (
        <form action={undoDeckDeletion} className="flex flex-wrap items-center gap-3">
          <span>Deleted {receipt.name}. You have five minutes to restore this deck list.</span>
          <input type="hidden" name="token" value={receipt.token} />
          <SubmitButton className="rounded border px-3 py-2" pendingLabel="Restoring?">Undo deck deletion</SubmitButton>
        </form>
      ) : "This deck deletion can no longer be undone."}
    </div>
  );
}
