import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import IndustryMap from "@/components/IndustryMap";
import Landing from "@/components/landing/Landing";
import { SessionProvider } from "@/components/SessionProvider";
import { getConfig } from "@/lib/auth/config";
import { getSessionInfo } from "@/lib/auth/guard";
import { REAUTH_LOGIN_PATH, SESSION_COOKIE } from "@/lib/auth/session";
import type { SignupMode } from "@/lib/auth/types";
import "./auth.css";
import "./landing.css";

// Rendered per request: reading the session cookie is a request-time API, which opts this route
// out of static rendering — the HTML differs per user and must never be cached.
export default async function Home() {
  const hasCookie = (await cookies()).has(SESSION_COOKIE);

  // No session at all: the public welcome page with sign-up. (The proxy lets "/" through.)
  if (!hasCookie) {
    let mode: SignupMode | null = null;
    try {
      mode = (await getConfig()).signupMode;
    } catch {
      mode = null; // a hint only; the POST decides
    }
    return <Landing mode={mode} />;
  }

  const info = await getSessionInfo();
  // The proxy only checks the cookie's signature, so a disabled / deleted / re-versioned / forged
  // cookie still reaches this page. A plain /login would bounce straight back here (signed
  // cookie); ?reauth=1 makes the proxy clear the cookie and show the form.
  if (!info) redirect(REAUTH_LOGIN_PATH);

  return (
    <SessionProvider initial={info}>
      <IndustryMap />
    </SessionProvider>
  );
}
