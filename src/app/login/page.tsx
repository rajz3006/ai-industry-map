import type { Metadata } from "next";
import AuthShell from "@/components/auth/AuthShell";
import LoginForm from "@/components/auth/LoginForm";
import "../auth.css";

export const metadata: Metadata = {
  title: "Sign in",
  robots: { index: false, follow: false },
};

function first(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

// Signed-in visitors never get here: the proxy redirects them to "/" (unless ?reauth=1, where it
// clears the stale cookie and lets the form render).
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  return (
    <AuthShell heading="Sign in" sub="Use the email and password you signed up with.">
      <LoginForm next={first(params.next)} reauth={first(params.reauth) === "1"} />
    </AuthShell>
  );
}
