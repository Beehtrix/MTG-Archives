"use client";

import { useSearchParams } from "next/navigation";
import { useActionState, useEffect, useState, useSyncExternalStore } from "react";
import { SubmitButton } from "./feedback/SubmitButton";
import { filterButtonClass } from "./filterStyles";

type Receipt = { token: string; cardName: string; quantity: number; stackCount: number | null; remainingMs: number };

export function showCompletedInventoryDeletion(message: string) {
  const url = new URL(window.location.href);
  url.searchParams.set("stockUndo", "bulk-deleted");
  window.history.replaceState({ ...window.history.state, inventoryDeletionMessage: message }, "", url);
  window.location.reload();
}

function subscribeToHistory(listener: () => void) {
  window.addEventListener("popstate", listener);
  return () => window.removeEventListener("popstate", listener);
}

function readDeletionMessage() {
  const message = window.history.state?.inventoryDeletionMessage;
  return typeof message === "string" ? message : "";
}

export function InventoryDeleteUndoForm({ receipt, action }: {
  receipt: Receipt | null; action: (form: FormData) => Promise<string>;
}) {
  const params = useSearchParams();
  const completedMessage = useSyncExternalStore(subscribeToHistory, readDeletionMessage, () => "");
  const [message, submit] = useActionState(async (_previous: string, form: FormData) => {
    const result = new URL(window.location.href);
    const error = await action(form);
    if (error) return error;
    result.searchParams.set("stockUndo", "restored");
    window.location.replace(result);
    return "";
  }, "");
  const [expired, setExpired] = useState("");
  useEffect(() => {
    if (!receipt) return;
    const timer = window.setTimeout(() => setExpired(receipt.token), receipt.remainingMs);
    return () => window.clearTimeout(timer);
  }, [receipt]);
  return <>
    {message ? <p role="status">{message}</p> :
      params.get("stockUndo") === "restored" ? <p role="status">Inventory deletion undone.</p> :
      params.get("stockUndo") === "bulk-deleted" && receipt && completedMessage ? <p role="status">{completedMessage}</p> :
      params.get("stockUndo") === "deleted" ? <p role="status">Inventory item deleted.</p> : null}
    {receipt && expired !== receipt.token && <form action={submit}>
      <input type="hidden" name="token" value={receipt.token} />
      <SubmitButton pendingLabel="Restoring..." className={filterButtonClass}>
        Undo deletion of {receipt.quantity} {receipt.quantity === 1 ? "copy" : "copies"} {receipt.stackCount ? `across ${receipt.stackCount} stacks` : `of ${receipt.cardName}`}
      </SubmitButton>
    </form>}
  </>;
}
