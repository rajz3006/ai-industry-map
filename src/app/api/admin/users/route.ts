import { NextResponse } from "next/server";
import { withAuth } from "@/lib/auth/guard";
import { listUsers, toPublicUser, userStats } from "@/lib/auth/users";
import { getKv } from "@/lib/store/kv";

// Every stored account (newest first) plus headline counts. The env-defined admin is not a stored
// user and is not listed. toPublicUser strips passwordHash/sessionVersion.
export const GET = withAuth(
  async () => {
    const users = await listUsers();
    return NextResponse.json({
      users: users.map(toPublicUser),
      stats: userStats(users),
      // False = memory-only store (deployed without a KV): the UI warns that nothing persists.
      persistent: getKv().isPersistent(),
    });
  },
  { admin: true }
);
