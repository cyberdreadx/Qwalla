import { Fragment, useMemo, useState } from 'react';
import { LayoutChangeEvent, Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Defs, LinearGradient, Line, Path, Rect, Stop } from 'react-native-svg';

import { colors, radius, spacing } from '@/constants/theme';

export type PricePoint = { timestamp: number; price_a_in_b?: number; price_b_in_a?: number };

export type PoolStatsLike = {
  volume_24h?: number;
  trades_24h?: number;
  tvl?: number;
} | null;

type Props = {
  points: PricePoint[];
  /** Base asset the chart tracks (default XRGE). */
  baseSymbol?: string;
  /** Quote asset XRGE is priced in (e.g. qUSDC). */
  quoteSymbol?: string;
  /** The quote is a USD stablecoin: label it "USD" and show $ on prices, TVL and volume. */
  quoteIsUsd?: boolean;
  height?: number;
  /**
   * True when XRGE is the pool's token_b — so "base priced in quote" reads
   * price_b_in_a. The in-chart ⇄ toggle flips this to show quote/base.
   */
  invert?: boolean;
  stats?: PoolStatsLike;
};

const TIMEFRAMES: { key: string; ms: number }[] = [
  { key: '1H', ms: 3_600_000 },
  { key: '1D', ms: 86_400_000 },
  { key: '1W', ms: 7 * 86_400_000 },
  { key: 'ALL', ms: Number.POSITIVE_INFINITY },
];

const MAX_CANDLES = 36;

/** Snapshots store seconds or ms; normalise everything to ms. */
function toMs(ts: number): number {
  if (!Number.isFinite(ts)) return 0;
  return ts < 1e12 ? ts * 1000 : ts;
}

/** Format a pool price sanely across the huge range this token trades in. */
function fmtPrice(v: number): string {
  if (!Number.isFinite(v)) return '—';
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1000) return v.toLocaleString(undefined, { maximumFractionDigits: 0 });
  if (a >= 1) return v.toFixed(3);
  if (a >= 0.01) return v.toFixed(4);
  // Tiny prices (XRGE ≈ $0.0000073): three significant digits in plain decimal
  // notation — toPrecision() switches to "7.3e-7" below 1e-6.
  const digits = Math.min(20, Math.ceil(-Math.log10(a)) + 2);
  return v.toFixed(digits);
}

/** Compact K/M/B for volume + TVL. */
function fmtCompact(v: number | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  if (a >= 1e9) return (v / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return (v / 1e6).toFixed(2) + 'M';
  if (a >= 1e3) return (v / 1e3).toFixed(1) + 'K';
  return v.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

/** Pick a price for a point in the requested direction, falling back to the reciprocal. */
function priceOf(p: PricePoint, wantInvert: boolean): number {
  const a = p.price_a_in_b;
  const b = p.price_b_in_a;
  if (!wantInvert) {
    if (Number.isFinite(a) && (a as number) > 0) return a as number;
    if (Number.isFinite(b) && (b as number) > 0) return 1 / (b as number);
    return NaN;
  }
  if (Number.isFinite(b) && (b as number) > 0) return b as number;
  if (Number.isFinite(a) && (a as number) > 0) return 1 / (a as number);
  return NaN;
}

type Candle = { o: number; h: number; l: number; c: number };

/** Bucket a time-ordered series into at most MAX_CANDLES OHLC candles. Empty
 *  buckets are dropped and candles are drawn evenly by order, so sparse / low
 *  liquidity history still reads as a filled chart rather than blank gaps. */
function toCandles(series: { t: number; p: number }[]): Candle[] {
  if (series.length === 0) return [];
  if (series.length === 1) {
    const p = series[0].p;
    return [{ o: p, h: p, l: p, c: p }];
  }
  const minT = series[0].t;
  const maxT = series[series.length - 1].t;
  const span = maxT - minT;
  if (span <= 0) {
    const ps = series.map((s) => s.p);
    return [{ o: ps[0], h: Math.max(...ps), l: Math.min(...ps), c: ps[ps.length - 1] }];
  }
  const bucketMs = span / MAX_CANDLES;
  const buckets = new Map<number, { t: number; p: number }[]>();
  for (const s of series) {
    const idx = Math.min(MAX_CANDLES - 1, Math.floor((s.t - minT) / bucketMs));
    const arr = buckets.get(idx);
    if (arr) arr.push(s);
    else buckets.set(idx, [s]);
  }
  return [...buckets.keys()]
    .sort((a, b) => a - b)
    .map((k) => {
      const pts = buckets.get(k)!;
      const ps = pts.map((x) => x.p);
      return { o: ps[0], h: Math.max(...ps), l: Math.min(...ps), c: ps[ps.length - 1] };
    });
}

/** Catmull-Rom → cubic-bezier so the fallback line is smooth, not jagged. */
function smoothPath(pts: { x: number; y: number }[]): string {
  if (pts.length < 2) return '';
  let d = `M ${pts[0].x},${pts[0].y}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] ?? p2;
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x.toFixed(2)},${cp1y.toFixed(2)} ${cp2x.toFixed(2)},${cp2y.toFixed(2)} ${p2.x.toFixed(2)},${p2.y.toFixed(2)}`;
  }
  return d;
}

export function PriceChart({
  points,
  baseSymbol = 'XRGE',
  quoteSymbol,
  quoteIsUsd = false,
  height = 170,
  invert = false,
  stats = null,
}: Props) {
  const [w, setW] = useState(0);
  const [tf, setTf] = useState('ALL');
  // false: base priced in quote (XRGE/qUSDC). true: quote priced in base (qUSDC/XRGE).
  const [flip, setFlip] = useState(false);

  const onLayout = (e: LayoutChangeEvent) => {
    const next = e.nativeEvent.layout.width;
    if (Math.abs(next - w) > 1) setW(next);
  };

  // Effective direction: the pool's base-in-quote field, flipped by the toggle.
  const effInvert = flip ? !invert : invert;

  const quote = quoteIsUsd ? 'USD' : quoteSymbol || 'quote';
  const label = flip ? `${quote} / ${baseSymbol}` : `${baseSymbol} / ${quote}`;
  // "$" only when the number IS dollars: XRGE priced in USD, not XRGE-per-dollar.
  const pfx = quoteIsUsd && !flip ? '$' : '';
  const usd = quoteIsUsd ? '$' : '';

  // Full time-ordered, direction-resolved series.
  const allSeries = useMemo(() => {
    return points
      .map((p) => ({ t: toMs(p.timestamp), p: priceOf(p, effInvert) }))
      .filter((s) => s.t > 0 && Number.isFinite(s.p) && s.p > 0)
      .sort((a, b) => a.t - b.t);
  }, [points, effInvert]);

  // Apply the selected timeframe window.
  const series = useMemo(() => {
    if (allSeries.length === 0) return allSeries;
    const win = TIMEFRAMES.find((f) => f.key === tf)?.ms ?? Number.POSITIVE_INFINITY;
    if (!Number.isFinite(win)) return allSeries;
    const cutoff = allSeries[allSeries.length - 1].t - win;
    const windowed = allSeries.filter((s) => s.t >= cutoff);
    // Never show a single lonely point for a short window — fall back to ALL.
    return windowed.length >= 2 ? windowed : allSeries;
  }, [allSeries, tf]);

  const candles = useMemo(() => toCandles(series), [series]);

  const stat = useMemo(() => {
    if (candles.length < 1) return null;
    const first = candles[0].o;
    const last = candles[candles.length - 1].c;
    const lows = candles.map((c) => c.l);
    const highs = candles.map((c) => c.h);
    const minV = Math.min(...lows);
    const maxV = Math.max(...highs);
    const changePct = first > 0 ? ((last - first) / first) * 100 : 0;
    return { first, last, minV, maxV, changePct, up: last >= first };
  }, [candles]);

  const geom = useMemo(() => {
    if (!stat || w <= 0) return null;
    const padX = 6;
    const padTop = 10;
    const padBottom = 8;
    const plotW = Math.max(w - padX * 2, 1);
    const plotH = Math.max(height - padTop - padBottom, 1);
    const lo = stat.minV;
    const hi = stat.maxV;
    const span = hi - lo || Math.abs(hi) || 1;
    // 0.09 headroom top + bottom.
    const yOf = (v: number) => padTop + (1 - (v - lo) / span) * plotH * 0.82 + plotH * 0.09;
    const grid = [1, 2].map((i) => padTop + (plotH / 3) * i);

    const n = candles.length;
    const slot = plotW / Math.max(n, 1);
    const bodyW = Math.max(Math.min(slot * 0.62, 14), 2);
    const bars = candles.map((c, i) => {
      const cx = padX + slot * (i + 0.5);
      const up = c.c >= c.o;
      const yOpen = yOf(c.o);
      const yClose = yOf(c.c);
      const yTop = Math.min(yOpen, yClose);
      const bodyH = Math.max(Math.abs(yClose - yOpen), 1.5);
      return {
        cx,
        up,
        x: cx - bodyW / 2,
        yTop,
        bodyH,
        yHigh: yOf(c.h),
        yLow: yOf(c.l),
      };
    });

    // Smooth-line fallback geometry (used when candles are too few).
    const linePts = candles.map((c, i) => ({ x: padX + slot * (i + 0.5), y: yOf(c.c) }));
    const line = smoothPath(linePts);
    const lastPt = linePts[linePts.length - 1];
    const area = line ? `${line} L ${lastPt.x.toFixed(2)},${height} L ${linePts[0].x.toFixed(2)},${height} Z` : '';

    return { grid, bars, bodyW, padX, plotW, line, area, lastPt };
  }, [stat, candles, w, height]);

  const trend = stat?.up ? colors.accent : colors.error;
  const useCandles = candles.length >= 3;

  return (
    <View style={styles.wrap} onLayout={onLayout}>
      <View style={styles.header}>
        <Pressable style={styles.labelBtn} onPress={() => setFlip((f) => !f)} hitSlop={8}>
          <Text style={styles.label}>{label}</Text>
          <Text style={styles.flip}>⇄</Text>
        </Pressable>
        {stat ? (
          <View style={[styles.badge, { backgroundColor: trend + '1F', borderColor: trend + '55' }]}>
            <Text style={[styles.badgeText, { color: trend }]}>
              {stat.up ? '▲' : '▼'} {Math.abs(stat.changePct).toFixed(2)}%
            </Text>
          </View>
        ) : null}
      </View>

      {stat ? <Text style={styles.price}>{pfx}{fmtPrice(stat.last)}</Text> : null}

      {!stat ? (
        <View style={styles.fallback}>
          <Text style={styles.fallbackTitle}>No chart yet</Text>
          <Text style={styles.muted}>Swap activity will populate this chart.</Text>
        </View>
      ) : (
        <View style={{ height }}>
          {geom ? (
            <Svg width={w} height={height}>
              <Defs>
                <LinearGradient id="priceFill" x1="0" y1="0" x2="0" y2="1">
                  <Stop offset="0" stopColor={trend} stopOpacity={0.28} />
                  <Stop offset="1" stopColor={trend} stopOpacity={0} />
                </LinearGradient>
              </Defs>
              {geom.grid.map((gy, i) => (
                <Path key={i} d={`M ${geom.padX},${gy} L ${geom.padX + geom.plotW},${gy}`} stroke={colors.border} strokeWidth={1} />
              ))}
              {useCandles
                ? geom.bars.map((b, i) => {
                    const col = b.up ? colors.accent : colors.error;
                    return (
                      <Fragment key={i}>
                        <Line x1={b.cx} y1={b.yHigh} x2={b.cx} y2={b.yLow} stroke={col} strokeWidth={1.25} />
                        <Rect x={b.x} y={b.yTop} width={geom.bodyW} height={b.bodyH} rx={1} fill={col} />
                      </Fragment>
                    );
                  })
                : (
                  <>
                    <Path d={geom.area} fill="url(#priceFill)" />
                    <Path d={geom.line} fill="none" stroke={trend} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />
                    {geom.lastPt ? (
                      <>
                        <Circle cx={geom.lastPt.x} cy={geom.lastPt.y} r={7} fill={trend} opacity={0.18} />
                        <Circle cx={geom.lastPt.x} cy={geom.lastPt.y} r={3.5} fill={trend} />
                        <Circle cx={geom.lastPt.x} cy={geom.lastPt.y} r={3.5} fill="none" stroke={colors.bg} strokeWidth={1.5} />
                      </>
                    ) : null}
                  </>
                )}
            </Svg>
          ) : null}
        </View>
      )}

      <View style={styles.tfRow}>
        {TIMEFRAMES.map((f) => {
          const active = f.key === tf;
          return (
            <Pressable
              key={f.key}
              style={[styles.tfBtn, active && styles.tfBtnActive]}
              onPress={() => setTf(f.key)}
              hitSlop={6}>
              <Text style={[styles.tfText, active && styles.tfTextActive]}>{f.key}</Text>
            </Pressable>
          );
        })}
      </View>

      <View style={styles.row}>
        <View style={styles.stat}>
          <Text style={styles.statLabel}>Low</Text>
          <Text style={styles.statValue}>{stat ? pfx + fmtPrice(stat.minV) : '—'}</Text>
        </View>
        <View style={styles.stat}>
          <Text style={styles.statLabel}>High</Text>
          <Text style={styles.statValue}>{stat ? pfx + fmtPrice(stat.maxV) : '—'}</Text>
        </View>
      </View>

      {stats ? (
        <View style={styles.row}>
          <View style={styles.stat}>
            <Text style={styles.statLabel}>TVL</Text>
            <Text style={styles.statValue}>{stats.tvl != null ? usd + fmtCompact(stats.tvl) : '—'}</Text>
          </View>
          <View style={styles.stat}>
            <Text style={styles.statLabel}>Vol 24h</Text>
            <Text style={styles.statValue}>{stats.volume_24h != null ? usd + fmtCompact(stats.volume_24h) : '—'}</Text>
          </View>
          <View style={styles.stat}>
            <Text style={styles.statLabel}>Trades 24h</Text>
            <Text style={styles.statValue}>{stats.trades_24h != null ? fmtCompact(stats.trades_24h) : '—'}</Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginVertical: spacing.xs },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 2,
  },
  labelBtn: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  label: { color: colors.textSecondary, fontSize: 12, fontWeight: '600', letterSpacing: 0.3 },
  flip: { color: colors.accent, fontSize: 14, fontWeight: '800' },
  price: { color: colors.text, fontSize: 22, fontWeight: '800', marginBottom: spacing.sm },
  badge: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  badgeText: { fontSize: 13, fontWeight: '800' },
  tfRow: { flexDirection: 'row', gap: 6, marginTop: spacing.sm },
  tfBtn: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 6,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.bg,
  },
  tfBtnActive: { backgroundColor: colors.accent + '22', borderColor: colors.accent + '88' },
  tfText: { color: colors.textSecondary, fontSize: 12, fontWeight: '700' },
  tfTextActive: { color: colors.accent },
  row: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  stat: {
    flex: 1,
    backgroundColor: colors.bg,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  statLabel: { color: colors.textTertiary, fontSize: 11, fontWeight: '600' },
  statValue: { color: colors.text, fontSize: 14, fontWeight: '700', marginTop: 1 },
  muted: { color: colors.textSecondary, fontSize: 12, textAlign: 'center', lineHeight: 18 },
  fallback: { paddingVertical: spacing.lg, alignItems: 'center', gap: spacing.xs },
  fallbackTitle: { color: colors.text, fontWeight: '700', fontSize: 14 },
});
