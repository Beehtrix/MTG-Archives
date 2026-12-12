"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};
const browserReady = () => true;
const serverReady = () => false;

type Props = {
  value: string | Date;
  format?: "date" | "time" | "datetime";
  className?: string;
};

export function ViewerTime({ value, format = "datetime", className }: Props) {
  const local = useSyncExternalStore(subscribe, browserReady, serverReady);
  // A calendar day has no time zone. Converting one can move it to the previous day.
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return <time className={className} dateTime={value}>{value}</time>;
  }
  const date = typeof value === "string" ? new Date(value) : value;
  if (!Number.isFinite(date.getTime())) return <>{String(value)}</>;
  const iso = date.toISOString();
  let label = iso;
  if (local) {
    if (format === "date") label = date.toLocaleDateString();
    else if (format === "time") label = date.toLocaleTimeString();
    else label = date.toLocaleString();
  }
  return <time className={className} dateTime={iso}>{label}</time>;
}
