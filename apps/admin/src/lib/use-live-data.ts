'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { io, Socket } from 'socket.io-client';
import { api, getToken, apiErrorToMessage } from '@/lib/api';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001/api/v1';
const WS_BASE = API_URL.replace(/\/api\/v1$/, '');

export type OpsEntity =
  | 'users'
  | 'matches'
  | 'venues'
  | 'pitches'
  | 'disputes'
  | 'transactions'
  | 'settlements'
  | 'settings'
  | 'reports';

/**
 * P2-533 (Reviewer A run #306): read-path failures surface through the SAME
 * classified-error contract as every mutation surface (P2-522 census) — a
 * 500/network/409 on any admin list fetch now renders the localized `errors.*`
 * copy, never the raw engine message ("Failed to fetch").
 *
 * `useTranslations()` resolves against the root AdminI18nProvider, so an
 * Arabic-locale admin gets the AR copy (PR-Agent r1 MINOR on PR #434 — the
 * first cut used an EN-only catalog; this replaces it). `errors.generic` is
 * the unclassified fallback (apiErrorToMessage's fallbackKey contract);
 * classified buckets win first. Every catalog bucket is truthful on a READ:
 * offline rejects pre-flight in apiFetch (nothing was sent), validation =
 * the operator's filter values.
 */

/**
 * Live admin/partner data hook.
 *
 * Fetches on mount, then refetches whenever:
 *  1. the API pushes an `ops-data-changed` ping over the `/lobby` socket
 *     (fired by every mutation that ops consoles display), or
 *  2. the tab regains focus, or
 *  3. a 30s fallback interval elapses (covers missed socket events).
 *
 * `entities` filters socket-driven refreshes to the entities a page renders
 * (a `users` ping won't refetch the transactions table).
 */
export function useLiveAdminData<T>(
  path: string,
  entities: OpsEntity[] = [],
  options?: { pollMs?: number },
) {
  const t = useTranslations();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [live, setLive] = useState(false);
  // P2-55 (run #42): true once the live socket CONNECTED and then dropped —
  // the rendered data may be aging. Never-connected is not stale.
  const [stale, setStale] = useState(false);
  const wasConnectedRef = useRef(false);
  const entitiesRef = useRef(entities);
  entitiesRef.current = entities;

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await api.get<T>(path));
    } catch (e) {
      // P2-533: classified + locale-aware copy, never the raw e.message
      // (Reviewer A #306; AR parity per PR-Agent r1 on PR #434).
      setError(apiErrorToMessage(e, t, 'errors.generic'));
    } finally {
      setLoading(false);
    }
  }, [path, t]);

  useEffect(() => {
    reload();
  }, [reload]);

  // ── Live socket refresh ──
  useEffect(() => {
    const token = getToken();
    if (!token) return;

    const socket: Socket = io(`${WS_BASE}/lobby`, {
      path: '/socket.io',
      transports: ['websocket'],
      auth: { token },
      reconnection: true,
      reconnectionAttempts: 10,
      reconnectionDelay: 1000,
    });

    socket.on('connect', () => {
      wasConnectedRef.current = true;
      setLive(true);
      setStale(false);
    });
    socket.on('disconnect', () => {
      setLive(false);
      // Only "stale" after a REAL drop (connected at least once). A page
      // whose socket never connected (e.g. missing token) is not stale —
      // it simply never had live updates (P2-55, run #42).
      if (wasConnectedRef.current) setStale(true);
    });
    socket.on('ops-data-changed', (payload: { entity: OpsEntity }) => {
      const wanted = entitiesRef.current;
      if (wanted.length === 0 || wanted.includes(payload.entity)) {
        reload();
      }
    });

    return () => {
      socket.disconnect();
    };
  }, [reload]);

  // ── Focus + interval fallbacks ──
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') reload();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);

    const interval = window.setInterval(
      reload,
      options?.pollMs ?? 30_000,
    );

    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      window.clearInterval(interval);
    };
  }, [reload, options?.pollMs]);

  return { data, error, loading, reload, live, stale };
}
