"use client";

import { useEffect, useRef, type FormEvent, type ReactNode } from "react";

/**
 * Modal built on the native <dialog>: showModal() gives focus trapping, Esc-to-close and the
 * ::backdrop for free. The content is a form so Enter submits.
 */
export default function Dialog({
  title,
  onClose,
  onSubmit,
  children,
}: {
  title: string;
  onClose: () => void;
  onSubmit: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    onSubmit();
  }

  return (
    <dialog
      ref={ref}
      className="ad-dialog"
      aria-labelledby="ad-dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        // A click on the backdrop lands on the <dialog> element itself.
        if (e.target === ref.current) onClose();
      }}
    >
      <form onSubmit={handleSubmit} noValidate>
        <h3 id="ad-dialog-title">{title}</h3>
        {children}
      </form>
    </dialog>
  );
}
