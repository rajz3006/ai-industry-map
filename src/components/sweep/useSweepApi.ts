"use client";

import { useCallback, useEffect, useState } from "react";

export interface SweepFetch<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  retry: () => void;
}

/**
 * Fetches one /api/sweep URL. A non-OK status or an `{error}` body becomes a plain error
 * message. There is no fallback data: the caller shows the error state.
 */
export function useSweepApi<T>(url: string | null): SweepFetch<T> {
  const [state, setState] = useState<{ url: string | null; data: T | null; error: string | null }>({
    url: null,
    data: null,
    error: null,
  });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    fetch(url)
      .then(async (res) => {
        let body: unknown = null;
        try {
          body = await res.json();
        } catch {
          body = null;
        }
        if (cancelled) return;
        if (body && typeof body === "object" && "error" in body && typeof (body as { error: unknown }).error === "string") {
          setState({ url, data: null, error: (body as { error: string }).error });
        } else if (!res.ok || body === null) {
          setState({ url, data: null, error: `The server sent status ${res.status}.` });
        } else {
          setState({ url, data: body as T, error: null });
        }
      })
      .catch(() => {
        if (!cancelled) setState({ url, data: null, error: "The request did not reach the server." });
      });
    return () => {
      cancelled = true;
    };
  }, [url, attempt]);

  const retry = useCallback(() => {
    setState({ url: null, data: null, error: null });
    setAttempt((a) => a + 1);
  }, []);

  // Data or an error for an older URL is never shown for the current one.
  const current = state.url === url;
  return {
    data: current ? state.data : null,
    error: current ? state.error : null,
    loading: !!url && (!current || (state.data === null && state.error === null)),
    retry,
  };
}
