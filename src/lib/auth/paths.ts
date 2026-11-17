// Pure path rules used by src/proxy.ts, kept apart from `next/*` so they are unit-testable.

/**
 * True for a request path that tries to step outside the route it names: a `..` path segment, a
 * backslash, or a percent-encoded slash / backslash / dot / percent sign (any letter case). No
 * real URL of this app contains any of these, while Next's static-file handling decodes them
 * AFTER the proxy has matched on the raw prefix — `/_next/..%2fsecret.html` used to be passed
 * through as a "build asset" and then served from /public. Such requests get a 404 before
 * anything else is decided.
 *
 * `..` is only matched as a whole segment: with every encoded dot/slash/backslash refused, that
 * is the only form that can traverse, and bundler chunk names may legitimately contain two dots
 * in a row (e.g. `abc.._.js`).
 */
export function isTraversalPath(rawPath: string): boolean {
  return /(?:^|\/)\.\.(?:\/|$)/.test(rawPath) || rawPath.includes("\\") || /%(?:2f|5c|2e|25)/i.test(rawPath);
}

/**
 * Canonical form for comparing a request path against a list: percent-decoded, lower-cased
 * (macOS and Windows filesystems are case-insensitive, so /Secret.HTML serves secret.html),
 * duplicate slashes collapsed, trailing slash dropped. Null when the path cannot be decoded.
 */
export function canonicalPath(pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const collapsed = decoded.toLowerCase().replace(/\/{2,}/g, "/");
  return collapsed.length > 1 && collapsed.endsWith("/") ? collapsed.slice(0, -1) : collapsed;
}

/**
 * Files under /public that only the admin may fetch (canonical form). /public is served to any
 * request the proxy lets through, so without this list every signed-in user could load them.
 */
export const ADMIN_ONLY_PATHS: ReadonlySet<string> = new Set(["/day-trade-desk.html"]);

export function isAdminOnlyPath(pathname: string): boolean {
  const canonical = canonicalPath(pathname);
  // Undecodable → treat as protected: it cannot be a legitimate request for anything else.
  return canonical === null || ADMIN_ONLY_PATHS.has(canonical);
}

/**
 * The only /_next paths the proxy passes without a session: hashed build assets, the image
 * optimizer, and the dev-server HMR endpoint. (Everything a signed-out visitor's login page
 * needs lives under /_next/static.)
 */
export function isPublicNextAsset(pathname: string): boolean {
  return (
    pathname.startsWith("/_next/static/") ||
    pathname === "/_next/image" ||
    pathname.startsWith("/_next/image/") ||
    pathname === "/_next/webpack-hmr" ||
    pathname.startsWith("/_next/webpack-hmr/")
  );
}
