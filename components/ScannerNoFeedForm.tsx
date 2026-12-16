"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { filterButtonClass } from "./filterStyles";

export function ScannerNoFeedForm({ runId, onSettled }: { runId: string; onSettled?: () => Promise<void> }) {
  const router = useRouter();
  const [observed, setObserved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function settle() {
    if (!observed || busy) return;
    setBusy(true);
    try {
      const result = await fetch("/api/scanners/runs", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "settle-no-feed", runId, observedNoFeed: true, helperStoppedAndSpoolEmpty: true }) });
      if (!result.ok) throw new Error((await result.json()).error || "Could not settle this run.");
      await onSettled?.();
      router.refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not settle this run."); }
    finally { setBusy(false); }
  }
  return <fieldset className="space-y-2" disabled={busy}>
    <legend className="font-semibold">Verify an interrupted scanner start</legend>
    <p>Use this only if you saw that the scanner fed no cards. If any card fed or an original is pending, keep the batch for recovery.</p>
    <label className="flex items-start gap-2"><input type="checkbox" checked={observed} onChange={e => setObserved(e.target.checked)} />
      I observed no cards feed in this segment. The helper has stopped, the transport is clear and the helper has no pending originals for this segment.</label>
    <button type="button" className={filterButtonClass} disabled={!observed || busy} onClick={() => void settle()}>
      {busy ? "Closing segment…" : "Close segment with no feed"}</button>
    {message && <p role="alert">{message}</p>}
  </fieldset>;
}
