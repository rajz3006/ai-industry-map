"use client";

import { useState } from "react";
import { ApiError, apiJson, messageOf } from "@/components/auth/authFetch";
import { MAX_SIGNUPS_PER_DAY_LIMIT, REFRESH_OPTIONS, SIGNUP_MODES, isValidMaxSignupsPerDay, refreshLabel } from "@/lib/auth/tabs";
import type { AppConfig, RefreshOption, SignupMode } from "@/lib/auth/types";
import type { Notify, RunAction } from "./adminTypes";

const SIGNUP_COPY: Record<SignupMode, { title: string; text: string }> = {
  open: { title: "Open", text: "Anyone with the link can create an account and use it straight away." },
  approval: {
    title: "Approval required",
    text: "Anyone can create an account, but it stays pending until you approve it in the Users table.",
  },
  closed: { title: "Closed", text: "No new accounts can be created. Existing users are not affected." },
};

interface Props {
  config: AppConfig;
  /** Options from the server (falls back to the built-in list). */
  refreshOptions: readonly RefreshOption[] | undefined;
  onSaved: (config: AppConfig) => void;
  run: RunAction;
  notify: Notify;
  onUnauthorized: () => void;
}

type RefreshNow = { kind: "idle" } | { kind: "busy" } | { kind: "ok" | "error"; text: string };

export default function SettingsPanels({ config, refreshOptions, onSaved, run, notify, onUnauthorized }: Props) {
  // Optimistic values shown while a save is in flight; null = show the saved config.
  const [pendingRefresh, setPendingRefresh] = useState<number | null>(null);
  const [pendingMode, setPendingMode] = useState<SignupMode | null>(null);
  const [refreshNow, setRefreshNow] = useState<RefreshNow>({ kind: "idle" });
  // The daily cap is typed, so it is saved when the field is committed (blur / Enter), not per
  // keystroke. null = show the saved value.
  const [capDraft, setCapDraft] = useState<string | null>(null);
  const [savingCap, setSavingCap] = useState(false);
  const [capError, setCapError] = useState<string | null>(null);

  const options = refreshOptions && refreshOptions.length > 0 ? refreshOptions : REFRESH_OPTIONS;
  const refreshValue = pendingRefresh ?? config.quoteRefreshMs;
  const modeValue = pendingMode ?? config.signupMode;

  async function saveRefresh(ms: number) {
    if (pendingRefresh !== null || ms === config.quoteRefreshMs) return;
    setPendingRefresh(ms);
    const res = await run(
      () => apiJson<{ config: AppConfig }>("/api/admin/config", "PUT", { quoteRefreshMs: ms }),
      "Could not change the refresh interval"
    );
    setPendingRefresh(null); // on failure this reverts the select to the saved value
    if (!res) return;
    onSaved(res.config);
    notify("ok", `Prices now refresh every ${refreshLabel(res.config.quoteRefreshMs)}.`);
  }

  async function saveMode(mode: SignupMode) {
    if (pendingMode !== null || mode === config.signupMode) return;
    setPendingMode(mode);
    const res = await run(
      () => apiJson<{ config: AppConfig }>("/api/admin/config", "PUT", { signupMode: mode }),
      "Could not change the sign-up setting"
    );
    setPendingMode(null);
    if (!res) return;
    onSaved(res.config);
    notify("ok", `Sign-ups: ${SIGNUP_COPY[res.config.signupMode].title.toLowerCase()}.`);
  }

  async function saveCap() {
    if (capDraft === null || savingCap) return;
    const value = Number(capDraft.trim());
    if (capDraft.trim() === "" || !isValidMaxSignupsPerDay(value)) {
      setCapError(`Enter a whole number from 0 to ${MAX_SIGNUPS_PER_DAY_LIMIT}.`);
      return;
    }
    setCapError(null);
    if (value === config.maxSignupsPerDay) {
      setCapDraft(null);
      return;
    }
    setSavingCap(true);
    const res = await run(
      () => apiJson<{ config: AppConfig }>("/api/admin/config", "PUT", { maxSignupsPerDay: value }),
      "Could not change the daily sign-up limit"
    );
    setSavingCap(false);
    setCapDraft(null); // on failure this reverts the field to the saved value
    if (!res) return;
    onSaved(res.config);
    notify(
      "ok",
      res.config.maxSignupsPerDay === 0
        ? "New sign-ups are paused (daily limit 0)."
        : `Up to ${res.config.maxSignupsPerDay} new accounts per day.`
    );
  }

  async function refreshPricesNow() {
    if (refreshNow.kind === "busy") return;
    setRefreshNow({ kind: "busy" });
    try {
      await apiJson<{ ok: true }>("/api/admin/refresh-quotes", "POST");
      setRefreshNow({ kind: "ok", text: "Fresh prices fetched for everyone." });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      const text =
        err instanceof ApiError && (err.status === 404 || err.status === 405)
          ? "“Refresh now” is not available on this deployment yet."
          : messageOf(err);
      setRefreshNow({ kind: "error", text });
    }
  }

  return (
    <div className="ad-settings">
      <section className="ad-section" aria-labelledby="ad-refresh-h">
        <div className="ad-head">
          <div>
            <h2 id="ad-refresh-h">Price refresh</h2>
          </div>
        </div>
        <div className="ad-panel">
          <div className="ad-inline">
            <label htmlFor="ad-refresh" className="ad-field-label">
              Refresh prices every
            </label>
            <select
              id="ad-refresh"
              className="ad-select"
              value={refreshValue}
              disabled={pendingRefresh !== null}
              onChange={(e) => void saveRefresh(Number(e.target.value))}
            >
              {/* A stored value outside the option list still needs an entry to display. */}
              {options.some((o) => o.ms === refreshValue) ? null : (
                <option value={refreshValue}>{refreshLabel(refreshValue)}</option>
              )}
              {options.map((o) => (
                <option key={o.ms} value={o.ms}>
                  {o.label}
                </option>
              ))}
            </select>
            {pendingRefresh !== null ? <span className="ad-inline-status">Saving…</span> : null}
          </div>
          <p className="ad-note">
            Prices are fetched once per interval for the whole app and that one snapshot is shared by every user, so a
            shorter interval uses more of the market-data API quota no matter how many people are signed in. Users
            cannot change this.
          </p>
          <div className="ad-inline" style={{ marginTop: 14 }}>
            <button
              type="button"
              className="ad-btn"
              onClick={() => void refreshPricesNow()}
              disabled={refreshNow.kind === "busy"}
            >
              {refreshNow.kind === "busy" ? "Refreshing…" : "Refresh prices now"}
            </button>
            <span
              className={`ad-inline-status ${refreshNow.kind === "ok" || refreshNow.kind === "error" ? refreshNow.kind : ""}`}
              role="status"
            >
              {refreshNow.kind === "ok" || refreshNow.kind === "error" ? refreshNow.text : ""}
            </span>
          </div>
        </div>
      </section>

      <section className="ad-section" aria-labelledby="ad-signup-h">
        <div className="ad-head">
          <div>
            <h2 id="ad-signup-h">Sign-ups</h2>
          </div>
        </div>
        <div className="ad-panel">
          <fieldset className="ad-radios" disabled={pendingMode !== null}>
            <legend className="sr-only">Who can create an account</legend>
            {SIGNUP_MODES.map((mode) => (
              <label key={mode} className="ad-radio">
                <input
                  type="radio"
                  name="ad-signup-mode"
                  value={mode}
                  checked={modeValue === mode}
                  onChange={() => void saveMode(mode)}
                />
                <div>
                  <b>{SIGNUP_COPY[mode].title}</b>
                  <span>{SIGNUP_COPY[mode].text}</span>
                </div>
              </label>
            ))}
          </fieldset>
          {pendingMode !== null ? <p className="ad-note">Saving…</p> : null}
          <div className="ad-inline" style={{ marginTop: 14 }}>
            <label htmlFor="ad-signup-cap" className="ad-field-label">
              New accounts per day, at most
            </label>
            <input
              id="ad-signup-cap"
              className="ad-select"
              style={{ width: 96, cursor: "text" }}
              type="number"
              inputMode="numeric"
              min={0}
              max={MAX_SIGNUPS_PER_DAY_LIMIT}
              step={1}
              value={capDraft ?? String(config.maxSignupsPerDay)}
              disabled={savingCap}
              aria-invalid={capError !== null}
              aria-describedby="ad-signup-cap-note"
              onChange={(e) => {
                setCapDraft(e.target.value);
                setCapError(null);
              }}
              onBlur={() => void saveCap()}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
            />
            <span className={`ad-inline-status ${capError ? "error" : ""}`} role="status">
              {savingCap ? "Saving…" : (capError ?? "")}
            </span>
          </div>
          <p className="ad-note" id="ad-signup-cap-note">
            A cap on new accounts across the whole app per day (UTC), on top of the per-network limit; 0 pauses
            sign-ups until you raise it.
          </p>
        </div>
      </section>
    </div>
  );
}
