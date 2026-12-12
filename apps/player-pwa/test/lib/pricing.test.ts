import { describe, it, expect } from 'vitest';
import {
  pricePerPlayer,
  pitchCostForDuration,
  round2,
  PLATFORM_MARGIN_SAR,
  estimatePricing,
} from '@/lib/api-adapter';

describe('pitchCostForDuration', () => {
  it('prices a full hour at the hourly rate', () => {
    expect(pitchCostForDuration(200, 60)).toBe(200);
  });

  it('prorates 90 minutes to 1.5x the hourly rate', () => {
    expect(pitchCostForDuration(200, 90)).toBe(300);
  });

  it('prorates 30 minutes to half the hourly rate', () => {
    expect(pitchCostForDuration(200, 30)).toBe(100);
  });

  it('prorates a fractional result without rounding error', () => {
    expect(pitchCostForDuration(150, 45)).toBe(112.5);
  });
});

describe('estimatePricing — P2-441 live margin (run #255)', () => {
  it('uses the LIVE margin when provided (server truth, not the bundle)', () => {
    // (200 / 13) + 7.5 = 22.8846… → ceil 2dp = 22.89; fee = the exact margin.
    const est = estimatePricing(200, 14, 7.5);
    expect(est.playerShare).toBe(22.89);
    expect(est.platformFeeSar).toBe(7.5);
  });

  it('margin 0 drops the fee line AND the per-player charge (host sees SAR 0 fee)', () => {
    // Worker request D-20261205-02: with pitch rate 0 and margin 0 the host
    // must see SAR 0 — same as players are charged.
    const free = estimatePricing(0, 14, 0);
    expect(free.playerShare).toBe(0);
    expect(free.platformFeeSar).toBeNull();

    const zeroMarginPricedPitch = estimatePricing(200, 14, 0);
    expect(zeroMarginPricedPitch.playerShare).toBe(round2(200 / 13));
    expect(zeroMarginPricedPitch.platformFeeSar).toBeNull();
  });

  it('falls back to the bundled constant while the live margin loads (null)', () => {
    // null = not loaded yet → today's behavior (PLATFORM_MARGIN_SAR = 5).
    const est = estimatePricing(200, 14, null);
    expect(est.playerShare).toBe(pricePerPlayer(200, 14));
    expect(est.platformFeeSar).toBe(5);
  });

  it('single-player (maxPlayers < 2) keeps the legacy shape', () => {
    expect(estimatePricing(200, 1, 5)).toEqual({ playerShare: 200, platformFeeSar: null });
  });
});

describe('pricePerPlayer', () => {
  it('mirrors MatchesService.calculatePricePerPlayer (200, 14) => 20.39', () => {
    // (200 / 13) + 5 = 15.3846… + 5 = 20.3846… → ceil to 2dp = 20.39
    expect(pricePerPlayer(200, 14)).toBe(20.39);
  });

  it('returns the raw cost when fewer than 2 players (host-only)', () => {
    expect(pricePerPlayer(200, 1)).toBe(200);
  });

  it('always includes the platform margin on top of the share', () => {
    const share = 200 / 13;
    // 20.39 > share + margin (20.3846…) — the margin is present.
    expect(pricePerPlayer(200, 14)).toBeGreaterThan(share + PLATFORM_MARGIN_SAR - 0.01);
  });
});

describe('round2', () => {
  it('rounds up to 2 decimal places', () => {
    expect(round2(15.384615)).toBe(15.39);
    expect(round2(20.384615)).toBe(20.39);
  });

  it('leaves whole amounts unchanged', () => {
    expect(round2(100)).toBe(100);
  });
});
