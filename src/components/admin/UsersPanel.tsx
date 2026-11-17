"use client";

import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import { apiJson } from "@/components/auth/authFetch";
import { useNowTick } from "@/hooks/useNowTick";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, STORED_ROLES, USER_STATUSES } from "@/lib/auth/tabs";
import type { PublicUser, StoredRole, UserStatus } from "@/lib/auth/types";
import Dialog from "./Dialog";
import { formatAgo, formatDate, formatDateTime, type Notify, type RunAction, type UsersResponse } from "./adminTypes";

const ROLE_LABEL: Record<StoredRole, string> = { member: "Member", user: "User" };
const STATUS_LABEL: Record<UserStatus, string> = { active: "Active", pending: "Pending", disabled: "Disabled" };
const STATUS_RANK: Record<UserStatus, number> = { pending: 0, active: 1, disabled: 2 };

type Modal = { kind: "reset"; user: PublicUser } | { kind: "delete"; user: PublicUser } | null;

const noopSubscribe = () => () => {};
/** The site origin, client-only (empty during server render) without a setState-in-effect. */
function useOrigin(): string {
  return useSyncExternalStore(
    noopSubscribe,
    () => window.location.origin,
    () => ""
  );
}

interface Props {
  data: UsersResponse | null;
  error: string | null;
  onReload: () => void;
  /** Replace one row (or drop it when `next` is null) after a successful mutation. */
  onUserChanged: (id: string, next: PublicUser | null) => void;
  run: RunAction;
  notify: Notify;
}

export default function UsersPanel({ data, error, onReload, onUserChanged, run, notify }: Props) {
  useNowTick(60_000);
  // Called during render on purpose — see useNowTick: the table only exists after a client fetch.
  // eslint-disable-next-line react-hooks/purity
  const now = Date.now();

  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [modal, setModal] = useState<Modal>(null);
  const [newPassword, setNewPassword] = useState("");
  const [modalError, setModalError] = useState<string | null>(null);
  const [modalBusy, setModalBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);
  const origin = useOrigin();
  const signupUrl = `${origin}/signup`;

  const users = data?.users;
  const visible = useMemo(() => {
    if (!users) return [];
    const q = query.trim().toLowerCase();
    const matches = q
      ? users.filter((u) =>
          [u.name, u.email, u.role, u.status].some((field) => field.toLowerCase().includes(q))
        )
      : users;
    // Pending first (they need a decision), then newest sign-ups.
    return [...matches].sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || b.createdAt - a.createdAt);
  }, [users, query]);

  function setRowBusy(id: string, on: boolean) {
    setBusy((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function patchUser(user: PublicUser, patch: { role?: StoredRole; status?: UserStatus }, done: string) {
    setRowBusy(user.id, true);
    const res = await run(
      () => apiJson<{ user: PublicUser }>(`/api/admin/users/${encodeURIComponent(user.id)}`, "PATCH", patch),
      `Could not update ${user.email}`
    );
    setRowBusy(user.id, false);
    if (!res) return;
    onUserChanged(user.id, res.user);
    notify("ok", done);
  }

  function openModal(next: Exclude<Modal, null>) {
    setNewPassword("");
    setModalError(null);
    setModalBusy(false);
    setModal(next);
  }

  async function submitReset(user: PublicUser) {
    if (modalBusy) return;
    if (newPassword.length < PASSWORD_MIN_LENGTH || newPassword.length > PASSWORD_MAX_LENGTH) {
      setModalError(`The password must be ${PASSWORD_MIN_LENGTH}–${PASSWORD_MAX_LENGTH} characters.`);
      passwordRef.current?.focus();
      return;
    }
    setModalBusy(true);
    setModalError(null);
    const res = await run(
      () =>
        apiJson<{ user: PublicUser }>(`/api/admin/users/${encodeURIComponent(user.id)}`, "PATCH", {
          resetPassword: newPassword,
        }),
      `Could not reset the password for ${user.email}`,
      setModalError
    );
    setModalBusy(false);
    if (!res) return; // the failure is shown in the dialog, which stays open to retry
    onUserChanged(user.id, res.user);
    setModal(null);
    notify("ok", `Password reset for ${user.email}. They are signed out everywhere — pass the new password on to them.`);
  }

  async function submitDelete(user: PublicUser) {
    if (modalBusy) return;
    setModalBusy(true);
    setModalError(null);
    const res = await run(
      () => apiJson<{ ok: true }>(`/api/admin/users/${encodeURIComponent(user.id)}`, "DELETE"),
      `Could not delete ${user.email}`,
      setModalError
    );
    setModalBusy(false);
    if (!res) return;
    onUserChanged(user.id, null);
    setModal(null);
    notify("ok", `Deleted ${user.email}.`);
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(signupUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      notify("error", "Could not copy automatically — select the link and copy it by hand.");
    }
  }

  return (
    <section className="ad-section ad-users" aria-labelledby="ad-users-h">
      <div className="ad-head">
        <div>
          <h2 id="ad-users-h">Users</h2>
          <p>
            Everyone who has created a login. Role and status changes reach a signed-in person within about 30 seconds;
            disabling an account or resetting its password also signs them out.
          </p>
        </div>
        {users && users.length > 0 ? (
          <div className="ad-filter">
            <label htmlFor="ad-user-filter" className="sr-only">
              Filter users
            </label>
            <input
              id="ad-user-filter"
              className="ad-input"
              type="search"
              placeholder="Filter by name, email, role, status"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        ) : null}
      </div>

      {error && !data ? (
        <div className="ad-msg error" role="alert">
          Could not load users: {error}{" "}
          <button type="button" className="ad-btn small" onClick={onReload} style={{ marginLeft: 8 }}>
            Retry
          </button>
        </div>
      ) : !users ? (
        <div className="ad-loading" aria-busy="true">
          Loading users…
        </div>
      ) : users.length === 0 ? (
        <div className="ad-empty">
          <h3>No one has signed up yet</h3>
          <p>
            Share the sign-up link. Each person creates their own login and appears here, where you can set their role
            or disable them.
          </p>
          <div className="ad-share">
            <code className="ad-code">{signupUrl}</code>
            <button type="button" className="ad-btn small" onClick={copyLink}>
              {copied ? "Copied" : "Copy link"}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="ad-table-scroll">
            <table className="ad-table">
              <thead>
                <tr>
                  <th scope="col">User</th>
                  <th scope="col">Role</th>
                  <th scope="col">Status</th>
                  <th scope="col">Joined</th>
                  <th scope="col">Last seen</th>
                  <th scope="col" className="num">
                    Logins
                  </th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {visible.map((u) => {
                  const rowBusy = busy.has(u.id);
                  return (
                    <tr key={u.id} className={rowBusy ? "busy" : undefined} aria-busy={rowBusy || undefined}>
                      <td className="person">
                        <div className="ad-user-name">{u.name}</div>
                        <div className="ad-user-email">{u.email}</div>
                      </td>
                      <td data-label="Role">
                        <select
                          className="ad-select"
                          aria-label={`Role for ${u.email}`}
                          value={u.role}
                          disabled={rowBusy}
                          onChange={(e) => {
                            const role = e.target.value as StoredRole;
                            void patchUser(u, { role }, `${u.email} is now a ${ROLE_LABEL[role].toLowerCase()}.`);
                          }}
                        >
                          {STORED_ROLES.map((r) => (
                            <option key={r} value={r}>
                              {ROLE_LABEL[r]}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td data-label="Status">
                        <div className="ad-cell-row">
                          <span className={`ad-status ${u.status}`} aria-hidden="true" />
                          <select
                            className="ad-select"
                            aria-label={`Status for ${u.email}`}
                            value={u.status}
                            disabled={rowBusy}
                            onChange={(e) => {
                              const status = e.target.value as UserStatus;
                              void patchUser(u, { status }, `${u.email} is now ${STATUS_LABEL[status].toLowerCase()}.`);
                            }}
                          >
                            {USER_STATUSES.map((s) => (
                              <option key={s} value={s}>
                                {STATUS_LABEL[s]}
                              </option>
                            ))}
                          </select>
                          {u.status === "pending" ? (
                            <button
                              type="button"
                              className="ad-btn small approve"
                              disabled={rowBusy}
                              onClick={() => void patchUser(u, { status: "active" }, `Approved ${u.email}.`)}
                            >
                              Approve
                            </button>
                          ) : null}
                        </div>
                      </td>
                      <td data-label="Joined" className="when" title={formatDateTime(u.createdAt)}>
                        {formatDate(u.createdAt)}
                      </td>
                      <td
                        data-label="Last seen"
                        className="when"
                        title={u.lastSeenAt === null ? undefined : formatDateTime(u.lastSeenAt)}
                      >
                        {formatAgo(u.lastSeenAt, now)}
                      </td>
                      <td data-label="Logins" className="num">
                        {u.loginCount}
                      </td>
                      <td className="actions">
                        <div className="ad-actions">
                          <button
                            type="button"
                            className="ad-btn small"
                            disabled={rowBusy}
                            aria-label={`Reset password for ${u.email}`}
                            onClick={() => openModal({ kind: "reset", user: u })}
                          >
                            Reset password
                          </button>
                          <button
                            type="button"
                            className="ad-btn small danger"
                            disabled={rowBusy}
                            aria-label={`Delete ${u.email}`}
                            onClick={() => openModal({ kind: "delete", user: u })}
                          >
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {visible.length === 0 ? <p className="ad-note">No users match “{query.trim()}”.</p> : null}
          <p className="ad-note">
            Sign-up link: <code className="ad-code">{signupUrl}</code>{" "}
            <button type="button" className="ad-btn small" onClick={copyLink} style={{ marginLeft: 6 }}>
              {copied ? "Copied" : "Copy link"}
            </button>
          </p>
        </>
      )}

      {modal?.kind === "reset" ? (
        <Dialog
          title="Reset password"
          onClose={() => (modalBusy ? undefined : setModal(null))}
          onSubmit={() => void submitReset(modal.user)}
        >
          <p>
            Set a new password for <strong>{modal.user.name}</strong> ({modal.user.email}). They will be signed out
            everywhere and must use the new password — there is no email, so you need to pass it on yourself.
          </p>
          <div className="au-field">
            <label htmlFor="ad-new-password">New password</label>
            <input
              ref={passwordRef}
              id="ad-new-password"
              className="ad-input"
              type="text"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              autoFocus
              minLength={PASSWORD_MIN_LENGTH}
              maxLength={PASSWORD_MAX_LENGTH}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              aria-invalid={modalError ? true : undefined}
              aria-describedby="ad-new-password-hint"
            />
            <p id="ad-new-password-hint" className={modalError ? "au-field-error" : "au-hint"} role={modalError ? "alert" : undefined}>
              {modalError ?? `At least ${PASSWORD_MIN_LENGTH} characters. Shown in clear so you can copy it.`}
            </p>
          </div>
          <div className="ad-bar">
            <button type="button" className="ad-btn" onClick={() => setModal(null)} disabled={modalBusy}>
              Cancel
            </button>
            <button type="submit" className="ad-btn primary" disabled={modalBusy}>
              {modalBusy ? "Saving…" : "Set password"}
            </button>
          </div>
        </Dialog>
      ) : null}

      {modal?.kind === "delete" ? (
        <Dialog
          title="Delete this account?"
          onClose={() => (modalBusy ? undefined : setModal(null))}
          onSubmit={() => void submitDelete(modal.user)}
        >
          <p>
            <strong>{modal.user.name}</strong> ({modal.user.email}) will be removed and signed out. This cannot be
            undone, though they could sign up again while sign-ups are open. To block someone, set their status to
            Disabled instead.
          </p>
          {modalError ? (
            <p className="ad-msg error" role="alert">
              {modalError}
            </p>
          ) : null}
          <div className="ad-bar">
            <button type="button" className="ad-btn" onClick={() => setModal(null)} disabled={modalBusy} autoFocus>
              Cancel
            </button>
            <button type="submit" className="ad-btn danger primary" disabled={modalBusy}>
              {modalBusy ? "Deleting…" : `Delete ${modal.user.name}`}
            </button>
          </div>
        </Dialog>
      ) : null}
    </section>
  );
}
