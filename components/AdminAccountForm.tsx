"use client";

import { useActionState, type ReactNode } from "react";

export function AdminAccountForm({ action, children, className }: {
  action: (previous: string, data: FormData) => Promise<string>;
  children: ReactNode;
  className: string;
}) {
  const [message, submit, pending] = useActionState(action, "");
  return <form action={submit} className={className} aria-busy={pending}>
    {children}
    {message && <p role="alert" className="text-sm text-amber-200 md:col-span-full">{message}</p>}
  </form>;
}
