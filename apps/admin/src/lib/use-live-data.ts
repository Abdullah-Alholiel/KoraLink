'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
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
 * 500/network/409 on any admin list fetch now renders the localized
 * `errors.*` copy, never the raw engine message ("Failed to fetch").
 *
 * The hook is a client hook with no locale context, so it translates with its
 * own ROOT translator from a fixed EN catalog (the admin console's metadata
 * language — the same catalog `useHealthSignals` and the login shell use).
 * `errors.generic` is the unclassified fallback (apiErrorToMessage's
 * fallbackKey contract); classified buckets win first.
 */
const liveDataTranslate = (key: string): string => {
  // VERBATIM keys mirror apps/admin/src/messages/en.json `errors.*` (the
  // behavioral spec pins the drift); READ-ADAPTED keys reword the mutation-
  // flavored buckets ("nothing was sent" / "check your entries" are false for
  // a fetch) — the divergence is deliberate and spec-documented.
  const catalog: Record<string, string> = {
    // verbatim:
    'errors.auth': 'You are not allowed to do this, or your session has expired. Sign in again or ask an administrator for access.',
    'errors.generic': 'Something went wrong and the action did not complete. Please try again; if it keeps happening, contact support.',
    'errors.network': 'Could not reach the server — your connection may be offline. Check your connection and try again.',
    'errors.rate': 'Too many requests were sent in a short time. Wait a moment, then try again.',
    'errors.server': 'The server could not complete this action. Please try again in a moment.',
    // read-adapted:
    'errors.conflict': 'This data changed while you were viewing it. Refresh to see the latest version.',
    'errors.notFound': 'This record could not be found. It may have been removed. Refresh the page to see the latest data.',
    'errors.offline': "You're offline — reconnect to load this data.",
    'errors.validation': 'The request was not valid. Refresh the page and try again.',
  };
  return catalog[key] ?? key;
};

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
      // P2-533: classified copy, never the raw e.message (Reviewer A #306).
      setError(apiErrorToMessage(e, liveDataTranslate, 'errors.generic'));
    } finally {
      setLoading(false);
    }
  }, [path]);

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
