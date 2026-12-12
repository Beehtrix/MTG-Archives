"use client";

import { useActionState } from "react";
import { SubmitButton } from "@/components/feedback/SubmitButton";

export function CreateBackupForm({ action }: { action: () => Promise<string | null> }) {
  const [error, submit] = useActionState(action, null);
  return (
    <form action={submit} className="space-y-2">
      <SubmitButton pendingLabel="Creating backup..." className="border px-3 py-2">
        Create Backup
      </SubmitButton>
      {error && (
        <p role="alert" className="whitespace-pre-wrap break-words rounded border border-red-800 bg-red-950/40 p-3 text-sm text-red-100">
          {error}
        </p>
      )}
    </form>
  );
}
