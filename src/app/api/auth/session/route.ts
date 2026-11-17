import { NextResponse } from "next/server";
import { getConfig } from "@/lib/auth/config";
import { withAuth } from "@/lib/auth/guard";
import { tabsForRole } from "@/lib/auth/tabs";
import type { SessionInfo } from "@/lib/auth/types";

// Who am I, which tabs may I open, and how often should I poll prices. `anyUser`: a signed-in user
// with zero tabs still needs this to render the "nothing shared with you yet" page.
export const GET = withAuth(
  async (_req, _ctx, user) => {
    const config = await getConfig();
    const info: SessionInfo = { user, tabs: tabsForRole(user.role, config), quoteRefreshMs: config.quoteRefreshMs };
    return NextResponse.json(info);
  },
  { anyUser: true }
);
