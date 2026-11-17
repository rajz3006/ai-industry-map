"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { NAME_MAX_LENGTH, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, sanitizeNextPath } from "@/lib/auth/tabs";
import type { SessionUser, SignupMode } from "@/lib/auth/types";
import { ApiError, apiJson, messageOf } from "./authFetch";

type SignupResponse = { status: "active"; user: SessionUser } | { status: "pending" };

type FieldName = "name" | "email" | "password";
type FieldErrors = Partial<Record<FieldName, string>>;

type Outcome =
  | { kind: "form" }
  | { kind: "pending" }
  | { kind: "closed"; message: string };

interface Props {
  next: string | null;
  /** Server-side hint of the current sign-up mode (null when it could not be read). */
  mode: SignupMode | null;
}

const CLOSED_MESSAGE = "Sign-ups are currently closed.";

export default function SignupForm({ next, mode }: Props) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<{ message: string; exists: boolean } | null>(null);
  const [outcome, setOutcome] = useState<Outcome>(
    mode === "closed" ? { kind: "closed", message: CLOSED_MESSAGE } : { kind: "form" }
  );

  const nameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const stateHeadingRef = useRef<HTMLHeadingElement>(null);
  const refs = { name: nameRef, email: emailRef, password: passwordRef };

  const target = sanitizeNextPath(next);
  const loginHref = target === "/" ? "/login" : `/login?next=${encodeURIComponent(target)}`;

  // When the form is replaced by a result panel, move focus to its heading so keyboard and
  // screen-reader users land on the outcome instead of on a control that no longer exists.
  const outcomeKind = outcome.kind;
  useEffect(() => {
    if (outcomeKind !== "form") stateHeadingRef.current?.focus();
  }, [outcomeKind]);

  function validate(): FieldErrors {
    const errs: FieldErrors = {};
    const trimmedName = name.trim();
    if (!trimmedName) errs.name = "Enter your name.";
    else if (trimmedName.length > NAME_MAX_LENGTH) errs.name = `Name must be ${NAME_MAX_LENGTH} characters or fewer.`;
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) errs.email = "Enter a valid email address.";
    if (password.length < PASSWORD_MIN_LENGTH) errs.password = `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
    else if (password.length > PASSWORD_MAX_LENGTH) errs.password = `Use at most ${PASSWORD_MAX_LENGTH} characters.`;
    return errs;
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (submitting) return;
    const errs = validate();
    setFieldErrors(errs);
    setError(null);
    const firstBad = (["name", "email", "password"] as const).find((f) => errs[f]);
    if (firstBad) {
      refs[firstBad].current?.focus();
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiJson<SignupResponse>("/api/auth/signup", "POST", {
        email: email.trim(),
        name: name.trim(),
        password,
      });
      if (res.status === "pending") {
        setOutcome({ kind: "pending" });
        setPassword("");
        setSubmitting(false);
        return;
      }
      // Signed in (cookie set). Full navigation so the server renders with it.
      window.location.assign(target);
    } catch (err) {
      setSubmitting(false);
      const status = err instanceof ApiError ? err.status : 0;
      if (status === 403) {
        setOutcome({ kind: "closed", message: messageOf(err) });
        return;
      }
      setError({ message: messageOf(err), exists: status === 409 });
      if (status === 409) emailRef.current?.focus();
    }
  }

  if (outcome.kind === "pending") {
    return (
      <div className="au-state" role="status">
        <h2 ref={stateHeadingRef} tabIndex={-1} className="au-card-h">
          Your account is waiting for approval
        </h2>
        <p>
          Thanks{name.trim() ? `, ${name.trim()}` : ""}. Your account for <strong>{email.trim()}</strong> has been
          created, but the admin approves new accounts before they can be used.
        </p>
        <p>There is nothing more to do now — once it is approved, sign in with the email and password you just chose.</p>
        <Link className="au-btn" href={loginHref}>
          Back to sign in
        </Link>
      </div>
    );
  }

  if (outcome.kind === "closed") {
    return (
      <div className="au-state" role="status">
        <h2 ref={stateHeadingRef} tabIndex={-1} className="au-card-h">
          Sign-ups are currently closed
        </h2>
        <p>
          New accounts cannot be created right now.
          {outcome.message && outcome.message !== CLOSED_MESSAGE ? ` (${outcome.message})` : ""} If you were invited,
          ask the person who shared this link to let you know when sign-ups reopen.
        </p>
        <p>
          Already have an account? <Link href={loginHref}>Sign in</Link>
        </p>
      </div>
    );
  }

  return (
    <>
      {mode === "approval" ? (
        <p className="au-msg note" style={{ marginBottom: 16 }}>
          New accounts are approved by the admin before first sign-in.
        </p>
      ) : null}

      <form className="au-form" onSubmit={onSubmit} noValidate>
        <div className="au-field">
          <label htmlFor="signup-name">Name</label>
          <input
            ref={nameRef}
            id="signup-name"
            name="name"
            className="au-input"
            type="text"
            autoComplete="name"
            autoFocus
            required
            maxLength={NAME_MAX_LENGTH}
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={fieldErrors.name ? true : undefined}
            aria-describedby={fieldErrors.name ? "signup-name-error" : undefined}
          />
          {fieldErrors.name ? (
            <p id="signup-name-error" className="au-field-error">
              {fieldErrors.name}
            </p>
          ) : null}
        </div>

        <div className="au-field">
          <label htmlFor="signup-email">Email</label>
          <input
            ref={emailRef}
            id="signup-email"
            name="email"
            className="au-input"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={fieldErrors.email ? true : undefined}
            aria-describedby={fieldErrors.email ? "signup-email-error" : undefined}
          />
          {fieldErrors.email ? (
            <p id="signup-email-error" className="au-field-error">
              {fieldErrors.email}
            </p>
          ) : null}
        </div>

        <div className="au-field">
          <label htmlFor="signup-password">Password</label>
          <div className="au-pw">
            <input
              ref={passwordRef}
              id="signup-password"
              name="password"
              className="au-input"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              required
              minLength={PASSWORD_MIN_LENGTH}
              maxLength={PASSWORD_MAX_LENGTH}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-invalid={fieldErrors.password ? true : undefined}
              aria-describedby={fieldErrors.password ? "signup-password-hint signup-password-error" : "signup-password-hint"}
            />
            <button
              type="button"
              className="au-pw-toggle"
              onClick={() => setShowPassword((v) => !v)}
              aria-pressed={showPassword}
              aria-controls="signup-password"
              aria-label={showPassword ? "Hide password" : "Show password"}
            >
              {showPassword ? "Hide" : "Show"}
            </button>
          </div>
          <p id="signup-password-hint" className="au-hint">
            At least {PASSWORD_MIN_LENGTH} characters.
          </p>
          {fieldErrors.password ? (
            <p id="signup-password-error" className="au-field-error">
              {fieldErrors.password}
            </p>
          ) : null}
        </div>

        <div aria-live="assertive" aria-atomic="true">
          {error ? (
            <p className="au-msg error">
              {error.exists ? (
                <>
                  An account with that email already exists. <Link href={loginHref}>Sign in instead</Link>.
                </>
              ) : (
                error.message
              )}
            </p>
          ) : null}
        </div>

        <button type="submit" className="au-btn primary" disabled={submitting}>
          {submitting ? "Creating account…" : "Create account"}
        </button>
      </form>

      <p className="au-alt">
        Already have an account? <Link href={loginHref}>Sign in</Link>
      </p>
    </>
  );
}
