import { NextResponse } from "next/server";
import { withAuth } from "@/lib/auth/guard";
import { getDurableView } from "@/lib/durable/service";

export type { DurableViewResponse } from "@/lib/durable/apiTypes";

// "Durable rotation" view in the Sweep Setups tab: the bot's state, last plan, next orders and run
// history. Admin only (the account is the owner's paper account).
export const GET = withAuth(async () => NextResponse.json(await getDurableView()), { admin: true });
