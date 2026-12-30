'use client';

/**
 * t_8f0e96d8 — the "a modal takeover is open" gate.
 *
 * MEASURED DEFECT (parent card t_8f0e96d8 / t_b885f07a): the analytics-consent
 * banner (ConsentBanner, fixed bottom-3 z-[80]) sits OVER the bottom-sheet
 * ladder (BottomSheet backdrop z-[60] / panel z-[70]). On a fresh device the
 * banner overlaps every bottom-anchored sheet CTA and elementFromPoint at the
 * CTA's centre resolves to the banner — a real click is
 * INTERCEPTED_BY_OVERLAY. A fresh-device player could not start a card
 * top-up until they happened to dismiss the consent banner first.
 *
 * THE DECISION (temporal separation — the only measured option that does not
 * trade the money path against the consent prompt):
 *   - Raising the SHEET above the banner was measured and REJECTED by the
 *     parent task: the consent accept/decline buttons become unreachable
 *     while a sheet is open — it trades a top-up bug for a consent bug.
 *   - Auto-DECLINING the banner when a sheet opens was REJECTED on PDPL
 *     grounds: it would fabricate a consent DENIAL the player never chose.
 *   - Instead, while any BottomSheet is open, PASSIVE bottom chrome (the
 *     consent banner, the install banner) YIELDS — it unmounts for the
 *     duration and returns the moment the sheet closes. No storage is
 *     written, no decision is recorded, the z-ladder is untouched (the
 *     banner stays z-[80] so it stays ABOVE everything when no sheet is
 *     open — the parent task's regression pin on the ladder still holds).
 *
 * Because the banner is portaled to document.body (structure guard
 * no-unportaled-overlays) and BottomSheet is the ONE shared component all
 * 31 sheet consumers render through, this gate is also one component: every
 * sheet in the app announces itself here, so the class is closed for the
 * whole ladder, not just the top-up sheet.
 *
 * Mechanism: a module-level open counter + useSyncExternalStore. A counter
 * (not a boolean) survives overlapping sheets — the chrome stays hidden
 * until the LAST open sheet closes. The server snapshot is `false`, which
 * matches every component's pre-mount render (hydration-safe: the consent
 * banner's own pre-mount state is `visible=false`, so both renders agree
 * it renders nothing before hydration).
 */

import { useSyncExternalStore } from 'react';

/** Fired on every open/close transition (the useSyncExternalStore source). */
const MODAL_TAKEOVER_EVENT = 'koralink:modal-takeover-changed';

let openTakeovers = 0;
let listeners = new Set<() => void>();

function emit(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(MODAL_TAKEOVER_EVENT));
  }
  for (const listener of listeners) listener();
}

/** BottomSheet calls this when it renders open (effect mount). */
export function modalTakeoverOpened(): void {
  openTakeovers += 1;
  emit();
}

/** BottomSheet calls this on close OR effect cleanup — always paired. */
export function modalTakeoverClosed(): void {
  openTakeovers = Math.max(0, openTakeovers - 1);
  emit();
}

/**
 * Test seam only — resets the counter + listeners so suites start clean.
 * NEVER call from app code: it can hide chrome while a sheet is open.
 */
export function resetModalTakeoversForTest(): void {
  openTakeovers = 0;
  listeners = new Set();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): boolean {
  return openTakeovers > 0;
}

function getServerSnapshot(): boolean {
  return false;
}

/**
 * True while ANY BottomSheet is open. Passive bottom-anchored chrome
 * (consent banner, install banner) must render nothing while this is true
 * — that is the whole fix: each surface owns the bottom edge exactly when
 * the other cannot be interacted with anyway.
 */
export function useModalTakeoverOpen(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
