/**
 * framework/engine/stats.ts
 *
 * Análisis estadístico: WR por bucket, correlación, ranking, onion.
 */

import type { SignalFeatures } from './feature-extractor';

// ─── Tipos ────────────────────────────────────────────────────────────────────

export interface ResolvedTrade {
  ts:       number;
  dir:      'SHORT' | 'LONG';
  result:   'TP' | 'SL';       // solo trades resueltos
  bars:     number;
  features: SignalFeatures;
}

export interface BucketDef {
  edges:  number[];   // límites superiores, último = Infinity
  labels: string[];
}

export type BucketMap = Record<string, BucketDef>;

export interface BucketRow {
  label:   string;
  n:       number;
  wr:      string;   // "85.3" o "—"
  avgBars: string;
}

// ─── Helpers de bucket ────────────────────────────────────────────────────────

export function bucketIndex(value: number, edges: number[]): number {
  for (let i = 0; i < edges.length; i++) if (value < edges[i]) return i;
  return edges.length;
}

export function analyzeBuckets(
  trades:      ResolvedTrade[],
  featureKey:  keyof SignalFeatures,
  def:         BucketDef,
): BucketRow[] {
  const bins = def.labels.map((l) => ({ label: l, wins: 0, total: 0, sumBars: 0 }));
  for (const t of trades) {
    const v = t.features[featureKey];
    if (v === null || v === undefined || typeof v === 'boolean') continue;
    const b = bucketIndex(v as number, def.edges);
    if (b >= bins.length) continue;
    bins[b].total++;
    if (t.result === 'TP') bins[b].wins++;
    bins[b].sumBars += t.bars;
  }
  return bins.map((b) => ({
    label:   b.label,
    n:       b.total,
    wr:      b.total > 0 ? (b.wins / b.total * 100).toFixed(1) : '—',
    avgBars: b.total > 0 ? (b.sumBars / b.total).toFixed(0) : '—',
  }));
}

// ─── Correlación point-biserial simplificada ──────────────────────────────────

export function correlation(trades: ResolvedTrade[], featureKey: keyof SignalFeatures): number | null {
  const pairs = trades
    .filter((t) => {
      const v = t.features[featureKey];
      return v !== null && v !== undefined && typeof v !== 'boolean';
    })
    .map((t) => ({ x: t.features[featureKey] as number, y: t.result === 'TP' ? 1 : 0 }));
  if (pairs.length < 10) return null;
  const n = pairs.length;
  const mx = pairs.reduce((s, p) => s + p.x, 0) / n;
  const my = pairs.reduce((s, p) => s + p.y, 0) / n;
  const cov = pairs.reduce((s, p) => s + (p.x - mx) * (p.y - my), 0) / n;
  const sx  = Math.sqrt(pairs.reduce((s, p) => s + (p.x - mx) ** 2, 0) / n);
  const sy  = Math.sqrt(pairs.reduce((s, p) => s + (p.y - my) ** 2, 0) / n);
  if (sx === 0 || sy === 0) return 0;
  return cov / (sx * sy);
}

// ─── Print helpers ────────────────────────────────────────────────────────────

export function printBucketTable(rows: BucketRow[], minN = 5): void {
  const useful = rows.filter((r) => r.n >= minN);
  if (!useful.length) { console.log('  (sin datos suficientes)'); return; }
  const maxWR = Math.max(...useful.map((r) => parseFloat(r.wr) || 0));
  for (const r of rows) {
    const bar  = r.n >= minN ? '█'.repeat(Math.round((parseFloat(r.wr) || 0) / 5)) : '';
    const star = r.n >= minN && parseFloat(r.wr) === maxWR ? ' ◄ MAX' : '';
    const dim  = r.n < minN ? '  (n<5)' : '';
    console.log(
      `  ${r.label.padEnd(14)} N=${String(r.n).padStart(4)}  WR=${String(r.wr).padStart(5)}%  bars≈${String(r.avgBars).padStart(3)}  ${bar}${star}${dim}`,
    );
  }
}

export function sep(char = '─', n = 76): string { return char.repeat(n); }

// ─── Onion: sub-análisis dentro de un bucket ─────────────────────────────────

export function onionSubset(
  trades:     ResolvedTrade[],
  key1:       keyof SignalFeatures,
  bucket1Label: string,
  def1:       BucketDef,
): ResolvedTrade[] {
  return trades.filter((t) => {
    const v = t.features[key1];
    if (v === null || v === undefined || typeof v === 'boolean') return false;
    const idx = bucketIndex(v as number, def1.edges);
    return def1.labels[idx] === bucket1Label;
  });
}
