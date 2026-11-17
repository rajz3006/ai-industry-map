// Tiny JSON fetch helper shared by the sign-in / sign-up forms and the admin console.
// Every API in this app answers JSON and reports failures as `{ error: string }`.

export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

function errorText(body: unknown, status: number): string {
  if (typeof body === "object" && body !== null && "error" in body) {
    const message = (body as { error: unknown }).error;
    if (typeof message === "string" && message) return message;
  }
  return `Request failed (HTTP ${status}).`;
}

/**
 * Same-origin JSON request. A `body` is sent as JSON with the Content-Type the server expects on
 * mutating requests. Resolves with the parsed body on 2xx; throws ApiError (carrying the server's
 * own message and the status) otherwise, or with status 0 when the network request itself failed.
 */
export async function apiJson<T>(url: string, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" = "GET", body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      headers: method === "GET" ? { Accept: "application/json" } : { Accept: "application/json", "Content-Type": "application/json" },
      body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
    });
  } catch {
    throw new ApiError("Could not reach the server. Check your connection and try again.", 0);
  }
  let parsed: unknown = null;
  try {
    parsed = await res.json();
  } catch {
    /* non-JSON body (e.g. an HTML 404 page) — handled by the status below */
  }
  if (!res.ok) throw new ApiError(errorText(parsed, res.status), res.status);
  return parsed as T;
}

export function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
