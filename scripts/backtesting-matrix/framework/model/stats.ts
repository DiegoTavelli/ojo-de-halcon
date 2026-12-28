/**
 * framework/model/stats.ts
 *
 * Helpers de estadística IS/OOS reutilizables para tests del modelo completo.
 * Reemplaza el código duplicado en h28-h32.
 */

import type { Mechanism } from './detector';

// ─── Trade record del modelo ──────────────────────────────────────────────────

export interface ModelTrade {
  ts:          number;
  sym:         string;
  dir:         'SHORT' | 'LONG';
  mechanism:   Mechanism;
  score:       number;
  capitalRatio: number;
  isOos:       boolean;
  win:         boolean;
  validated:   boolean;
}

// ─── Bucket básico ────────────────────────────────────────────────────────────

export interface Bucket {
  n:      number;
  wins:   number;
  isN:    number;
  isWins: number;
  oosN:   number;
  oosWins: number;
}

export function mkBucket(): Bucket {
  return { n: 0, wins: 0, isN: 0, isWins: 0, oosN: 0, oosWins: 0 };
}

export function addTrade(b: Bucket, t: { isOos: boolean; win: boolean }): void {
  b.n++;
  if (t.win) b.wins++;
  if (!t.isOos) { b.isN++;  if (t.win) b.isWins++; }
  else          { b.oosN++; if (t.win) b.oosWins++; }
}

export const pWr    = (b: Bucket) => b.n    > 0 ? b.wins    / b.n    * 100 : 0;
export const pIsWr  = (b: Bucket) => b.isN  > 0 ? b.isWins  / b.isN  * 100 : 0;
export const pOosWr = (b: Bucket) => b.oosN > 0 ? b.oosWins / b.oosN * 100 : 0;
export const pDelta = (b: Bucket) => pOosWr(b) - pIsWr(b);

export function pStab(b: Bucket): '✓' | '~' | '✗' | '—' {
  if (b.oosN < 3) return '—';
  const d = Math.abs(pDelta(b));
  return d < 5 ? '✓' : d < 10 ? '~' : '✗';
}

// ─── Print: fila de mecanismo ─────────────────────────────────────────────────

const HDR_MECH =
  ' Mecanismo │ Dir   │    N  │  WR%  │ IS WR% │ OOS WR% │ Stab │ ΔIS→OOS │ Validado';
const SEP_MECH = '─'.repeat(90);

export function printMechanismHeader(): void {
  console.log(HDR_MECH);
  console.log(SEP_MECH);
}

export function printMechanismRow(
  label: string,
  b: Bucket,
  validated: boolean,
): void {
  if (b.n === 0) {
    console.log(` ${label.padEnd(9)} │       │    0  │   —   │    —   │     —   │  —  │   —     │  —`);
    return;
  }
  const d = pDelta(b);
  console.log(
    ` ${label.padEnd(9)} │` +
    `       │ ${String(b.n).padStart(4)}  │ ${pWr(b).toFixed(1).padStart(5)} │` +
    ` ${pIsWr(b).toFixed(1).padStart(6)} │ ${pOosWr(b).toFixed(1).padStart(7)} │` +
    `  ${pStab(b)}  │ ${(d >= 0 ? '+' : '') + d.toFixed(1)}pp  │  ${validated ? '✓' : '⚠ NO VALIDADO'}`,
  );
}

// ─── Print: tabla por símbolo ─────────────────────────────────────────────────

const HDR_SYM =
  ' Símbolo          │ M1A.N │ M1A.OOS │ M1B.N │ M1B.OOS │ C.N │ C.OOS │ Total N │ Total OOS │ Stab';
const SEP_SYM = '─'.repeat(100);

export function printSymbolHeader(): void {
  console.log(HDR_SYM);
  console.log(SEP_SYM);
}

export function printSymbolRow(
  sym:    string,
  trades: ModelTrade[],
): void {
  const byCat = (m: Mechanism) => {
    const b = mkBucket();
    trades.filter(t => t.mechanism === m).forEach(t => addTrade(b, t));
    return b;
  };
  const bA = byCat('M1A');
  const bB = byCat('M1B');
  const bC = byCat('MEC_C');
  const bT = mkBucket();
  trades.forEach(t => addTrade(bT, t));

  const fmt = (b: Bucket) =>
    b.n === 0 ? '  — ' : `${String(b.n).padStart(4)} / ${pOosWr(b).toFixed(0).padStart(3)}%`;

  console.log(
    ` ${sym.padEnd(16)} │` +
    ` ${fmt(bA).padEnd(9)} │ ${fmt(bB).padEnd(9)} │ ${String(bC.n).padStart(3)} │` +
    ` ${bC.n > 0 ? pOosWr(bC).toFixed(0).padStart(3) + '%' : ' — '} │` +
    ` ${String(bT.n).padStart(7)} │ ${pOosWr(bT).toFixed(1).padStart(9)} │  ${pStab(bT)}`,
  );
}

export function printSymbolFooter(allTrades: ModelTrade[]): void {
  const bA = mkBucket(); allTrades.filter(t => t.mechanism === 'M1A').forEach(t => addTrade(bA, t));
  const bB = mkBucket(); allTrades.filter(t => t.mechanism === 'M1B').forEach(t => addTrade(bB, t));
  const bC = mkBucket(); allTrades.filter(t => t.mechanism === 'MEC_C').forEach(t => addTrade(bC, t));
  const bT = mkBucket(); allTrades.forEach(t => addTrade(bT, t));
  console.log(SEP_SYM);
  console.log(
    ` ${'TOTAL'.padEnd(16)} │` +
    ` ${String(bA.n).padStart(4)} / ${pOosWr(bA).toFixed(0).padStart(3)}% │` +
    ` ${String(bB.n).padStart(4)} / ${pOosWr(bB).toFixed(0).padStart(3)}% │ ${String(bC.n).padStart(3)} │` +
    ` ${bC.n > 0 ? pOosWr(bC).toFixed(0).padStart(3) + '%' : ' — '} │` +
    ` ${String(bT.n).padStart(7)} │ ${pOosWr(bT).toFixed(1).padStart(9)} │  ${pStab(bT)}`,
  );
}
