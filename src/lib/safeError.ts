// What an upstream failure is allowed to say to a browser.
//
// Provider calls put API keys in query strings (`token=`, `apikey=`) and request headers, and
// providers echo keys back in their own error/notice bodies. An arbitrary Error — a fetch failure
// with a URL in it, a JSON parse error quoting the body, an upstream notice — must therefore
// never be forwarded as-is. Only messages this app composed itself (the provider client error
// classes below, which are built from fixed text + an HTTP status + our own path/symbol) pass,
// and even those are dropped if they look like they carry a URL, a query string or a credential.
//
// No imports: used by route handlers, by src/lib modules and by plain-node unit tests.

const SAFE_ERROR_NAMES: ReadonlySet<string> = new Set([
  "AlpacaError",
  "FinnhubError",
  "FmpError",
  "AlphaVantageError",
  "SecError",
]);

const MAX_PUBLIC_LENGTH = 240;
// A scheme, a query string, or a word that only shows up next to a credential.
const SUSPICIOUS = /:\/\/|[?&=]|token|apikey|bearer|authorization|password/i;

/**
 * `err`'s message when it is one of this app's own provider errors and carries nothing that
 * could be a URL or credential; `fallback` (fixed text chosen by the caller) for everything else.
 */
export function publicErrorMessage(err: unknown, fallback: string): string {
  if (!(err instanceof Error) || !SAFE_ERROR_NAMES.has(err.name)) return fallback;
  const message = err.message;
  if (!message || message.length > MAX_PUBLIC_LENGTH || SUSPICIOUS.test(message)) return fallback;
  return message;
}
