// Request-body hygiene for JSON endpoints. Uses only the web-standard Request, so it runs under
// `node --test` as well as in route handlers.

/** Enough for any sign-in / sign-up / settings payload, small enough that parsing it is free. */
export const AUTH_BODY_MAX_BYTES = 10_000;

export type JsonBodyResult = { ok: true; body: unknown } | { ok: false; status: 400 | 413; error: string };

/**
 * True when the request declares a JSON body (`application/json`, parameters such as
 * `; charset=utf-8` allowed). Required on every mutating route: a cross-site HTML form can only
 * send urlencoded / multipart / text-plain bodies, and a cross-site fetch() cannot set this
 * content type without a CORS preflight (which this app never answers) — so the check also
 * covers browsers/requests that omit the Origin header.
 */
export function hasJsonContentType(headers: { get(name: string): string | null }): boolean {
  const value = headers.get("content-type");
  if (typeof value !== "string") return false;
  return value.split(";")[0].trim().toLowerCase() === "application/json";
}

/**
 * Reads and parses a JSON body of at most `maxBytes`. The declared Content-Length is checked
 * first (cheap rejection), but it can be missing or a lie (chunked transfer), so the stream is
 * also counted while it is read and abandoned as soon as it runs over.
 */
export async function readJsonBody(req: Request, maxBytes: number = AUTH_BODY_MAX_BYTES): Promise<JsonBodyResult> {
  const tooLarge: JsonBodyResult = { ok: false, status: 413, error: "Request body is too large." };
  const declared = req.headers.get("content-length");
  if (declared !== null) {
    const n = Number(declared);
    if (!Number.isFinite(n) || n < 0) return { ok: false, status: 400, error: "Invalid Content-Length." };
    if (n > maxBytes) return tooLarge;
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  if (req.body) {
    const reader = req.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return tooLarge;
        }
        chunks.push(value);
      }
    } catch {
      return { ok: false, status: 400, error: "Invalid JSON body" };
    }
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { ok: true, body: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown };
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON body" };
  }
}
