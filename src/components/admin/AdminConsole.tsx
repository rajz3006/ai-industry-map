"use client";

import { useCallback, useEffect, useState } from "react";
import { ApiError, apiJson, messageOf } from "@/components/auth/authFetch";
import ThemeToggle from "@/components/auth/ThemeToggle";
import type { AppConfig, PublicUser, SessionUser, UserStats } from "@/lib/auth/types";
import SettingsPanels from "./SettingsPanels";
import TabMatrix from "./TabMatrix";
import UsersPanel from "./UsersPanel";
import { formatDateTime, type ConfigResponse, type Notify, type RunAction, type UsersResponse } from "./adminTypes";

interface Props {
  admin: SessionUser;
  /** REAUTH_LOGIN_PATH, passed from the server page (session.ts is server-only). */
  reauthPath: string;
}

interface Toast {
  id: number;
  kind: "ok" | "error";
  text: string;
}

const STAT_ITEMS: { key: keyof UserStats; label: string }[] = [
  { key: "total", label: "Total users" },
  { key: "active", label: "Active" },
  { key: "pending", label: "Pending" },
  { key: "disabled", label: "Disabled" },
  { key: "active7d", label: "Active, last 7 days" },
  { key: "signups7d", label: "Sign-ups, last 7 days" },
];

export default function AdminConsole({ admin, reauthPath }: Props) {
  const [usersData, setUsersData] = useState<UsersResponse | null>(null);
  const [usersError, setUsersError] = useState<string | null>(null);
  const [configData, setConfigData] = useState<ConfigResponse | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  const goReauth = useCallback(() => {
    window.location.assign(reauthPath);
  }, [reauthPath]);

  const notify = useCallback<Notify>((kind, text) => {
    setToast((prev) => ({ id: (prev?.id ?? 0) + 1, kind, text }));
  }, []);

  const loadUsers = useCallback(async () => {
    try {
      const data = await apiJson<UsersResponse>("/api/admin/users");
      setUsersData(data);
      setUsersError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return goReauth();
      setUsersError(messageOf(err));
    }
  }, [goReauth]);

  const loadConfig = useCallback(async () => {
    try {
      const data = await apiJson<ConfigResponse>("/api/admin/config");
      setConfigData(data);
      setConfigError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return goReauth();
      setConfigError(messageOf(err));
    }
  }, [goReauth]);

  // Initial load. Written as promise chains (state is only set in the callbacks) — the same
  // shape as useApi.ts — rather than by calling the reload functions from the effect body.
  useEffect(() => {
    let cancelled = false;
    const failed = (err: unknown, setError: (message: string) => void) => {
      if (cancelled) return;
      if (err instanceof ApiError && err.status === 401) goReauth();
      else setError(messageOf(err));
    };
    apiJson<UsersResponse>("/api/admin/users")
      .then((data) => {
        if (!cancelled) setUsersData(data);
      })
      .catch((err: unknown) => failed(err, setUsersError));
    apiJson<ConfigResponse>("/api/admin/config")
      .then((data) => {
        if (!cancelled) setConfigData(data);
      })
      .catch((err: unknown) => failed(err, setConfigError));
    return () => {
      cancelled = true;
    };
  }, [goReauth]);

  // Confirmations clear themselves; errors stay until dismissed or replaced.
  const toastId = toast?.id;
  const toastKind = toast?.kind;
  useEffect(() => {
    if (toastId === undefined || toastKind !== "ok") return;
    const timer = window.setTimeout(() => setToast((t) => (t?.id === toastId ? null : t)), 6000);
    return () => window.clearTimeout(timer);
  }, [toastId, toastKind]);

  const run = useCallback<RunAction>(
    async (call, failurePrefix, onError) => {
      try {
        return await call();
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          goReauth();
          return null;
        }
        const message = `${failurePrefix}: ${messageOf(err)}`;
        if (onError) onError(message);
        else notify("error", message);
        return null;
      }
    },
    [goReauth, notify]
  );

  const onUserChanged = useCallback(
    (id: string, next: PublicUser | null) => {
      // Show the change at once, then re-read the list so the headline counts are the server's.
      setUsersData((prev) =>
        prev
          ? {
              ...prev,
              users: next ? prev.users.map((u) => (u.id === id ? next : u)) : prev.users.filter((u) => u.id !== id),
            }
          : prev
      );
      void loadUsers();
    },
    [loadUsers]
  );

  const onConfigSaved = useCallback((config: AppConfig) => {
    setConfigData((prev) => (prev ? { ...prev, config } : prev));
  }, []);

  async function signOut() {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await apiJson<{ ok: true }>("/api/auth/logout", "POST");
      // Full load on purpose: the cookie is gone and nothing client-side should survive it.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/login");
    } catch (err) {
      setSigningOut(false);
      notify("error", `Could not sign out: ${messageOf(err)}`);
    }
  }

  const stats = usersData?.stats;
  // Either endpoint reports it; treat "unknown" as fine until one of them has answered.
  const persistent = usersData?.persistent ?? configData?.persistent ?? true;
  const config = configData?.config;

  return (
    <div className="ad-wrap">
      <header className="ad-mast">
        <div>
          <p className="edition">
            <span className="pulse" />
            Admin console
          </p>
          <h1 className="ad-title">Users &amp; access</h1>
        </div>
        <div className="ad-mast-actions">
          <span className="ad-who">Signed in as {admin.email}</span>
          {/* Plain anchor: a full load so the app shell renders from a fresh session/config. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a className="ad-btn" href="/">
            ← Back to the app
          </a>
          <ThemeToggle />
          <button type="button" className="ad-btn" onClick={() => void signOut()} disabled={signingOut}>
            {signingOut ? "Signing out…" : "Sign out"}
          </button>
        </div>
      </header>

      {!persistent ? (
        <section className="ad-warning" role="alert" aria-labelledby="ad-storage-h">
          <h2 id="ad-storage-h">No database is connected</h2>
          <p>
            This deployment has no persistent datastore, so sign-ups are disabled and any account or setting changed
            here lives only in memory and will be lost. Connect an Upstash Redis (Vercel KV) database and set the
            environment variables <code>KV_REST_API_URL</code> and <code>KV_REST_API_TOKEN</code>, then redeploy. Your
            admin login keeps working in the meantime.
          </p>
        </section>
      ) : null}

      <section aria-labelledby="ad-stats-h">
        <h2 id="ad-stats-h" className="sr-only">
          Overview
        </h2>
        <dl className="ad-stats">
          {STAT_ITEMS.map(({ key, label }) => (
            <div key={key} className={`ad-stat ${key === "pending" && stats && stats.pending > 0 ? "attn" : ""}`}>
              <dt>{label}</dt>
              <dd>{stats ? stats[key] : "–"}</dd>
            </div>
          ))}
        </dl>
      </section>

      <UsersPanel
        data={usersData}
        error={usersError}
        onReload={() => void loadUsers()}
        onUserChanged={onUserChanged}
        run={run}
        notify={notify}
      />

      {config ? (
        <>
          <TabMatrix config={config} onSaved={onConfigSaved} run={run} notify={notify} />
          <SettingsPanels
            config={config}
            refreshOptions={configData?.refreshOptions}
            onSaved={onConfigSaved}
            run={run}
            notify={notify}
            onUnauthorized={goReauth}
          />
          <p className="ad-note ad-meta" style={{ marginTop: 28 }}>
            {config.updatedAt > 0
              ? `Settings last changed by ${config.updatedBy} on ${formatDateTime(config.updatedAt)}.`
              : "Settings are the built-in defaults — nothing has been changed yet."}
          </p>
        </>
      ) : (
        <section className="ad-section" aria-labelledby="ad-settings-h">
          <div className="ad-head">
            <h2 id="ad-settings-h">Settings</h2>
          </div>
          {configError ? (
            <div className="ad-msg error" role="alert">
              Could not load settings: {configError}{" "}
              <button type="button" className="ad-btn small" onClick={() => void loadConfig()} style={{ marginLeft: 8 }}>
                Retry
              </button>
            </div>
          ) : (
            <div className="ad-loading" aria-busy="true">
              Loading settings…
            </div>
          )}
        </section>
      )}

      <div aria-live="polite" aria-atomic="true">
        {toast ? (
          <div className={`ad-msg ad-toast ${toast.kind}`} role={toast.kind === "error" ? "alert" : undefined}>
            <span>{toast.text}</span>
            <button type="button" onClick={() => setToast(null)} aria-label="Dismiss message">
              Dismiss
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
