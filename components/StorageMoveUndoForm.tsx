"use client";

import { useActionState, useEffect, useState } from "react";
import type { MoveNotice } from "@/lib/storage-move-undo";
import { SubmitButton } from "./feedback/SubmitButton";

export function StorageMoveUndoForm({
  receipt,
  action,
}: {
  receipt: MoveNotice | null;
  action: (previous: string, form: FormData) => Promise<string>;
}) {
  const [message, submit] = useActionState(action, "");
  const [expired, setExpired] = useState("");
  useEffect(() => {
    if (!receipt) return;
    const timer = setTimeout(
      () => setExpired(receipt.id),
      Math.max(0, receipt.expiresAt.getTime() - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [receipt]);
  return (
    <>
      {receipt && receipt.id !== expired && (
        <form
          action={submit}
          className="flex flex-wrap items-center gap-2 rounded border p-3"
        >
          <input type="hidden" name="receiptId" value={receipt.id} />
          <span>
            Moved {receipt.movedCards}{" "}
            {receipt.movedCards === 1 ? "copy" : "copies"} to{" "}
            {receipt.destination}.
          </span>
          <SubmitButton
            pendingLabel="Undoing move"
            className="rounded border px-3 py-1"
          >
            Undo move
          </SubmitButton>
        </form>
      )}
      <p role="status" className="empty:hidden">
        {message}
      </p>
    </>
  );
}
