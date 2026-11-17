import type { Metadata } from "next";
import { redirect } from "next/navigation";
import AdminConsole from "@/components/admin/AdminConsole";
import { getSessionInfo } from "@/lib/auth/guard";
import { REAUTH_LOGIN_PATH } from "@/lib/auth/session";
import "../auth.css";

export const metadata: Metadata = {
  title: "Admin",
  robots: { index: false, follow: false },
};

// The proxy has only proved "holds a signed cookie". This is the real gate for the page; every
// /api/admin/* call the console makes is checked again on the server.
export default async function AdminPage() {
  const info = await getSessionInfo();
  if (!info) redirect(REAUTH_LOGIN_PATH);
  if (info.user.role !== "admin") redirect("/");
  return <AdminConsole admin={info.user} reauthPath={REAUTH_LOGIN_PATH} />;
}
