import { NextResponse } from "next/server";
import { invalidateUserCache, jsonError, withAuth } from "@/lib/auth/guard";
import { validatePassword } from "@/lib/auth/password";
import { ADMIN_UID } from "@/lib/auth/session";
import { NAME_MAX_LENGTH, STORED_ROLES, USER_STATUSES } from "@/lib/auth/tabs";
import type { StoredRole, UserStatus } from "@/lib/auth/types";
import { cleanName, deleteUser, toPublicUser, updateUser, type UserPatch } from "@/lib/auth/users";

// Next 16: dynamic route params arrive as a Promise.
type Ctx = { params: Promise<{ id: string }> };

interface PatchBody {
  role?: unknown;
  status?: unknown;
  name?: unknown;
  resetPassword?: unknown;
}

const ADMIN_NOT_EDITABLE = "The admin account is defined by environment variables and cannot be changed here.";

export const PATCH = withAuth<Ctx>(
  async (req, ctx) => {
    const { id } = await ctx.params;
    if (id === ADMIN_UID) return jsonError(ADMIN_NOT_EDITABLE, 400);

    let body: PatchBody;
    try {
      body = (await req.json()) as PatchBody;
    } catch {
      return jsonError("Invalid JSON body", 400);
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) return jsonError("Invalid JSON body", 400);

    const patch: UserPatch = {};
    if (body.role !== undefined) {
      // "admin" is not assignable: there is exactly one admin, defined in the environment.
      if (typeof body.role !== "string" || !(STORED_ROLES as readonly string[]).includes(body.role)) {
        return jsonError(`'role' must be one of ${STORED_ROLES.join(", ")}.`, 400);
      }
      patch.role = body.role as StoredRole;
    }
    if (body.status !== undefined) {
      if (typeof body.status !== "string" || !(USER_STATUSES as readonly string[]).includes(body.status)) {
        return jsonError(`'status' must be one of ${USER_STATUSES.join(", ")}.`, 400);
      }
      patch.status = body.status as UserStatus;
    }
    if (body.name !== undefined) {
      const name = cleanName(body.name);
      if (!name) return jsonError(`'name' must be 1–${NAME_MAX_LENGTH} characters.`, 400);
      patch.name = name;
    }
    if (body.resetPassword !== undefined) {
      const problem = validatePassword(body.resetPassword);
      if (problem || typeof body.resetPassword !== "string") return jsonError(problem ?? "Password is required.", 400);
      patch.password = body.resetPassword;
    }
    if (Object.keys(patch).length === 0) {
      return jsonError("Nothing to update: send at least one of role, status, name, resetPassword.", 400);
    }

    const updated = await updateUser(id, patch);
    if (!updated) return jsonError("User not found.", 404);
    // Applies at once on this server instance; other instances pick it up within their 30 s cache.
    invalidateUserCache(id);
    return NextResponse.json({ user: toPublicUser(updated) });
  },
  { admin: true }
);

export const DELETE = withAuth<Ctx>(
  async (_req, ctx) => {
    const { id } = await ctx.params;
    if (id === ADMIN_UID) return jsonError(ADMIN_NOT_EDITABLE, 400);
    const removed = await deleteUser(id);
    invalidateUserCache(id);
    if (!removed) return jsonError("User not found.", 404);
    return NextResponse.json({ ok: true });
  },
  { admin: true }
);
