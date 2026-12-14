"use client";

import { useState } from "react";
import { filterButtonClass } from "./filterStyles";

/** Copies prepared text, and says so; falls back to selecting it when the clipboard is refused. */
export function CopyTextButton({ text, label = "Copy list", fallbackId }: { text: string; label?: string; fallbackId?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  return <span className="inline-flex flex-wrap items-center gap-2">
    <button type="button" className={filterButtonClass} onClick={async () => {
      try {
        await navigator.clipboard.writeText(text);
        setState("copied");
      } catch {
        setState("failed");
        const fallback = fallbackId ? document.getElementById(fallbackId) : null;
        if (fallback instanceof HTMLTextAreaElement) fallback.select();
      }
    }}>{label}</button>
    <span role="status" className="text-sm app-muted">
      {state === "copied" ? "Copied." : state === "failed" ? "Your browser blocked copying. Select the list and copy it." : ""}
    </span>
  </span>;
}
