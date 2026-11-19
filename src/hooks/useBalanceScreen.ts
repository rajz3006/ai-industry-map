"use client";

import { useEffect } from "react";
import { useSharedResource } from "./useSharedResource";
import type { BalanceScreenResponse } from "@/app/api/balance-screen/route";

// The server only recomputes a company when it files a new 10-K/10-Q, so most polls return stored
// results instantly — "fresh enough" is minutes, not seconds.
const STALE_MS = 15 * 60_000;
// While profiles are still being computed (first load, or right after new filings), poll again
// shortly so the filter fills in without the reader doing anything.
const FILL_POLL_MS = 12_000;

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

  useEffect(() => {
    if (!data || data.pending <= 0) return;
    const t = setTimeout(() => refresh(), FILL_POLL_MS);
    return () => clearTimeout(t);
  }, [data, refresh]);

  return { data, loading, error, refresh };
}
