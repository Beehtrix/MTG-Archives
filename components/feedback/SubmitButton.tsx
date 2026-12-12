"use client";

import { createContext, useContext } from "react";
import { useFormStatus } from "react-dom";
import { confirmAction } from "./confirmAction";
import { LoadingSpinner } from "./LoadingSpinner";

export const ManagedFormPending = createContext(false);

type Props = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  pendingLabel: string;
  children: React.ReactNode;
  minWidthClassName?: string;
  confirmMessage?: string;
  confirmSelectionName?: string;
};

export function SubmitButton({
  pendingLabel,
  children,
  className = "",
  minWidthClassName = "min-w-28",
  disabled,
  confirmMessage,
  confirmSelectionName,
  onClick,
  ...props
}: Props) {
  const status = useFormStatus();
  const managedPending = useContext(ManagedFormPending);
  const pending = status.pending || managedPending;
  return (
    <button
      {...props}
      disabled={disabled || pending}
      aria-disabled={disabled || pending}
      className={`${minWidthClassName} ${className} disabled:cursor-not-allowed disabled:opacity-60`}
      onClick={(event) => {
        if (confirmMessage) {
          const selection = confirmSelectionName
            ? event.currentTarget.form?.elements.namedItem(confirmSelectionName) : null;
          const label = selection instanceof HTMLSelectElement ? selection.selectedOptions[0]?.text.trim() : undefined;
          if (!confirmAction(confirmMessage, label)) {
            event.preventDefault();
            return;
          }
        }
        onClick?.(event);
      }}
    >
      <span className="inline-flex items-center justify-center gap-2">
        {pending ? <LoadingSpinner /> : null}
        {pending ? pendingLabel : children}
      </span>
    </button>
  );
}
