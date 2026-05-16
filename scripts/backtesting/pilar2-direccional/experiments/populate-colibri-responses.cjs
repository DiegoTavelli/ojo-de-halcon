'use strict';
/**
 * populate-colibri-responses.cjs — Filtro "Claude" para Colibrí SMC+BB
 *
 * Calibración PER-SYMBOL. Cada símbolo tiene sus propios vetos duros y scoring
 * derivados de análisis estadístico del backtest 365d con vela virtual 1m.
 *
 * SOLUSDT v2 (413 trades):
 *   Vetos: SHORT 21h+, SHORT+BTC_bull+18h+, SHORT+BTC_bear+0-6h, Sep, LONG 6-9h
 *   Resultado: 191 trades | WR 68.6% | PnL +$141
 *
 * NEARUSDT v1 (406 trades):
 *   Vetos: AMBAS 21h+, mecha≥60%, Julio, vol 0.5-1x (invertido vs SOL)
 *   Vol óptimo NEAR: 1-1.5x (WR 61%, +$100)
 *
 * AVAXUSDT v1 (411 trades):
 *   Vetos: LONG 12h-15h, mecha≥60%, vol<0.5x, LONG todo excepto 0h-3h (sistémico)
 *   Shorts andan bien en todas las horas → modelo casi SHORTS-only
 *
 * Uso:
 *   node populate-colibri-responses.cjs --symbol=SOLUSDT [--simulate]
 *   --simulate: solo muestra estadísticas, no escribe el archivo
 */

const fs   = require('fs');
const path = require('path');

const args   = Object.fromEntries(process.argv.slice(2).map(a => { const [k,...v] = a.replace('--','').split('='); return [k, v.join('=')]; }));
const SYMBOL   = args.symbol   || 'SOLUSDT';
const SIMULATE = 'simulate' in args;

const tradesPath = path.resolve(__dirname, '../../../../../..', 'binance bot', 'binance-front', 'public', 'pilar2', `colibri-smcbb-${SYMBOL}-trades.json`);
const raw    = JSON.parse(fs.readFileSync(tradesPath, 'utf8'));
const trades = Array.isArray(raw) ? raw : raw.trades;

// ─── Lógica de decisión por símbolo ──────────────────────────────────────────

function analyzeSOL(t) {
  const { direction, hourUTC, monthUTC, volRatio, mechaPct, btcBias, rsi15m } = t;
  const checks = [];
  let score = 0;

  // ── VETOS DUROS ─────────────────────────────────────────────────────────────

  // 1. SHORT 21h-24h UTC — WR 39.1%, -$4.66
  if (direction === 'SHORT' && hourUTC >= 21) {
    return { decision: 'SKIP', conviction: 'VETO',
      response: `🚫 SKIP — SHORT en hora de veto (${hourUTC}h UTC)\nSHORTs 21h-24h UTC: WR 39.1%, -$4.66. Esperar sesión asiática.` };
  }
  // 2. SHORT + BTC bullish + 18h-24h UTC — WR 36%, -$8.66
  if (direction === 'SHORT' && btcBias === 'BULLISH' && hourUTC >= 18) {
    return { decision: 'SKIP', conviction: 'VETO',
      response: `🚫 SKIP — SHORT counter-trend sesión americana (BTC alcista, ${hourUTC}h UTC)\nSHORT+BTC_BULLISH 18h-24h: WR 36%, -$8.66.` };
  }
  // 3. SHORT + BTC bearish + 0h-6h UTC — WR 40%, -$12.00
  if (direction === 'SHORT' && btcBias === 'BEARISH' && hourUTC < 6) {
    return { decision: 'SKIP', conviction: 'VETO',
      response: `🚫 SKIP — SHORT+BTC bajista en sesión asiática temprana (${hourUTC}h UTC)\nSHORT+BTC_BEARISH 0h-6h: WR 40%, -$12.00.` };
  }
  // 4. Septiembre — DESACTIVADO (1 sola muestra, no estadísticamente confiable)
  // 5. LONG 6h-9h UTC — WR 41.7%, -$8.00
  if (direction === 'LONG' && hourUTC >= 6 && hourUTC < 9) {
    return { decision: 'SKIP', conviction: 'VETO',
      response: `🚫 SKIP — LONG en apertura europea (${hourUTC}h UTC)\nLONG 6h-9h UTC: WR 41.7%, -$8.00.` };
  }

  // ── SCORING ──────────────────────────────────────────────────────────────────
  if (volRatio >= 0.5 && volRatio < 1.0) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x — zona óptima (0.5-1x, WR 64%) ✓`, ok: true }); score += 3;
  } else if (volRatio < 0.5) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x — muy bajo`, ok: false }); score -= 1;
  } else if (volRatio < 1.5) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x — moderado (WR 55%) ~`, ok: true }); score += 1;
  } else {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x — alto (≥1.5x), neutral`, ok: false });
  }
  if (mechaPct < 20) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% — toque limpio (WR 72%) ✓`, ok: true }); score += 3;
  } else if (mechaPct < 40) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% — moderada (WR 55%) ~`, ok: true }); score += 1;
  } else {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% — spike grande (≥40%) ~`, ok: false });
  }
  if (hourUTC >= 3 && hourUTC < 6) {
    checks.push({ label: `Hora ${hourUTC}h — asiática tardía (WR 70%) ✓`, ok: true }); score += 2;
  } else if (hourUTC >= 12 && hourUTC < 21) {
    checks.push({ label: `Hora ${hourUTC}h — europea/americana (WR 61%) ✓`, ok: true }); score += 1;
  } else {
    checks.push({ label: `Hora ${hourUTC}h — madrugada asiática (WR 53%) ~`, ok: true });
  }
  if (direction === 'LONG' && btcBias === 'BULLISH') {
    checks.push({ label: `BTC BULLISH — macro acompaña LONG ✓`, ok: true }); score += 2;
  } else if (direction === 'LONG' && btcBias === 'BEARISH') {
    checks.push({ label: `BTC BEARISH — macro contra LONG ✗`, ok: false }); score -= 1;
  } else if (direction === 'SHORT' && btcBias === 'BEARISH') {
    checks.push({ label: `BTC BEARISH — macro acompaña SHORT ✓`, ok: true }); score += 1;
  } else {
    checks.push({ label: `BTC ${btcBias} — neutral`, ok: true });
  }
  if (rsi15m >= 40 && rsi15m <= 70) {
    checks.push({ label: `RSI 15m ${rsi15m.toFixed(1)} — zona óptima ✓`, ok: true }); score += 1;
  } else if (rsi15m >= 30 && rsi15m < 40) {
    checks.push({ label: `RSI 15m ${rsi15m.toFixed(1)} — zona débil ✗`, ok: false }); score -= 1;
  }
  if (monthUTC === 3 || monthUTC === 6 || monthUTC === 1) {
    checks.push({ label: `Mes — bueno históricamente ✓`, ok: true }); score += 1;
  }

  return buildResult(direction, volRatio, mechaPct, rsi15m, hourUTC, btcBias, checks, score);
}

function analyzeNEAR(t) {
  const { direction, hourUTC, monthUTC, volRatio, mechaPct, btcBias, rsi15m } = t;
  const checks = [];
  let score = 0;

  // ── VETOS DUROS ─────────────────────────────────────────────────────────────

  // 1. AMBAS dirs 21h-24h UTC — WR 39.6%, -$22 (peor que SOL, afecta longs también)
  if (hourUTC >= 21) {
    return { decision: 'SKIP', conviction: 'VETO',
      response: `🚫 SKIP — hora de veto NEAR (${hourUTC}h UTC)\nAmbas dirs 21h-24h UTC: WR 39.6%, -$22 en 365d. NEAR pierde energía al cierre americano.` };
  }
  // 2. Mecha ≥ 60% — WR 41.6%, -$44.50 (el daño más grande del modelo)
  if (mechaPct >= 60) {
    return { decision: 'SKIP', conviction: 'VETO',
      response: `🚫 SKIP — mecha extrema en NEAR (${mechaPct.toFixed(1)}%)\nMecha ≥60%: WR 41.6%, -$44.50. Spike fake sin seguimiento real.` };
  }
  // 3. Julio — WR 43.8%, -$8 (en SOL era Septiembre, en NEAR es Julio)
  // Julio NEAR — DESACTIVADO (1 sola muestra, no estadísticamente confiable)

  // ── SCORING ──────────────────────────────────────────────────────────────────
  // NEAR: vol óptimo es 1-1.5x (WR 61%, +$100) — invertido vs SOL donde 0.5-1x era mejor
  if (volRatio >= 1.0 && volRatio < 1.5) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x — zona óptima NEAR (1-1.5x, WR 61%) ✓`, ok: true }); score += 3;
  } else if (volRatio >= 2.5) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x — impulso fuerte (WR 69%) ✓`, ok: true }); score += 2;
  } else if (volRatio >= 1.5 && volRatio < 2.5) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x — moderado-alto (WR 61%) ~`, ok: true }); score += 1;
  } else if (volRatio >= 0.5 && volRatio < 1.0) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x — débil en NEAR (WR 47.8%, -$10) ✗`, ok: false }); score -= 2;
  } else {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x — muy bajo`, ok: false }); score -= 1;
  }
  // Mecha: < 20% es excelente (WR 72.6%), 20-40% aceptable, 40-60% débil
  if (mechaPct < 20) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% — toque limpio (WR 72.6%) ✓`, ok: true }); score += 3;
  } else if (mechaPct < 40) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% — moderada (WR 59.7%) ~`, ok: true }); score += 1;
  } else {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% — spike notable (40-60%) ~`, ok: false });
  }
  // Hora: 15h-18h es el mejor slot (WR 65.2%, +$76), 3h-6h también bueno (WR 67.5%)
  if (hourUTC >= 15 && hourUTC < 18) {
    checks.push({ label: `Hora ${hourUTC}h — mejor sesión NEAR (WR 65.2%) ✓`, ok: true }); score += 2;
  } else if (hourUTC >= 3 && hourUTC < 6) {
    checks.push({ label: `Hora ${hourUTC}h — asiática tardía (WR 67.5%) ✓`, ok: true }); score += 2;
  } else if (hourUTC >= 6 && hourUTC < 15) {
    checks.push({ label: `Hora ${hourUTC}h — sesión europea/mañana americana ✓`, ok: true }); score += 1;
  } else {
    checks.push({ label: `Hora ${hourUTC}h — horario moderado ~`, ok: true });
  }
  // BTC bias
  if (direction === 'LONG' && btcBias === 'BULLISH') {
    checks.push({ label: `BTC BULLISH — acompaña LONG ✓`, ok: true }); score += 1;
  } else if (direction === 'SHORT' && btcBias === 'BEARISH') {
    checks.push({ label: `BTC BEARISH — acompaña SHORT ✓`, ok: true }); score += 1;
  } else {
    checks.push({ label: `BTC ${btcBias} — neutral para NEAR`, ok: true });
  }
  // RSI 15m: NEAR tiene buen WR en 40-50 y 60-70, débil en 50-60
  if (rsi15m >= 60 && rsi15m <= 80) {
    checks.push({ label: `RSI 15m ${rsi15m.toFixed(1)} — zona fuerte NEAR (60-80) ✓`, ok: true }); score += 1;
  } else if (rsi15m >= 40 && rsi15m < 60) {
    checks.push({ label: `RSI 15m ${rsi15m.toFixed(1)} — zona neutra ~`, ok: true });
  }
  // Mejores meses para NEAR: Mar (WR 75%), Sep (WR 72%), Feb (WR 67%)
  if (monthUTC === 3 || monthUTC === 9 || monthUTC === 2) {
    checks.push({ label: `Mes — top histórico NEAR (Mar/Sep/Feb) ✓`, ok: true }); score += 1;
  }

  return buildResult(direction, volRatio, mechaPct, rsi15m, hourUTC, btcBias, checks, score);
}

function analyzeAVAX(t) {
  const { direction, hourUTC, monthUTC, volRatio, mechaPct, btcBias, rsi15m } = t;
  const checks = [];
  let score = 0;

  // ── VETOS DUROS ─────────────────────────────────────────────────────────────

  // 1. LONG en 12h-18h UTC — el slot más dañino para LONGs en AVAX
  //    12h-15h: WR 50%, -$24.07 | 15h-18h: WR 54.2%, -$15.27
  if (direction === 'LONG' && hourUTC >= 12 && hourUTC < 18) {
    return { decision: 'SKIP', conviction: 'VETO',
      response: `🚫 SKIP — LONG AVAX en sesión europea-americana (${hourUTC}h UTC)\nLONG 12h-18h AVAX: WR 50-54%, -$39 acumulado. AVAX longs sufren en esta ventana.` };
  }
  // 2. Mecha ≥ 60% — WR 48.7%, -$23.27
  if (mechaPct >= 60) {
    return { decision: 'SKIP', conviction: 'VETO',
      response: `🚫 SKIP — mecha extrema en AVAX (${mechaPct.toFixed(1)}%)\nMecha ≥60%: WR 48.7%, -$23.27. Spike sin continuación.` };
  }
  // 3. Vol < 0.5x — WR 22.2%, -$10 (pequeño N pero muy claro)
  if (volRatio < 0.5) {
    return { decision: 'SKIP', conviction: 'VETO',
      response: `🚫 SKIP — volumen muy bajo en AVAX (${volRatio.toFixed(2)}x)\nVol <0.5x AVAX: WR 22.2%, -$10. Sin impulso real detrás de la señal.` };
  }
  // 4. LONG en 9h-12h UTC — WR 43.8%, -$4 (adicional, shorts ahí son buenos 68%)
  if (direction === 'LONG' && hourUTC >= 9 && hourUTC < 12) {
    return { decision: 'SKIP', conviction: 'VETO',
      response: `🚫 SKIP — LONG AVAX en apertura americana (${hourUTC}h UTC)\nLONG 9h-12h AVAX: WR 43.8%, -$4. Shorts en ese slot tienen WR 68%.` };
  }
  // 5. Julio AVAX — DESACTIVADO (1 sola muestra, no estadísticamente confiable)

  // ── SCORING ──────────────────────────────────────────────────────────────────
  // AVAX: vol óptimo 2.5+ (WR 73%), 1-1.5x bueno (WR 57%)
  if (volRatio >= 2.5) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x — impulso fuerte AVAX (WR 73%) ✓`, ok: true }); score += 3;
  } else if (volRatio >= 1.5) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x — bueno (WR 58-60%) ✓`, ok: true }); score += 2;
  } else if (volRatio >= 1.0) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x — moderado (WR 57%) ~`, ok: true }); score += 1;
  } else {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x — bajo (WR 51%) ~`, ok: false });
  }
  // Mecha
  if (mechaPct < 20) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% — toque limpio (WR 64.2%) ✓`, ok: true }); score += 3;
  } else if (mechaPct < 40) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% — moderada (WR 57%) ~`, ok: true }); score += 1;
  } else {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% — spike notable ~`, ok: false });
  }
  // Hora: para AVAX SHORTS andan bien en casi todos los slots
  // LONGS: solo 0h-3h es fuerte (WR 80%, N=20)
  if (direction === 'LONG' && hourUTC >= 0 && hourUTC < 3) {
    checks.push({ label: `Hora ${hourUTC}h — único slot bueno para LONG AVAX (WR 80%) ✓`, ok: true }); score += 3;
  } else if (direction === 'SHORT' && hourUTC >= 9 && hourUTC < 18) {
    checks.push({ label: `Hora ${hourUTC}h — sesión óptima para SHORT AVAX (WR 60-68%) ✓`, ok: true }); score += 2;
  } else if (direction === 'SHORT') {
    checks.push({ label: `Hora ${hourUTC}h — SHORT AVAX OK en todas horas ~`, ok: true }); score += 1;
  } else {
    checks.push({ label: `Hora ${hourUTC}h — LONG AVAX fuera de ventana óptima ~`, ok: false });
  }
  // BTC bias: AVAX Shorts andan bien con BTC bearish (WR 61.4%)
  if (direction === 'SHORT' && btcBias === 'BEARISH') {
    checks.push({ label: `BTC BEARISH — acompaña SHORT AVAX ✓`, ok: true }); score += 2;
  } else if (direction === 'SHORT' && btcBias === 'BULLISH') {
    checks.push({ label: `BTC BULLISH — SHORT AVAX contra tendencia ~`, ok: true }); score += 0;
  } else {
    checks.push({ label: `BTC ${btcBias} — neutral`, ok: true });
  }
  // RSI 15m: AVAX 60-70 es el mejor bucket (WR 60.4%, +$65.78)
  if (rsi15m >= 60 && rsi15m <= 80) {
    checks.push({ label: `RSI 15m ${rsi15m.toFixed(1)} — zona fuerte AVAX ✓`, ok: true }); score += 1;
  }
  // Mejores meses AVAX: Nov (WR 80%), Oct (WR 67.6%), Feb (WR 72.7%)
  if (monthUTC === 11 || monthUTC === 10 || monthUTC === 2) {
    checks.push({ label: `Mes — top histórico AVAX (Nov/Oct/Feb) ✓`, ok: true }); score += 1;
  }

  return buildResult(direction, volRatio, mechaPct, rsi15m, hourUTC, btcBias, checks, score);
}

function buildResult(direction, volRatio, mechaPct, rsi15m, hourUTC, btcBias, checks, score) {
  let decision, conviction;
  if (score >= 6)      { decision = 'ENTRAR'; conviction = 'ALTA'; }
  else if (score >= 4) { decision = 'ENTRAR'; conviction = 'MEDIA'; }
  else if (score >= 2) { decision = 'ESPERAR'; conviction = 'BAJA'; }
  else                 { decision = 'SKIP';    conviction = 'BAJA'; }

  const okChecks   = checks.filter(c => c.ok);
  const failChecks = checks.filter(c => !c.ok);
  const checkLines = [...okChecks.map(c => `  ✓ ${c.label}`), ...failChecks.map(c => `  ✗ ${c.label}`)].join('\n');
  const header = decision === 'ENTRAR'
    ? `✅ ENTRAR ${direction} — convicción ${conviction} (score ${score})`
    : decision === 'ESPERAR'
    ? `⏳ ESPERAR — condiciones incompletas (score ${score})`
    : `🚫 SKIP — setup débil (score ${score})`;
  const response = `${header}\n\n${checkLines}\n\nVol ${volRatio.toFixed(2)}x | Mecha ${mechaPct.toFixed(1)}% | RSI15m ${rsi15m?.toFixed(1)} | ${hourUTC}h UTC | ${btcBias}`;
  return { decision, conviction, score, response };
}

/**
 * DOTUSDT v1 (412 trades mecánicos)
 * SHORT: WR 58.3% +$134 | LONG: WR 51.8% -$32
 * Patrón: LONG sistémicamente malo con BTC BULLISH (131 trades WR 51%, -$37)
 *         Mecha ≥70% destroza ambas dirs | SHORT 18-19h UTC muy malo
 *         LONG 0h (WR 33%), 9h (WR 14%), 22h (WR 20%) — desastres locales
 */
function analyzeDOT(t) {
  const { direction, hourUTC, volRatio, mechaPct, btcBias, rsi15m } = t;

  // ── VETOS DUROS ─────────────────────────────────────────────────────────────

  // 1. LONG en horas de colapso — 0h (WR 33%), 9h (WR 14%), 22h (WR 20%)
  if (direction === 'LONG' && (hourUTC === 0 || hourUTC === 9 || hourUTC === 22)) {
    return { decision: 'SKIP', conviction: 'VETO',
      response: `🚫 SKIP — LONG DOT en hora de veto (${hourUTC}h UTC)\n0h WR 33%, 9h WR 14%, 22h WR 20% — horas sistemáticamente perdedoras para LONG.` };
  }

  // 3. SHORT en 18-19h UTC — WR 25%, -$14
  if (direction === 'SHORT' && (hourUTC === 18 || hourUTC === 19)) {
    return { decision: 'SKIP', conviction: 'VETO',
      response: `🚫 SKIP — SHORT DOT en cierre americano (${hourUTC}h UTC)\nSHORT 18-19h: WR 25%, -$14. Cierre de sesión USA genera rebotes.` };
  }

  // 4. Mecha ≥ 70% — WR 46%, -$7.20
  if (mechaPct >= 70) {
    return { decision: 'SKIP', conviction: 'VETO',
      response: `🚫 SKIP — mecha extrema DOT (${mechaPct.toFixed(0)}%)\nMecha≥70%: WR 46%, -$7. Spike de volatilidad — señal no confiable.` };
  }

  // ── SCORING ──────────────────────────────────────────────────────────────────

  const checks = [];
  let score = 0;

  // Mecha limpia < 30% — mejor zona (WR 66%)
  if (mechaPct < 30) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(0)}% limpia (WR 66%)`, ok: true });
    score += 2;
  } else if (mechaPct < 50) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(0)}% moderada`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `Mecha ${mechaPct.toFixed(0)}% alta — señal débil`, ok: false });
    score -= 1;
  }

  // Volumen (DOT: sin piso duro, pero >1.2x es buena señal)
  if (volRatio >= 1.2) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x elevado`, ok: true });
    score += 1;
  } else if (volRatio >= 0.5) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x normal`, ok: true });
    score += 0;
  } else {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x muy bajo`, ok: false });
    score -= 1;
  }

  // RSI 15m
  if (rsi15m !== undefined) {
    if (direction === 'SHORT' && rsi15m >= 60) {
      checks.push({ label: `RSI ${rsi15m.toFixed(1)} sobrecomprado — favorece SHORT`, ok: true });
      score += 2;
    } else if (direction === 'LONG' && rsi15m <= 40) {
      checks.push({ label: `RSI ${rsi15m.toFixed(1)} sobrevendido — favorece LONG`, ok: true });
      score += 2;
    } else if (rsi15m >= 45 && rsi15m <= 55) {
      checks.push({ label: `RSI ${rsi15m.toFixed(1)} zona media`, ok: true });
      score += 1;
    } else {
      checks.push({ label: `RSI ${rsi15m.toFixed(1)} neutro`, ok: false });
    }
  }

  // BTC bias — sin impacto en DOT (variante C: filtro BTC no aporta valor estadístico)

  // SHORT en buenas horas (1h, 3-4h, 7h, 10h, 17h — WR 77-86%)
  if (direction === 'SHORT' && [1, 3, 4, 7, 10, 17].includes(hourUTC)) {
    checks.push({ label: `Hora ${hourUTC}h UTC óptima para SHORT DOT`, ok: true });
    score += 1;
  }

  // Decisión
  let decision, conviction;
  if (score >= 4)      { decision = 'ENTRAR'; conviction = 'ALTA'; }
  else if (score >= 2) { decision = 'ENTRAR'; conviction = 'MEDIA'; }
  else if (score >= 0) { decision = 'ESPERAR'; conviction = 'BAJA'; }
  else                 { decision = 'SKIP'; conviction = 'BAJA'; }

  const okChecks   = checks.filter(c => c.ok);
  const failChecks = checks.filter(c => !c.ok);
  const checkLines = [...okChecks.map(c => `  ✓ ${c.label}`), ...failChecks.map(c => `  ✗ ${c.label}`)].join('\n');
  const header = decision === 'ENTRAR'
    ? `✅ ENTRAR ${direction} — convicción ${conviction} (score ${score})`
    : decision === 'ESPERAR'
    ? `⏳ ESPERAR — condiciones incompletas (score ${score})`
    : `🚫 SKIP — setup débil (score ${score})`;
  const response = `${header}\n\n${checkLines}\n\nVol ${volRatio.toFixed(2)}x | Mecha ${mechaPct.toFixed(1)}% | RSI15m ${rsi15m?.toFixed(1)} | ${hourUTC}h UTC | ${btcBias}`;
  return { decision, conviction, score, response };
}

function analyze(t) {
  if (SYMBOL === 'NEARUSDT') return analyzeNEAR(t);
  if (SYMBOL === 'AVAXUSDT') return analyzeAVAX(t);
  if (SYMBOL === 'DOTUSDT')  return analyzeDOT(t);
  return analyzeSOL(t);
}

// ─── Aplicar filtro a todos los trades ───────────────────────────────────────

const results = trades.map(t => {
  const { decision, conviction, score, response } = analyze(t);
  return { ...t, claudeDecision: decision, claudeConviction: conviction ?? null, claudeScore: score ?? null, claudeResponse: response };
});

// ─── Estadísticas ─────────────────────────────────────────────────────────────

const approved = results.filter(t => t.claudeDecision === 'ENTRAR');
const skipped  = results.filter(t => t.claudeDecision === 'SKIP' || t.claudeDecision === 'ESPERAR');

function wr(group) {
  const w = group.filter(t => t.pnl > 0).length;
  return group.length ? (w / group.length * 100).toFixed(1) : '0';
}
function pnl(group) {
  return group.reduce((a, t) => a + t.pnl, 0).toFixed(2);
}

console.log(`\n${'═'.repeat(60)}`);
console.log(` Colibrí — Filtro Claude | ${SYMBOL}`);
console.log(`${'═'.repeat(60)}`);
console.log(`\n MECÁNICO (sin filtro):`);
console.log(`   ${trades.length} trades | WR ${wr(trades)}% | PnL ${pnl(trades) >= 0 ? '+' : ''}$${pnl(trades)}`);
console.log(`\n CLAUDE (aprobados):`);
console.log(`   ${approved.length} aprobados | WR ${wr(approved)}% | PnL ${pnl(approved) >= 0 ? '+' : ''}$${pnl(approved)}`);
console.log(`   ${approved.filter(t=>t.pnl>0).length}W / ${approved.filter(t=>t.pnl<=0).length}L | 🚫 ${skipped.length} skip`);

// Desglose ENTRAR ALTA vs MEDIA
const alta  = approved.filter(t => t.claudeConviction === 'ALTA');
const media = approved.filter(t => t.claudeConviction === 'MEDIA');
if (alta.length)  console.log(`   Convicción ALTA:  ${alta.length} trades | WR ${wr(alta)}% | PnL ${pnl(alta) >= 0 ? '+' : ''}$${pnl(alta)}`);
if (media.length) console.log(`   Convicción MEDIA: ${media.length} trades | WR ${wr(media)}% | PnL ${pnl(media) >= 0 ? '+' : ''}$${pnl(media)}`);

// Desglose por dirección
const approvedShorts = approved.filter(t => t.direction === 'SHORT');
const approvedLongs  = approved.filter(t => t.direction === 'LONG');
if (approvedShorts.length) console.log(`   SHORTS: ${approvedShorts.length} | WR ${wr(approvedShorts)}% | PnL ${pnl(approvedShorts) >= 0 ? '+' : ''}$${pnl(approvedShorts)}`);
if (approvedLongs.length)  console.log(`   LONGS:  ${approvedLongs.length} | WR ${wr(approvedLongs)}% | PnL ${pnl(approvedLongs) >= 0 ? '+' : ''}$${pnl(approvedLongs)}`);

// Desglose de vetos
const vetosByReason = {};
results.filter(t => t.claudeDecision === 'SKIP' || t.claudeDecision === 'ESPERAR').forEach(t => {
  const m = t.claudeResponse.match(/🚫 SKIP — ([^\n]+)/);
  const key = m ? m[1].split('(')[0].trim() : 'score bajo';
  vetosByReason[key] = (vetosByReason[key] || []);
  vetosByReason[key].push(t);
});

console.log(`\n VETOS por tipo:`);
Object.entries(vetosByReason)
  .sort((a, b) => b[1].length - a[1].length)
  .forEach(([k, g]) => {
    const savedPnl = pnl(g);
    console.log(`   ${k.padEnd(50)} N=${String(g.length).padEnd(4)} PnL evitado: ${savedPnl >= 0 ? '+' : ''}$${savedPnl}`);
  });

const skippedWins = skipped.filter(t => t.pnl > 0).length;
console.log(`\n ⚠️  Ganadores salteados: ${skippedWins} / ${skipped.length} (${(skippedWins/skipped.length*100).toFixed(1)}%)`);
console.log(`   PnL perdido por saltear ganadores: $${pnl(skipped.filter(t=>t.pnl>0))}`);
console.log(`   SLs evitados: ${skipped.filter(t=>t.pnl<=0).length}`);
console.log(`${'═'.repeat(60)}\n`);

if (SIMULATE) {
  console.log('(modo --simulate: archivo no modificado)\n');
  process.exit(0);
}

// ─── Escribir resultado ───────────────────────────────────────────────────────
const output = Array.isArray(raw) ? results : { ...raw, trades: results };
fs.writeFileSync(tradesPath, JSON.stringify(output, null, 2));
console.log(`✅ Escrito: ${tradesPath}\n`);
