import type { Metadata } from "next";
import AuthShell from "@/components/auth/AuthShell";
import SignupForm from "@/components/auth/SignupForm";
import { getConfig } from "@/lib/auth/config";
import type { SignupMode } from "@/lib/auth/types";
import "../auth.css";

export const metadata: Metadata = {
  title: "Create account",
  robots: { index: false, follow: false },
};

function first(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  // A hint only, so visitors learn "closed" / "needs approval" before filling the form in. The
  // POST is what decides; if the datastore cannot be read the form simply shows no hint.
  let mode: SignupMode | null = null;
  try {
    mode = (await getConfig()).signupMode;
  } catch {
    mode = null;
  }
  return (
    <AuthShell
      heading="Create account"
      sub="Free. Your own login to the map, live prices, daily movers and the earnings calendar."
    >
      <SignupForm next={first(params.next)} mode={mode} />
    </AuthShell>
  );
}
