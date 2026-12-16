"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { RecoveryReceipt } from "@/lib/scanner-transfer-recovery";
import { filterButtonClass, filterInputClass } from "./filterStyles";

type Details = { agents: { id: string; name: string }[]; approvedId: string | null; revision: string;
  received: number[]; pending: number; paired: boolean; canUpload: boolean };
function ranges(numbers: number[]) {
  const parts: string[] = [];
  for (let i = 0; i < numbers.length; i++) {
    const first = numbers[i];
    while (numbers[i + 1] === numbers[i] + 1) i++;
    parts.push(first === numbers[i] ? String(first) : first + "\u2013" + numbers[i]);
  }
  return parts.join(", ") || "none";
}
function Closed({ receipt }: { receipt: RecoveryReceipt }) {
  return <div role="status" className="space-y-1">
    <p>Interrupted run closed. Received image numbers: {ranges(receipt.received)}.</p>
    <p>Missing image numbers: {ranges(receipt.missing)}.{receipt.expectedImages === null && " The final image count is unknown. Check for cards beyond the last received image."}</p>
    {receipt.paired && <p>Each image is one face. Match fronts and backs in review before selecting physical cards to rescan.</p>}
    <p>Keep the received scans in this batch. Compare them with your cards and rescan only the missing cards in a new batch.</p>
    <a className={filterButtonClass} href="/imports/scan">Open Scan</a>
  </div>;
}
export function ScannerRecoveryPanel({ runId, saved }: { runId: string; saved?: RecoveryReceipt }) {
  const router = useRouter();
  const [data, setData] = useState<Details | null>(null);
  const [closed, setClosed] = useState<RecoveryReceipt | undefined>(saved);
  const [agent, setAgent] = useState("");
  const [stopped, setStopped] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [total, setTotal] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function request(action?: "approve-recovery" | "close-interrupted") {
    setBusy(true); setMessage("");
    try {
      const body = action === "approve-recovery" ? { action, runId, agentId: agent, helperStopped: stopped } :
        action === "close-interrupted" ? { action, runId, revision: data?.revision, expectedImages: total.trim() ? Number(total) : null,
          helperStopped: stopped, originalsUnavailable: unavailable } : undefined;
      const response = await fetch(action ? "/api/scanners/runs" : "/api/scanners/runs?recovery=" + encodeURIComponent(runId),
        body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : { cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Recovery changed. Refresh the details and try again.");
      if (action === "close-interrupted" || result.closed) { setClosed(result.closed ?? result); router.refresh(); }
      else if (action === "approve-recovery") {
        setData(current => current && ({ ...current, approvedId: result.approvedId }));
        setMessage("Approved. Start the new helper connection on the computer with the saved images, then refresh to check delivery.");
      } else { setData(result); setAgent(result.approvedId ?? ""); setStopped(false); setUnavailable(false); }
    } catch (error) { setMessage(error instanceof Error ? error.message : "Recovery unavailable."); }
    finally { setBusy(false); }
  }
  const receipt = closed ?? saved;
  if (receipt) return <Closed receipt={receipt} />;
  return <section aria-label="Interrupted scanner recovery" className="min-w-0 space-y-2">
    <button className={filterButtonClass} type="button" disabled={busy} onClick={() => void request()}>{data ? "Refresh recovery details" : "Recover interrupted scans"}</button>
    {data && <fieldset disabled={busy} className="space-y-2">
      <legend>Resume this batch from saved images</legend>
      <p>Received image numbers: {ranges(data.received)}. Incomplete uploads: {data.pending}.</p>
      <label className="flex items-start gap-2"><input type="checkbox" checked={stopped} onChange={e => setStopped(e.target.checked)} />The original helper has stopped feeding and the transport is clear.</label>
      {data.canUpload && <>
        <p>Pair helper 0.5.1 or later on the computer with the originals. Approve that connection to send missing images from this batch. The feeder stays stopped.</p>
        <label>Replacement helper<select className={filterInputClass} value={agent} onChange={e => setAgent(e.target.value)}>
          <option value="">Choose a connection</option>
          {data.agents.map(a => <option key={a.id} value={a.id}>{a.name} ({a.id.slice(-8)})</option>)}
        </select></label>
        <button type="button" className={filterButtonClass} disabled={!stopped || !agent} onClick={() => void request("approve-recovery")}>Approve saved-image upload</button>
        {data.approvedId && <p>A connection is approved for this segment. Refresh to check progress.</p>}
      </>}
      <details><summary>Close this run if the remaining images cannot be recovered</summary>
        <p>Keep the images already received. Check the original computer first. Closing ends uploads for this segment.</p>
        <label>Expected images for this segment, if known<input className={filterInputClass} type="number" min={data.received.at(-1) ?? 0} max="5000" value={total}
          onChange={e => setTotal(e.target.value)} /></label>
        {data.paired && <p>Count images of both faces separately. An image number is not a physical-card number.</p>}
        <label className="flex items-start gap-2"><input type="checkbox" checked={unavailable} onChange={e => setUnavailable(e.target.checked)} />I checked the received images and the remaining originals are unavailable.</label>
        <button type="button" className={filterButtonClass} disabled={!stopped || !unavailable} onClick={() => void request("close-interrupted")}>Close interrupted run and show missing images</button>
      </details>
    </fieldset>}
    {message && <p role="status">{message}</p>}
  </section>;
}
