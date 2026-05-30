'use strict';
/**
 * apt-filter-matrix.cjs — Matriz de configs para calibrar apt.filter.ts
 *
 * Diferencias clave APT vs SUI (backtest 365d, 2026-05-29):
 *   SMC 4h SHORT: INVERTIDO (BULLISH→+1, como NEAR) — WR 65.9% vs 57.7%
 *   RSI 1h SHORT: 35-42 premium WR=80% | >58 débil WR=53.5%
 *   Mecha SHORT: 10-30% óptimo (77-78%) — no <10% como SUI
 *   ER 4h SHORT: trending (≥0.4) WR=81.4% — positivo en tendencia
 *   LONG RSI 1h: 42-58 óptimo | <35 veto (WR 40.6%)
 *   Mes destructor SHORT: Apr (42.1%), Oct (43.8%)
 *   Hora destructor SHORT: h17 (12.5%), h09 (37.5%), h23 (37.5%)
 */

const fs = require('fs');
const trades = JSON.parse(
  fs.readFileSync('d:/PROGRAMACION/binance bot/binance-front/public/pilar2/colibri-smcbb-APTUSDT-trades.json', 'utf8')
).trades;

function evalConfig(cfg, threshold) {
  const result = [];
  for (const t of trades) {
    let adj = 0;
    let veto = false;

    // SMC 4h
    if (cfg.smc === 'inverted') {
      // APT SHORT: BULLISH +1 (como NEAR) | LONG: BEARISH +1
      if (t.direction === 'SHORT') {
        if (t.smc4hBias === 'BULLISH')      { adj += 1; }
        else if (t.smc4hBias === 'BEARISH') { adj -= 1; }
      } else {
        if (t.smc4hBias === 'BEARISH')      { adj += 1; }
        else if (t.smc4hBias === 'BULLISH') { adj -= 1; }
      }
    }
    if (cfg.smc === 'standard') {
      if (t.direction === 'SHORT') {
        if (t.smc4hBias === 'BEARISH')      { adj += 1; }
        else if (t.smc4hBias === 'BULLISH') { adj -= 1; }
      } else {
        if (t.smc4hBias === 'BULLISH')      { adj += 1; }
        else if (t.smc4hBias === 'BEARISH') { adj -= 1; }
      }
    }

    // Hora UTC
    if (cfg.hourVeto) {
      const badShort = [17, 9, 23];           // WR 12-38%
      const badLong  = [1, 4, 22];            // WR 0-40% (n pequeño pero claro)
      if (t.direction === 'SHORT' && badShort.includes(t.hourUTC)) veto = true;
      if (t.direction === 'LONG'  && badLong.includes(t.hourUTC))  veto = true;
    }
    if (cfg.hourBonus) {
      const goldShort = [11, 16, 3, 4, 21];  // WR 72-92%
      const goldLong  = [0, 15, 5, 10, 18];  // WR 75-100%
      if (t.direction === 'SHORT' && goldShort.includes(t.hourUTC)) { adj += 1; }
      if (t.direction === 'LONG'  && goldLong.includes(t.hourUTC))  { adj += 1; }
    }

    // Mes
    if (cfg.monthVeto) {
      if (t.direction === 'SHORT' && (t.monthUTC === 4 || t.monthUTC === 10)) {
        adj -= 1;  // Apr WR=42.1%, Oct WR=43.8% — penalizar, no veto duro (n pequeño)
      }
      if (t.direction === 'LONG' && t.monthUTC === 8) {
        adj -= 1;  // Aug LONG WR=36.4% (n=11)
      }
    }

    // Mecha — APT: 10-30% óptimo para SHORT
    if (cfg.mechaScore) {
      if (t.direction === 'SHORT') {
        if (t.mechaPct >= 10 && t.mechaPct < 30)  { adj += 2; }  // 77-78% WR
        else if (t.mechaPct < 10)                  { adj += 1; }  // 71.4% WR
        else if (t.mechaPct >= 50)                 { adj -= 2; }  // 43.7% WR
      } else {
        if (t.mechaPct >= 10 && t.mechaPct < 20)  { adj += 2; }  // 80% WR
        else if (t.mechaPct < 10)                  { adj += 1; }  // 64.3%
        else if (t.mechaPct >= 50)                 { adj -= 1; }  // 55% — no es veto duro
      }
    }
    if (cfg.mechaGate) {
      if (t.mechaPct >= 50) veto = true;  // 43.7% SHORT — bajo el 50%
    }

    // RSI 15m
    if (cfg.rsiZone) {
      if (t.direction === 'SHORT') {
        if (t.rsi15m >= 40 && t.rsi15m < 50)       { adj += 2; }  // 79.2%
        else if (t.rsi15m >= 50 && t.rsi15m < 70)  { adj += 1; }  // 58-63% — igual positivo
        else if (t.rsi15m >= 70)                    { adj -= 2; }  // 38.1% — veto/fuerte penalidad
      } else {
        if (t.rsi15m >= 40 && t.rsi15m < 60)       { adj += 2; }  // 62-75%
        else if (t.rsi15m >= 30 && t.rsi15m < 40)  { adj += 0; }  // 53.5% — neutral
        else if (t.rsi15m < 30)                     { adj += 1; }  // 70% oversold
      }
    }

    // RSI 1h — APT tiene bucket premium muy específico
    if (cfg.rsi1hScore) {
      if (t.direction === 'SHORT') {
        if (t.rsi1h >= 35 && t.rsi1h < 42)       { adj += 2; }  // 80.0% WR (n=30)
        else if (t.rsi1h >= 50 && t.rsi1h < 58)  { adj += 1; }  // 64.1% WR
        else if (t.rsi1h >= 58)                   { adj -= 1; }  // 53.5% WR
        else if (t.rsi1h < 35)                    { adj -= 1; }  // 53.8% WR
      } else {
        if (t.rsi1h >= 42 && t.rsi1h < 58)       { adj += 2; }  // 71-78% WR
        else if (t.rsi1h < 35)                    { adj -= 2; }  // 40.6% WR — penalizar fuerte
      }
    }

    // ER 4h — APT SHORT mejora en tendencia
    if (cfg.erBonus) {
      if (t.direction === 'SHORT' && t.er4h >= 0.4) { adj += 1; }  // trending WR=81.4%
    }

    // Vol
    if (cfg.volScore) {
      if (t.direction === 'SHORT') {
        if (t.volRatio >= 1.0 && t.volRatio < 1.5) { adj += 1; }  // 63.7% — mejor zona
        else if (t.volRatio < 0.5)                   { adj -= 1; }  // 55.6% — débil
      } else {
        if (t.volRatio >= 1.0 && t.volRatio < 2.0)  { adj += 1; }  // 65-67% óptimo LONG
        else if (t.volRatio < 0.5)                   { adj -= 1; }  // 50% — débil
      }
    }

    const scoreEff = t.score + adj;
    if (!veto && scoreEff >= threshold) {
      result.push({ ...t, scoreEff, adj });
    }
  }

  const n  = result.length;
  const w  = result.filter(t => t.win).length;
  const pnl = result.reduce((s, t) => s + t.pnl, 0);
  const nS = result.filter(t => t.direction === 'SHORT').length;
  const nL = result.filter(t => t.direction === 'LONG').length;
  const wS = result.filter(t => t.direction === 'SHORT' && t.win).length;
  const wL = result.filter(t => t.direction === 'LONG'  && t.win).length;
  return {
    n,
    wr:  n  ? (w  / n  * 100).toFixed(1) : '--',
    pnl: pnl.toFixed(0),
    nS, wrS: nS ? (wS / nS * 100).toFixed(1) : '--',
    nL, wrL: nL ? (wL / nL * 100).toFixed(1) : '--',
    perMonth: (n / 12).toFixed(1),
  };
}

const matrix = [
  { name: '00 baseline (raw)',                cfg: {},                                                                                          thr: 6 },
  { name: '01 smc_inverted only',             cfg: { smc: 'inverted' },                                                                         thr: 6 },
  { name: '02 smc_standard only',             cfg: { smc: 'standard' },                                                                         thr: 6 },
  { name: '03 hour_veto only',                cfg: { hourVeto: true },                                                                           thr: 6 },
  { name: '04 mecha_gate only',               cfg: { mechaGate: true },                                                                          thr: 6 },
  { name: '05 mecha_score thr7',              cfg: { mechaScore: true },                                                                          thr: 7 },
  { name: '06 rsi15_zone thr7',               cfg: { rsiZone: true },                                                                             thr: 7 },
  { name: '07 rsi1h_score thr7',              cfg: { rsi1hScore: true },                                                                          thr: 7 },
  { name: '08 smc_inv+mecha+hour',            cfg: { smc: 'inverted', mechaScore: true, hourVeto: true },                                        thr: 7 },
  { name: '09 smc_inv+rsi1h+hour',            cfg: { smc: 'inverted', rsi1hScore: true, hourVeto: true },                                        thr: 7 },
  { name: '10 smc_inv+mecha+rsi1h thr8',      cfg: { smc: 'inverted', mechaScore: true, rsi1hScore: true },                                     thr: 8 },
  { name: '11 full_combo thr8',               cfg: { smc: 'inverted', mechaScore: true, rsiZone: true, rsi1hScore: true, hourVeto: true, monthVeto: true, volScore: true }, thr: 8 },
  { name: '12 full_combo thr9',               cfg: { smc: 'inverted', mechaScore: true, rsiZone: true, rsi1hScore: true, hourVeto: true, monthVeto: true, volScore: true }, thr: 9 },
  { name: '13 smc_inv+mecha+rsi1h+er thr8',   cfg: { smc: 'inverted', mechaScore: true, rsi1hScore: true, erBonus: true },                      thr: 8 },
  { name: '14 quality thr8 noER',             cfg: { smc: 'inverted', mechaScore: true, rsi1hScore: true, hourVeto: true, monthVeto: true },     thr: 8 },
  { name: '15 quality thr9 noER',             cfg: { smc: 'inverted', mechaScore: true, rsi1hScore: true, hourVeto: true, monthVeto: true },     thr: 9 },
];

const W = 38;
console.log('\n' + '='.repeat(98));
console.log(' MATRIZ DE FILTROS — APTUSDT 365d  ($300 x 10x, TP=1%, SL=1%)');
console.log(' SMC INVERTIDO para SHORT (BULLISH+1 como NEAR) | RSI1h 35-42 premium');
console.log('='.repeat(98));
console.log(' Config'.padEnd(W) + 'Thr' + '  N/yr'.padStart(7) + '  /mes'.padStart(6) + '  WR%'.padStart(6) + '  PnL$'.padStart(8) + '  wrS%'.padStart(7) + '  wrL%'.padStart(7));
console.log('-'.repeat(98));

matrix.forEach(({ name, cfg, thr }) => {
  const r = evalConfig(cfg, thr);
  console.log(
    (' ' + name).padEnd(W) +
    String(thr).padStart(3) +
    String(r.n).padStart(7) +
    String(r.perMonth).padStart(6) +
    (r.wr + '%').padStart(6) +
    ('$' + r.pnl).padStart(8) +
    (r.wrS + '%').padStart(7) +
    (r.wrL + '%').padStart(7)
  );
});
console.log('='.repeat(98));
console.log('\nFunding +1 en prod → threshold efectivo puede bajar 1 punto');
