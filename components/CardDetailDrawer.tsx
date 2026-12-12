"use client";

import { useEffect, useRef, type ReactNode } from "react";

export function CardDetailDrawer({ label, onClose, children, className = "" }: {
  label: string;
  className?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const backdropPointer = useRef(false);
  function outside(event: React.MouseEvent<HTMLDialogElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    return event.target === event.currentTarget && (event.clientX < box.left || event.clientX > box.right ||
      event.clientY < box.top || event.clientY > box.bottom);
  }
  useEffect(() => {
    const element = dialog.current;
    const opener = document.activeElement;
    const overflow = document.body.style.overflow;
    element?.showModal();
    document.body.style.overflow = "hidden";
    return () => {
      element?.close();
      document.body.style.overflow = overflow;
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog ref={dialog} aria-label={label} className={["card-detail-drawer", className].join(" ")}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onPointerDown={event => { backdropPointer.current = outside(event); }}
      onClick={event => {
        if (backdropPointer.current && outside(event)) onClose();
        backdropPointer.current = false;
      }}
      onKeyDown={event => {
        if (event.key !== "Tab") return;
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
          "a[href], button, input, select, textarea, summary, [tabindex]",
        )).filter(node => node.tabIndex >= 0 && !node.matches(":disabled") && node.getClientRects().length);
        if (event.shiftKey && document.activeElement === controls[0]) {
          event.preventDefault();
          controls.at(-1)?.focus();
        } else if (!event.shiftKey && document.activeElement === controls.at(-1)) {
          event.preventDefault();
          controls[0]?.focus();
        }
      }}>
      {children}
    </dialog>
  );
}
