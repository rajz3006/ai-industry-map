import { NextResponse } from "next/server";
import { ConfigValidationError, getConfig, updateConfig } from "@/lib/auth/config";
import { jsonError, withAuth } from "@/lib/auth/guard";
import { REFRESH_OPTIONS, REFRESH_OPTIONS_MS, TAB_DEFS } from "@/lib/auth/tabs";
import { getKv } from "@/lib/store/kv";

// Current settings plus everything the admin console needs to render its editors.
export const GET = withAuth(
  async () => {
    return NextResponse.json({
      config: await getConfig(),
      tabs: TAB_DEFS,
      refreshOptionsMs: REFRESH_OPTIONS_MS,
      refreshOptions: REFRESH_OPTIONS,
      persistent: getKv().isPersistent(),
    });
  },
  { admin: true }
);

// Partial update: any subset of tabMatrix (.member / .user), quoteRefreshMs, signupMode,
// maxSignupsPerDay.
export const PUT = withAuth(
  async (req, _ctx, user) => {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return jsonError("Invalid JSON body", 400);
    }
    try {
      return NextResponse.json({ config: await updateConfig(body, user.email) });
    } catch (err) {
      if (err instanceof ConfigValidationError) return jsonError(err.message, 400);
      throw err;
    }
  },
  { admin: true }
);
