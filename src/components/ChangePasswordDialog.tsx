"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/auth/tabs";

/**
 * Modal form for changing the signed-in user's own password (POST /api/auth/password).
 * Rendered only while open — the parent mounts it on demand, so every opening starts with an
 * empty form. Uses the native <dialog> element for the focus trap, Escape-to-close and
 * background inertness. Not offered to the admin, whose password is an environment variable.
 */
export default function ChangePasswordDialog({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const hintId = useId();
  const errorId = useId();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (submitting) return;
    if (next.length < PASSWORD_MIN_LENGTH) {
      setError(`The new password must be at least ${PASSWORD_MIN_LENGTH} characters.`);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ current, next }),
      });
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        setError(body?.error ?? `Could not change the password (${res.status}).`);
      } else {
        setDone(true);
      }
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="pw-dialog"
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(e) => {
        // A click on the backdrop lands on the <dialog> element itself.
        if (e.target === e.currentTarget) e.currentTarget.close();
      }}
    >
      <div className="pw-dialog-body">
        <div className="eyebrow">Account</div>
        <h2 id={titleId}>Change password</h2>
        {done ? (
          <>
            <p className="pw-success" role="status">
              Password changed. You are still signed in here; any other device using the old password has been
              signed out.
            </p>
            <div className="pw-actions">
              <button type="button" className="pw-primary" autoFocus onClick={() => dialogRef.current?.close()}>
                Done
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={submit} noValidate>
            <label className="pw-field">
              <span>Current password</span>
              <input
                type="password"
                name="current"
                autoComplete="current-password"
                required
                autoFocus
                maxLength={PASSWORD_MAX_LENGTH}
                value={current}
                onChange={(e) => setCurrent(e.target.value)}
                aria-describedby={error ? errorId : undefined}
              />
            </label>
            <label className="pw-field">
              <span>New password</span>
              <input
                type="password"
                name="next"
                autoComplete="new-password"
                required
                minLength={PASSWORD_MIN_LENGTH}
                maxLength={PASSWORD_MAX_LENGTH}
                value={next}
                onChange={(e) => setNext(e.target.value)}
                aria-describedby={error ? `${hintId} ${errorId}` : hintId}
              />
            </label>
            <p className="pw-hint" id={hintId}>
              At least {PASSWORD_MIN_LENGTH} characters.
            </p>
            {error && (
              <p className="pw-error" id={errorId} role="alert">
                {error}
              </p>
            )}
            <div className="pw-actions">
              <button type="button" className="pw-secondary" onClick={() => dialogRef.current?.close()}>
                Cancel
              </button>
              <button type="submit" className="pw-primary" disabled={submitting || !current || !next}>
                {submitting ? "Saving…" : "Change password"}
              </button>
            </div>
          </form>
        )}
      </div>
    </dialog>
  );
}
