import {
  humanPriceAInB,
  normalizePoolStats,
  normalizePriceHistory,
} from '../lib/price-history';

// Live mainnet XRGE-qUSDC snapshot (XRGE = token_a, 0 decimals; qUSDC = token_b, 6 decimals).
const SNAP = {
  timestamp: 1796746094834,
  reserve_a: 41027086,
  reserve_b: 300290000,
  price_a_in_b: 7.319310954719036, // raw-unit ratio the node reports
  price_b_in_a: 0.13662488261347364,
};
const XRGE_USDC = { baseIsA: true, decA: 0, decB: 6 };

describe('humanPriceAInB', () => {
  it('converts the raw ratio to human units (XRGE ≈ $0.0000073, not $7.32)', () => {
    const p = humanPriceAInB(SNAP, 0, 6);
    expect(p).toBeCloseTo(300.29 / 41027086, 15);
    expect(p).toBeLessThan(0.00001);
  });

  it('falls back to the scaled price fields when reserves are missing', () => {
    const { reserve_a: _a, reserve_b: _b, ...noReserves } = SNAP;
    expect(humanPriceAInB(noReserves, 0, 6)).toBeCloseTo(7.319310954719036e-6, 15);
    const onlyB = { timestamp: 1, price_b_in_a: SNAP.price_b_in_a };
    expect(humanPriceAInB(onlyB, 0, 6)).toBeCloseTo(7.319310954719036e-6, 12);
  });

  it('is a no-op when both tokens share decimals', () => {
    expect(humanPriceAInB({ timestamp: 1, reserve_a: 500000, reserve_b: 10000 }, 0, 0)).toBeCloseTo(0.02, 12);
  });

  it('returns NaN when nothing usable is present', () => {
    expect(humanPriceAInB({ timestamp: 1 }, 0, 6)).toBeNaN();
  });
});

describe('normalizePriceHistory', () => {
  it('orients as base-in-quote with a consistent reciprocal', () => {
    const [pt] = normalizePriceHistory([SNAP], XRGE_USDC);
    expect(pt.price_a_in_b).toBeCloseTo(7.3193e-6, 9);
    // Flipped view: ≈136,624 XRGE per qUSDC (the node's raw 0.1366 was wrong too).
    expect(pt.price_b_in_a).toBeCloseTo(41027086 / 300.29, 3);
  });

  it('inverts when the base asset is token_b', () => {
    // ATLAS-XRGE: ATLAS = a, XRGE = b, both 0 decimals → XRGE costs 50 ATLAS.
    const [pt] = normalizePriceHistory(
      [{ timestamp: 1, reserve_a: 500000, reserve_b: 10000 }],
      { baseIsA: false, decA: 0, decB: 0 },
    );
    expect(pt.price_a_in_b).toBeCloseTo(50, 9);
  });

  it('keeps percent change identical to the raw series (scale cancels)', () => {
    const later = { ...SNAP, timestamp: SNAP.timestamp + 1, reserve_a: 28970011, reserve_b: 190171340 };
    const pts = normalizePriceHistory([SNAP, later], XRGE_USDC);
    const human = pts[1].price_a_in_b / pts[0].price_a_in_b;
    const rawRatio = (190171340 / 28970011) / (300290000 / 41027086);
    expect(human).toBeCloseTo(rawRatio, 12);
  });

  it('drops junk and tolerates a non-array', () => {
    expect(normalizePriceHistory(null, XRGE_USDC)).toEqual([]);
    expect(normalizePriceHistory([{ timestamp: 1 }, null, SNAP], XRGE_USDC)).toHaveLength(1);
  });
});

describe('normalizePoolStats', () => {
  // Live `/pool/XRGE-qUSDC/stats` shape.
  const RAW = {
    success: true,
    stats: {
      pool_id: 'XRGE-qUSDC',
      total_swaps: 13,
      total_volume_a: 133700101,
      total_volume_b: 60351335,
      swap_count_24h: 13,
      volume_24h_a: 133700101,
      volume_24h_b: 60351335,
    },
  };

  it('unwraps `stats`, uses quote-side volume in human units, and derives TVL from reserves', () => {
    const s = normalizePoolStats(RAW, { reserve_a: 41027086, reserve_b: 300290000 }, XRGE_USDC);
    expect(s).toEqual({ trades_24h: 13, volume_24h: 60.351335, tvl: 600.58 });
  });

  it('uses the token_a side when the base is token_b', () => {
    const s = normalizePoolStats(
      { stats: { swap_count_24h: 2, volume_24h_a: 5_000_000, volume_24h_b: 9 } },
      { reserve_a: 1_000_000, reserve_b: 10 },
      { baseIsA: false, decA: 6, decB: 0 },
    );
    expect(s).toEqual({ trades_24h: 2, volume_24h: 5, tvl: 2 });
  });

  it('accepts the flat SDK-typed shape', () => {
    expect(normalizePoolStats({ volume_24h: 10, trades_24h: 3, tvl: 99 }, undefined, XRGE_USDC)).toEqual({
      trades_24h: 3,
      volume_24h: 10,
      tvl: 99,
    });
  });

  it('returns null when there is nothing to show', () => {
    expect(normalizePoolStats(null, undefined, XRGE_USDC)).toBeNull();
  });
});
