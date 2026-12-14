/**
 * Turns the node's raw DEX price snapshots and pool stats into human-unit values
 * for the wallet's price chart.
 *
 * The node reports `price_a_in_b = reserve_b / reserve_a` in RAW BASE UNITS. When
 * the two tokens have different decimals that ratio is off by 10^(decA − decB):
 * on XRGE-qUSDC (XRGE = 0 decimals, qUSDC = 6) it reads 7.32 when the real price
 * is 0.00000732 qUSDC per XRGE. Everything here converts to human units first,
 * using the token decimals from /api/tokens (never a guessed 18).
 */

export type RawPriceSnapshot = {
  timestamp: number;
  reserve_a?: number;
  reserve_b?: number;
  price_a_in_b?: number;
  price_b_in_a?: number;
};

/** A chart point: `price_a_in_b` is ALWAYS the base asset priced in the quote, in human units. */
export type HumanPricePoint = { timestamp: number; price_a_in_b: number; price_b_in_a: number };

export type PoolSide = {
  /** True when the base asset (XRGE) is the pool's token_a. */
  baseIsA: boolean;
  /** Decimals of the pool's token_a and token_b. */
  decA: number;
  decB: number;
};

const pos = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

/** Human-unit price of token_a in token_b for one snapshot, or NaN if it can't be derived. */
export function humanPriceAInB(p: RawPriceSnapshot, decA: number, decB: number): number {
  // Reserves are the source of truth; the price fields are derived from them.
  if (pos(p.reserve_a) && pos(p.reserve_b)) {
    return p.reserve_b / 10 ** decB / (p.reserve_a / 10 ** decA);
  }
  const scale = 10 ** (decA - decB);
  if (pos(p.price_a_in_b)) return p.price_a_in_b * scale;
  if (pos(p.price_b_in_a)) return 1 / (p.price_b_in_a / scale);
  return NaN;
}

/** Raw node snapshots → human-unit points oriented as base-in-quote. Unusable snapshots are dropped. */
export function normalizePriceHistory(raw: unknown, side: PoolSide): HumanPricePoint[] {
  if (!Array.isArray(raw)) return [];
  const out: HumanPricePoint[] = [];
  for (const p of raw as RawPriceSnapshot[]) {
    if (!p || typeof p.timestamp !== 'number') continue;
    const aInB = humanPriceAInB(p, side.decA, side.decB);
    if (!pos(aInB)) continue;
    const baseInQuote = side.baseIsA ? aInB : 1 / aInB;
    out.push({ timestamp: p.timestamp, price_a_in_b: baseInQuote, price_b_in_a: 1 / baseInQuote });
  }
  return out;
}

export type HumanPoolStats = { volume_24h?: number; trades_24h?: number; tvl?: number };

/**
 * The node's `/pool/:id/stats` → { volume_24h, trades_24h, tvl } in quote-token human units.
 * The node nests the figures under `stats` and reports volume per side in raw units
 * (`volume_24h_a` / `volume_24h_b`) with no TVL, so: volume is the quote side's
 * volume, and TVL is twice the quote reserve (a constant-product pool holds equal
 * value on both sides).
 */
export function normalizePoolStats(
  raw: unknown,
  pool: { reserve_a?: number; reserve_b?: number } | undefined,
  side: PoolSide,
): HumanPoolStats | null {
  const r = (raw ?? {}) as Record<string, unknown>;
  const s = ((r.stats && typeof r.stats === 'object' ? r.stats : r) ?? {}) as Record<string, unknown>;
  const decQuote = side.baseIsA ? side.decB : side.decA;

  const out: HumanPoolStats = {};

  const trades = s.swap_count_24h ?? s.trades_24h;
  if (typeof trades === 'number' && Number.isFinite(trades)) out.trades_24h = trades;

  const volQuoteRaw = side.baseIsA ? s.volume_24h_b : s.volume_24h_a;
  if (typeof volQuoteRaw === 'number' && Number.isFinite(volQuoteRaw)) {
    out.volume_24h = volQuoteRaw / 10 ** decQuote;
  } else if (typeof s.volume_24h === 'number' && Number.isFinite(s.volume_24h)) {
    out.volume_24h = s.volume_24h;
  }

  const quoteReserve = side.baseIsA ? pool?.reserve_b : pool?.reserve_a;
  if (pos(quoteReserve)) {
    out.tvl = (2 * quoteReserve) / 10 ** decQuote;
  } else if (typeof s.tvl === 'number' && Number.isFinite(s.tvl)) {
    out.tvl = s.tvl;
  }

  return Object.keys(out).length ? out : null;
}
