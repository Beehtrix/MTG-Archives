"use client";

import { useActionState, useEffect } from "react";
import { SubmitButton } from "./feedback/SubmitButton";
import { useRouter } from "next/navigation";
import { filterPrimaryButtonClass, filterSelectClass } from "./filterStyles";

export function ZeroQuantityCleanupForm({ action, disabled }: {
  action: (form: FormData) => Promise<number>;
  disabled: boolean;
}) {
  const router = useRouter();
  const [result, submit] = useActionState(async (_previous: { message: string } | null, form: FormData) => {
    try {
      const removed = await action(form);
      return { message: `Removed ${removed} zero-quantity ${removed === 1 ? "row" : "rows"}.` };
    } catch {
      return { message: "Cleanup stopped. Completed batches are saved. Retry to clean the remaining eligible rows." };
    }
  }, null);
  useEffect(() => {
    if (result) router.refresh();
  }, [result, router]);
  return <form action={submit} className="flex flex-wrap gap-2 items-end">
    <label className="text-sm flex-1 min-w-64">
      Cleanup reason
      <input name="reason" defaultValue="Admin cleanup of zero-quantity inventory items."
        className={`${filterSelectClass} mt-1 w-full`} />
    </label>
    <SubmitButton pendingLabel="Cleaning up…" className={filterPrimaryButtonClass} disabled={disabled}>
      Clean up zero-quantity inventory items
    </SubmitButton>
    {result && <p role="status" className="w-full text-sm">{result.message}</p>}
  </form>;
}
