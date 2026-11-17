// The one function that decides which network address a rate limit is keyed on.
//
// Who may be believed depends on where the app runs:
// - On Vercel (process.env.VERCEL set) the platform's edge sets `x-real-ip` and OVERWRITES
//   `x-forwarded-for`, so a client cannot inject either: `x-real-ip`, else the first
//   `x-forwarded-for` entry.
// - Anywhere else nothing guarantees who wrote the header. A client can send its own
//   `X-Forwarded-For: <anything>` and a reverse proxy will APPEND the real peer address after it,
//   so the first entry is attacker-controlled and only the LAST one — written by the proxy
//   nearest to this server — can be trusted. ASSUMPTION: a self-hosted deployment sits behind
//   exactly one reverse proxy that appends to (or sets) X-Forwarded-For. With no proxy at all
//   (plain `next dev` / `next start`) the header is entirely client-supplied; the last entry is
//   then still just a client claim, which is the best available without the socket address, and
//   with no header every caller shares one constant bucket rather than escaping the limit.
//
// IPv6 addresses are collapsed to their /64: a single subscriber is routinely handed a whole /64
// (2^64 addresses), so keying on the full address would make every limit trivially avoidable.
//
// No `next/*` imports: unit-tested with `node --test`.

import { isIP } from "node:net";

/** Bucket shared by all traffic whose address cannot be determined. */
export const UNKNOWN_ADDRESS = "unknown";

type HeaderBag = { get(name: string): string | null };

/** The 8 hextets of an IPv6 address (no zone id), or null when it is not valid IPv6. */
function ipv6Groups(address: string): number[] | null {
  if (isIP(address) !== 6) return null;
  let text = address;
  // Embedded IPv4 tail (::ffff:1.2.3.4) → two hextets.
  const lastColon = text.lastIndexOf(":");
  const tail = text.slice(lastColon + 1);
  if (tail.includes(".")) {
    const octets = tail.split(".").map(Number);
    if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) return null;
    text = `${text.slice(0, lastColon + 1)}${((octets[0] << 8) | octets[1]).toString(16)}:${((octets[2] << 8) | octets[3]).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (missing < 0) return null;
  const groups = [...head, ...Array<string>(missing).fill("0"), ...rest].map((g) => parseInt(g, 16));
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

/**
 * Canonical rate-limit key for one address: IPv4 as-is, IPv4-mapped IPv6 as its IPv4, other IPv6
 * as its /64 prefix ("2001:db8:1:2::/64"). Anything that is not an IP address → UNKNOWN_ADDRESS,
 * so junk header values cannot mint fresh buckets.
 */
export function normalizeAddress(raw: string | null | undefined): string {
  if (typeof raw !== "string") return UNKNOWN_ADDRESS;
  let text = raw.trim().toLowerCase();
  if (!text || text.length > 100) return UNKNOWN_ADDRESS;
  // "[v6]:port" and "v4:port" forms some proxies emit.
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(text);
  if (bracketed) text = bracketed[1];
  else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(text)) text = text.slice(0, text.lastIndexOf(":"));
  const zone = text.indexOf("%");
  if (zone !== -1) text = text.slice(0, zone);

  if (isIP(text) === 4) return text;
  const groups = ipv6Groups(text);
  if (!groups) return UNKNOWN_ADDRESS;
  const mapped = groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff;
  if (mapped) return `${groups[6] >> 8}.${groups[6] & 0xff}.${groups[7] >> 8}.${groups[7] & 0xff}`;
  return `${groups.slice(0, 4).map((g) => g.toString(16)).join(":")}::/64`;
}

function forwardedEntries(headers: HeaderBag): string[] {
  return (headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * The address to key rate limits on for this request (see the trust rules at the top of the
 * file). `onVercel` defaults to the environment; tests pass it explicitly.
 */
export function clientAddress(headers: HeaderBag, onVercel: boolean = Boolean(process.env.VERCEL)): string {
  const forwarded = forwardedEntries(headers);
  if (onVercel) {
    return normalizeAddress(headers.get("x-real-ip")?.trim() || forwarded[0]);
  }
  return normalizeAddress(forwarded[forwarded.length - 1]);
}
