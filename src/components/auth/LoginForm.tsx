"use client";

import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";
import { sanitizeNextPath } from "@/lib/auth/tabs";
import type { SessionUser } from "@/lib/auth/types";
import { ApiError, apiJson, messageOf } from "./authFetch";

interface Props {
  /** Raw `?next=` value; sanitized here again before it is used. */
  next: string | null;
  /** Opened with `?reauth=1` — the previous session is no longer valid. */
  reauth: boolean;
}

export default function LoginForm({ next, reauth }: Props) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  const target = sanitizeNextPath(next);
  const signupHref = target === "/" ? "/signup" : `/signup?next=${encodeURIComponent(target)}`;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (submitting) return;
    if (!email.trim()) {
      setError("Enter your email.");
      emailRef.current?.focus();
      return;
    }
    if (!password) {
      setError("Enter your password.");
      passwordRef.current?.focus();
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await apiJson<{ user: SessionUser }>("/api/auth/login", "POST", { email: email.trim(), password });
      // Full navigation (not a client transition) so the server renders with the new cookie.
      window.location.assign(target);
      // Leave the button disabled while the browser navigates away.
    } catch (err) {
      setSubmitting(false);
      setError(messageOf(err));
      // Wrong credentials: the password is the thing to retype. Anything else (rate limit,
      // pending/disabled account, outage) is not fixable by typing — leave focus on the message.
      if (err instanceof ApiError && err.status === 401) {
        setPassword("");
        passwordRef.current?.focus();
      }
    }
  }

  return (
    <>
      {reauth && !error ? (
        <p className="au-msg note" style={{ marginBottom: 16 }}>
          Your session ended — please sign in again.
        </p>
      ) : null}

      <form className="au-form" onSubmit={onSubmit} noValidate>
        <div className="au-field">
          <label htmlFor="login-email">Email</label>
          {/* type="text": the admin signs in with a plain username such as "admin". */}
          <input
            ref={emailRef}
            id="login-email"
            name="email"
            className="au-input"
            type="text"
            inputMode="email"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            autoFocus
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-describedby={error ? "login-error" : undefined}
          />
        </div>

        <div className="au-field">
          <label htmlFor="login-password">Password</label>
          <input
            ref={passwordRef}
            id="login-password"
            name="password"
            className="au-input"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-describedby={error ? "login-error" : undefined}
          />
        </div>

        <div aria-live="assertive" aria-atomic="true">
          {error ? (
            <p id="login-error" className="au-msg error">
              {error}
            </p>
          ) : null}
        </div>

        <button type="submit" className="au-btn primary" disabled={submitting}>
          {submitting ? "Signing in…" : "Sign in"}
        </button>
      </form>

      <p className="au-alt">
        New here? <Link href={signupHref}>Create an account</Link>
      </p>
    </>
  );
}
