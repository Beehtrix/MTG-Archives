"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { undoDeckFolderChange } from "@/app/decks/actions";
import { filterButtonClass } from "./filterStyles";
import { SubmitButton } from "./feedback/SubmitButton";

export function DeckFolderUndoButton({ receipt }: {
  receipt: { token: string; operation: string; name: string; remainingMs: number };
}) {
  const libraryQuery = useSearchParams().toString();
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setExpired(true), receipt.remainingMs);
    return () => window.clearTimeout(timer);
  }, [receipt.remainingMs]);
  if (expired) return null;
  return <form action={undoDeckFolderChange}>
    <input type="hidden" name="libraryQuery" value={libraryQuery} />
    <input type="hidden" name="token" value={receipt.token} />
    <SubmitButton className={filterButtonClass} pendingLabel="Restoring folder...">
      Undo {receipt.operation === "move" ? "move" : "deletion"} of {receipt.name}
    </SubmitButton>
  </form>;
}
