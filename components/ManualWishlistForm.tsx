"use client";

import { useSearchParams } from "next/navigation";
import type { ReactNode } from "react";

export function ManualWishlistForm({ children, className }: { children: ReactNode; className?: string }) {
  const query = useSearchParams().toString();
  return <form method="post" action={query ? "/wishlist/manual?" + query : "/wishlist/manual"} className={className}>
    {children}
  </form>;
}
