"use client";

import { useActionState } from "react";
import { SubmitButton } from "./feedback/SubmitButton";
import { useRouter } from "next/navigation";
import { filterPrimaryButtonClass, filterSelectClass } from "./filterStyles";

export function ZeroQuantityCleanupForm({ action, disabled }: {
  action: (form: FormData) => Promise<number>;
  disabled: boolean;
}) {
  const router = useRouter();
  const [result, submit] = useActionState(async (_previous: string, form: FormData) => {
    try {
      const removed = await action(form);
      return `Removed ${removed} zero-quantity ${removed === 1 ? "row" : "rows"}.`;
    } catch {
      router.refresh();
      return "Cleanup stopped. Completed batches are saved. Retry to clean the remaining eligible rows.";
    }
  }, "");
  return <form action={submit} className="flex flex-wrap gap-2 items-end">
    <label className="text-sm flex-1 min-w-64">
      Cleanup reason
      <input name="reason" defaultValue="Admin cleanup of zero-quantity inventory items."
        className={`${filterSelectClass} mt-1 w-full`} />
    </label>
    <SubmitButton pendingLabel="Cleaning up…" className={filterPrimaryButtonClass} disabled={disabled}>
      Clean up zero-quantity inventory items
    </SubmitButton>
    {result && <p role="status" className="w-full text-sm">{result}</p>}
  </form>;
}
