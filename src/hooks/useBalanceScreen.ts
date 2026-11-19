"use client";

import { useEffect, useRef } from "react";
import { useSharedResource } from "./useSharedResource";
import type { BalanceScreenResponse } from "@/app/api/balance-screen/route";

// The server only recomputes a company when it files a new 10-K/10-Q, so once the first fill is
// done most polls return stored results instantly — "fresh enough" is minutes, not seconds.
const STALE_MS = 15 * 60_000;
// While profiles are still being computed (first load, or right after new filings) ask again as
// soon as the last answer arrives, as long as it made progress. If a round made no progress
// (EDGAR slow or failing) back off instead of hammering it.
const PROGRESS_POLL_MS = 800;
const STALLED_POLL_MS = 15_000;

async function fetchBalanceScreen(): Promise<BalanceScreenResponse> {
  const res = await fetch("/api/balance-screen");
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error ?? `Request failed (${res.status})`);
  return body as BalanceScreenResponse;
}

/** `enabled: false` skips the request entirely — the route is only open to holders of the Markets tab. */
export function useBalanceScreen(enabled: boolean = true): {
  data: BalanceScreenResponse | null;
  loading: boolean;
  error: string | null;
  refresh: () => void;
} {
  const { data, loading, error, refresh } = useSharedResource<BalanceScreenResponse>(enabled ? "balance-screen" : null, fetchBalanceScreen, {
    staleMs: STALE_MS,
  });
  const lastPending = useRef<number | null>(null);

  useEffect(() => {
    if (!data || data.pending <= 0) {
      lastPending.current = null;
      return;
    }
    const progressed = lastPending.current === null || data.pending < lastPending.current;
    lastPending.current = data.pending;
    const t = setTimeout(() => refresh(), progressed ? PROGRESS_POLL_MS : STALLED_POLL_MS);
    return () => clearTimeout(t);
  }, [data, refresh]);

  return { data, loading, error, refresh };
}
