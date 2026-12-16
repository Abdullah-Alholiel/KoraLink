/**
 * P2-473 (run #274): pagination query-param parse guard.
 *
 * Bare `parseInt(x, 10)` on an `@Query()` string returns NaN for junk
 * (`?perPage=abc`). The service clamps `Math.max(1, NaN)` stay NaN, so
 * `LIMIT NaN` reaches PostgreSQL → SQL syntax error → HTTP 500. Junk
 * query params must fall back to the default, not 500.
 *
 * Shape (matches the users.controller.ts:96-97 house pattern):
 * - ABSENT param → the provided fallback (each call site names its own
 *   documented default — 20/20/30 — so the wire contract stays visible
 *   in the diff).
 * - PRESENT junk → the provided fallback → clean 200 with defaults.
 * - VALID number → the number (fractional values truncate; "0" stays 0
 *   and is clamped by the service `Math.max(1, …)` as today).
 *
 * @example
 *   page: parseIntParam(page, 1),
 *   perPage: parseIntParam(perPage, 20),
 */
export function parseIntParam(
  raw: string | undefined,
  fallback: number,
): number {
  if (raw === undefined) return fallback;
  const parsed = parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}
