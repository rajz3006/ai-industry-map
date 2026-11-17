"use client";

import { useEffect, useState } from "react";
import { apiJson } from "@/components/auth/authFetch";
import { DEFAULT_CONFIG, STORED_ROLES, TAB_DEFS } from "@/lib/auth/tabs";
import type { AppConfig, StoredRole, TabKey } from "@/lib/auth/types";
import type { Notify, RunAction } from "./adminTypes";

type Matrix = Record<StoredRole, TabKey[]>;

const ROLE_LABEL: Record<StoredRole, string> = { member: "Member", user: "User" };

/** Canonical form (grantable tabs only, TAB_DEFS order) so two matrices compare by value. */
function normalize(matrix: Matrix): Matrix {
  const row = (role: StoredRole) => {
    const granted = new Set<TabKey>(matrix[role] ?? []);
    return TAB_DEFS.filter((t) => t.grantable && granted.has(t.key)).map((t) => t.key);
  };
  return { member: row("member"), user: row("user") };
}

function sameMatrix(a: Matrix, b: Matrix): boolean {
  return STORED_ROLES.every((role) => a[role].join(",") === b[role].join(","));
}

interface Props {
  config: AppConfig;
  onSaved: (config: AppConfig) => void;
  run: RunAction;
  notify: Notify;
}

export default function TabMatrix({ config, onSaved, run, notify }: Props) {
  const saved = normalize(config.tabMatrix);
  // null = no local edits; the table shows the saved matrix.
  const [draft, setDraft] = useState<Matrix | null>(null);
  const [saving, setSaving] = useState(false);
  const current = draft ?? saved;
  const dirty = !sameMatrix(current, saved);
  const isDefault = sameMatrix(current, normalize(DEFAULT_CONFIG.tabMatrix));

  // Browser "leave site?" prompt while there are unsaved matrix edits.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function toggle(role: StoredRole, key: TabKey, on: boolean) {
    const row = new Set(current[role]);
    if (on) row.add(key);
    else row.delete(key);
    setDraft(normalize({ ...current, [role]: [...row] }));
  }

  async function save() {
    if (saving || !dirty) return;
    setSaving(true);
    const res = await run(
      () => apiJson<{ config: AppConfig }>("/api/admin/config", "PUT", { tabMatrix: current }),
      "Could not save tab access"
    );
    setSaving(false);
    if (!res) return;
    setDraft(null);
    onSaved(res.config);
    notify("ok", "Tab access saved. It applies to signed-in users on their next request.");
  }

  return (
    <section className="ad-section" aria-labelledby="ad-matrix-h">
      <div className="ad-head">
        <div>
          <h2 id="ad-matrix-h">Tab access</h2>
          <p>
            Which tabs each role can open. This is enforced on the server as well as in the menu, and takes effect
            without anyone signing in again.
          </p>
        </div>
      </div>

      <div className="ad-table-scroll ad-matrix">
        <table className="ad-table">
          <thead>
            <tr>
              <th scope="col">Tab</th>
              <th scope="col" className="role">
                Admin
              </th>
              {STORED_ROLES.map((role) => (
                <th key={role} scope="col" className="role">
                  {ROLE_LABEL[role]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {TAB_DEFS.map((tab) => (
              <tr key={tab.key}>
                <th scope="row">
                  <div className="ad-tab-label">{tab.label}</div>
                  <div className="ad-tab-desc">
                    {tab.grantable
                      ? tab.description
                      : "Places orders on the owner's brokerage account, so it is never available to other roles."}
                  </div>
                </th>
                <td className="role">
                  <label>
                    <input type="checkbox" checked disabled aria-label={`${tab.label}: Admin (always on)`} />
                  </label>
                </td>
                {tab.grantable ? (
                  STORED_ROLES.map((role) => (
                    <td key={role} className="role">
                      <label>
                        <input
                          type="checkbox"
                          checked={current[role].includes(tab.key)}
                          disabled={saving}
                          onChange={(e) => toggle(role, tab.key, e.target.checked)}
                          aria-label={`${tab.label}: ${ROLE_LABEL[role]}`}
                        />
                      </label>
                    </td>
                  ))
                ) : (
                  <td className="role" colSpan={STORED_ROLES.length}>
                    <span className="ad-locked">Admin only</span>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="ad-bar">
        <span className={`ad-dirty ${dirty ? "" : "clean"}`} role="status">
          {dirty ? "● Unsaved changes" : "No unsaved changes"}
        </span>
        <button type="button" className="ad-btn primary" onClick={() => void save()} disabled={!dirty || saving}>
          {saving ? "Saving…" : "Save tab access"}
        </button>
        <button type="button" className="ad-btn" onClick={() => setDraft(null)} disabled={!dirty || saving}>
          Discard changes
        </button>
        <button
          type="button"
          className="ad-btn"
          onClick={() => setDraft(normalize(DEFAULT_CONFIG.tabMatrix))}
          disabled={isDefault || saving}
          title="Fill the table with the built-in defaults — nothing is saved until you press Save"
        >
          Reset to defaults
        </button>
      </div>
    </section>
  );
}
