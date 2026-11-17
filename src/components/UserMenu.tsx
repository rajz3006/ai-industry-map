"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import type { Role } from "@/lib/auth/types";
import { REAUTH_LOGIN_PATH } from "@/hooks/authFetch";
import { useSession } from "./SessionProvider";
import ChangePasswordDialog from "./ChangePasswordDialog";

const ROLE_LABEL: Record<Role, string> = { admin: "Admin", member: "Member", user: "User" };

/**
 * Toolbar control showing who is signed in, with the account actions: the admin console link
 * (admins only), change password (everyone but the admin, whose password is an environment
 * variable) and sign out. A disclosure — a button that reveals a short list of ordinary links
 * and buttons — so normal Tab order applies; Escape or a click elsewhere closes it.
 */
export default function UserMenu() {
  const { user } = useSession();
  const [open, setOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && e.target instanceof Node && !rootRef.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  async function signOut() {
    if (signingOut) return;
    setSigningOut(true);
    let cleared = false;
    try {
      const res = await fetch("/api/auth/logout", {
        method: "POST",
        // Required by the server on every mutating request (CSRF defence), body or not.
        headers: { "Content-Type": "application/json" },
      });
      cleared = res.ok;
    } catch {
      // fall through to the re-auth path below
    }
    // Full navigation so every in-memory cache of this user's data is dropped. If the logout call
    // failed the cookie is still there and a plain /login would bounce back here; ?reauth=1 makes
    // the proxy clear it instead.
    window.location.assign(cleared ? "/login" : REAUTH_LOGIN_PATH);
  }

  const displayName = user.name.trim() || user.email;

  return (
    <div className="user-menu" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className="user-menu-btn"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`Account: ${displayName}, ${ROLE_LABEL[user.role]}`}
        onClick={() => setOpen((o) => !o)}
      >
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="8.5" r="3.8" stroke="currentColor" strokeWidth="2" />
          <path d="M4.5 20.5c1.2-3.6 4-5.4 7.5-5.4s6.3 1.8 7.5 5.4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
        <span className="user-menu-name">{displayName}</span>
        <span className={`user-menu-role ${user.role}`}>{ROLE_LABEL[user.role]}</span>
      </button>
      {open && (
        <div className="user-menu-pop" id={panelId}>
          <div className="user-menu-who">
            <b>{displayName}</b>
            <span>{user.email}</span>
            <span>Role: {ROLE_LABEL[user.role]}</span>
          </div>
          {user.role === "admin" ? (
            <Link className="user-menu-item" href="/admin" prefetch={false}>
              Admin console
            </Link>
          ) : (
            <button
              type="button"
              className="user-menu-item"
              onClick={() => {
                setOpen(false);
                setPasswordOpen(true);
              }}
            >
              Change password
            </button>
          )}
          <button type="button" className="user-menu-item" onClick={signOut} disabled={signingOut}>
            {signingOut ? "Signing out…" : "Sign out"}
          </button>
        </div>
      )}
      {passwordOpen && <ChangePasswordDialog onClose={() => setPasswordOpen(false)} />}
    </div>
  );
}
