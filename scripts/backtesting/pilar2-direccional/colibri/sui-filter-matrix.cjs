'use strict';
const fs = require('fs');
const trades = JSON.parse(fs.readFileSync('d:/PROGRAMACION/binance bot/binance-front/public/pilar2/colibri-smcbb-SUIUSDT-trades.json', 'utf8')).trades;

function evalConfig(cfg, threshold) {
  const result = [];
  for (const t of trades) {
    let adj = 0;
    let veto = false;

    // SMC 4h
    if (cfg.smc === 'standard') {
      if (t.direction === 'SHORT') {
        if (t.smc4hBias === 'BEARISH')       adj += 1;
        else if (t.smc4hBias === 'BULLISH')  adj -= 1;
      } else {
        if (t.smc4hBias === 'BULLISH')       adj += 1;
        else if (t.smc4hBias === 'BEARISH')  adj -= 1;
      }
    }
    if (cfg.smc === 'inverted') {
      if (t.direction === 'SHORT') {
        if (t.smc4hBias === 'BULLISH')       adj += 1;
        else if (t.smc4hBias === 'BEARISH')  adj -= 1;
      } else {
        if (t.smc4hBias === 'BEARISH')       adj += 1;
        else if (t.smc4hBias === 'BULLISH')  adj -= 1;
      }
    }

    // Hora UTC
    if (cfg.hourVeto) {
      const badShort = [4, 17, 19, 22];
      const badLong  = [0, 1, 4, 17, 19, 22];
      if (t.direction === 'SHORT' && badShort.includes(t.hourUTC)) veto = true;
      if (t.direction === 'LONG'  && badLong.includes(t.hourUTC))  veto = true;
    }

    // Mes
    if (cfg.monthVeto) {
      if (t.direction === 'SHORT' && t.monthUTC === 7)   veto = true;   // Jul: WR 35%
      if (t.direction === 'LONG'  && t.monthUTC === 5)   veto = true;   // May: WR 36%
      if (t.direction === 'SHORT' && t.monthUTC === 10)  adj -= 1;      // Oct: WR 45%
    }
    if (cfg.nearMonthVeto) {
      if (t.direction === 'SHORT' && (t.monthUTC === 8 || t.monthUTC === 12)) veto = true;
    }

    // Mecha
    if (cfg.mechaGate) {
      if (t.mechaPct >= 50) veto = true;
    }
    if (cfg.mechaScore) {
      if (t.direction === 'SHORT') {
        if (t.mechaPct < 20)       adj += 2;
        else if (t.mechaPct < 30)  adj += 1;
        else if (t.mechaPct >= 50) adj -= 2;
      } else {
        if (t.mechaPct < 30)       adj += 1;
        else if (t.mechaPct >= 50) adj -= 2;
      }
    }

    // RSI 15m
    if (cfg.rsiZone) {
      if (t.direction === 'SHORT') {
        if (t.rsi15m >= 50 && t.rsi15m < 62)       adj += 1;
        else if (t.rsi15m >= 65)                    adj -= 1;
      } else {
        if (t.rsi15m < 35)                          adj += 2;
        else if (t.rsi15m >= 35 && t.rsi15m < 42)  adj += 1;
        else if (t.rsi15m > 52)                     adj -= 1;
      }
    }

    // Vol
    if (cfg.volScore) {
      if (t.direction === 'SHORT') {
        if (t.volRatio >= 1.5 && t.volRatio < 3)       adj += 1;
        else if (t.volRatio >= 0.5 && t.volRatio < 1)  adj -= 1;
      } else {
        if (t.volRatio >= 0.5 && t.volRatio < 1.2)     adj += 1;
        else if (t.volRatio >= 3)                       adj -= 1;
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
    nS,  wrS: nS ? (wS / nS * 100).toFixed(1) : '--',
    nL,  wrL: nL ? (wL / nL * 100).toFixed(1) : '--',
    perMonth: (n / 12).toFixed(1),
  };
}

const matrix = [
  { name: '00 baseline (raw)',           cfg: {},                                                                                   thr: 6 },
  { name: '01 NEAR clone',               cfg: { smc: 'inverted', hourVeto: true, nearMonthVeto: true },                           thr: 5 },
  { name: '02 smc_standard only',        cfg: { smc: 'standard' },                                                                thr: 6 },
  { name: '03 hour_veto only',           cfg: { hourVeto: true },                                                                  thr: 6 },
  { name: '04 month_veto only',          cfg: { monthVeto: true },                                                                 thr: 6 },
  { name: '05 mecha_gate only',          cfg: { mechaGate: true },                                                                 thr: 6 },
  { name: '06 mecha_score thr7',         cfg: { mechaScore: true },                                                                thr: 7 },
  { name: '07 rsi_zone thr7',            cfg: { rsiZone: true },                                                                   thr: 7 },
  { name: '08 vol_score thr7',           cfg: { volScore: true },                                                                  thr: 7 },
  { name: '09 smc+mecha+hour',           cfg: { smc: 'standard', mechaGate: true, hourVeto: true },                               thr: 6 },
  { name: '10 smc+mecha_score+rsi thr8', cfg: { smc: 'standard', mechaScore: true, rsiZone: true },                              thr: 8 },
  { name: '11 full combo thr8',          cfg: { smc: 'standard', mechaScore: true, rsiZone: true, hourVeto: true, monthVeto: true, volScore: true }, thr: 8 },
  { name: '12 smc+month+mecha',          cfg: { smc: 'standard', monthVeto: true, mechaGate: true },                              thr: 6 },
  { name: '13 quality gate thr7',        cfg: { smc: 'standard', mechaGate: true, hourVeto: true, monthVeto: true },              thr: 7 },
  { name: '14 quality gate thr8',        cfg: { smc: 'standard', mechaScore: true, hourVeto: true, monthVeto: true },             thr: 8 },
  { name: '15 full combo thr9',          cfg: { smc: 'standard', mechaScore: true, rsiZone: true, hourVeto: true, monthVeto: true, volScore: true }, thr: 9 },
];

const W = 38;
console.log('\n' + '='.repeat(96));
console.log(' MATRIZ DE FILTROS — SUIUSDT 365d  ($300 x 10x, TP=1%, SL=1%)');
console.log('='.repeat(96));
console.log(' Config'.padEnd(W) + 'Thr' + '  N/yr'.padStart(7) + '  /mes'.padStart(6) + '  WR%'.padStart(6) + '  PnL$'.padStart(8) + '  wrS%'.padStart(7) + '  wrL%'.padStart(7));
console.log('-'.repeat(96));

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
console.log('='.repeat(96));
console.log('\nNota: scores ajustados post-hoc sobre backtest raw (threshold aplica sobre score+adj)');
console.log('      Funding no incluido (+1 en produccion cuando neutro — threshold efectivo puede bajar 1 punto)');
