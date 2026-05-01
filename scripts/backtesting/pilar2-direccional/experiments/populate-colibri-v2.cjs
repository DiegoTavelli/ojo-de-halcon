'use strict';
/**
 * populate-colibri-v2.cjs
 * Simula las decisiones de Claude para el modelo Colibrí v2 (Mean Reversion 5m).
 *
 * Lee:    colibri-v2-${SYMBOL}-trades.json
 * Escribe: mismo archivo con claudeResponse completado para cada trade.
 *
 * Scoring adaptado para mean reversion:
 *   - RSI extremo en 5m (más lejos del centro = más fiable el rebote)
 *   - Desviación VWAP (más apartado del VWAP = mayor fuerza de retorno)
 *   - Mecha de rechazo (wick fuerte confirma presión opuesta)
 *   - Volumen bajo (mercado quieto = rebote estadístico, no breakout)
 *   - ATR 4h bajo (mercado lateral confirmado)
 *   - SMC 1h como contexto adicional (informativo, no veto)
 *
 * Uso:
 *   node populate-colibri-v2.cjs [--symbol=SOLUSDT]
 */

const fs   = require('fs');
const path = require('path');

const args   = Object.fromEntries(process.argv.slice(2).map(a => { const [k,...v] = a.replace('--','').split('='); return [k, v.join('=')]; }));
const SYMBOL = args.symbol || 'SOLUSDT';

const INPUT  = path.join(__dirname, `../../../../../binance-front/public/pilar2/colibri-v2-${SYMBOL}-trades.json`);
const OUTPUT = INPUT;

// ─── Parser de snapshot v2 ───────────────────────────────────────────────────

function parseSnapshot(snap) {
  if (!snap) return null;
  const get = (key) => { const m = snap.match(new RegExp(key + '=([^\\s%x]+)')); return m ? m[1] : null; };

  const direction = snap.includes('LONG:MEANREV_BB_V2')  ? 'LONG'
                  : snap.includes('SHORT:MEANREV_BB_V2') ? 'SHORT' : null;

  const rsi5m   = parseFloat(get('rsi5m')    ?? '50');
  const vwapDev = parseFloat(get('vwap_dev') ?? '0');   // negativo = bajo VWAP (LONG), positivo = sobre (SHORT)
  const vol     = parseFloat(get('vol')      ?? '1');
  const mecha   = parseFloat(get('mecha')    ?? '0');
  const atr4h   = parseFloat(get('atr4h_pct')  ?? '99');
  const symBias = get('sym_bias_1h') ?? null;
  const choch   = snap.match(/choch=(\w+)/)?.[1] ?? null;
  const hasOB   = snap.includes('ob_zone=');

  const tsMatch = snap.match(/ts=\d{4}-(\d{2})-\d{2} (\d{2}):/);
  const hour    = tsMatch ? parseInt(tsMatch[2]) : null;

  return { direction, rsi5m, vwapDev, vol, mecha, atr4h, symBias, choch, hasOB, hour };
}

// ─── Lógica de decisión (scoring mean reversion) ─────────────────────────────

function analyze(s) {
  if (!s || !s.direction) return { decision: 'SKIP', response: '— sin snapshot —', score: 0 };

  const checks = [];
  let score = 0;

  // ── Vetos duros (aplican a ambas direcciones) ──────────────────────────────
  if (s.vol >= 2.0) {
    const resp = `🚫 SKIP — volumen explosivo (${s.vol}x)\n\nVol ≥ 2x en mean reversion = breakout genuino, no agotamiento.\nEl BB touch con volumen alto es una trampa alcista/bajista.\nEsperar que el volumen se normalice antes de operar el rebote.`;
    return { decision: 'SKIP', conviction: 'VETO', score: -99, response: resp };
  }

  if (s.direction === 'LONG') {
    // LONG: RSI oversold + precio bajo VWAP → rebote hacia VWAP
    if (s.vwapDev > -0.3) {
      const resp = `🚫 SKIP — desviación VWAP insuficiente (${s.vwapDev.toFixed(2)}%)\n\nPara un LONG mean reversion, el precio debe estar al menos -0.3% bajo el VWAP.\nActualmente está casi en el VWAP — no hay suficiente espacio de rebote estadístico.\nEsperar señal con desviación más pronunciada.`;
      return { decision: 'SKIP', conviction: 'VETO', score: -99, response: resp };
    }

    // RSI: más oversold = mejor señal
    checks.push({ label: `RSI 5m ${s.rsi5m.toFixed(1)}`, ok: s.rsi5m < RSI_THRESHOLD_LONG });
    if (s.rsi5m < 23)      { score += 3; }
    else if (s.rsi5m < 26) { score += 2; }
    else if (s.rsi5m < 28) { score += 1; }

    // VWAP deviation: más negativo = más infravalorado = rebote más fuerte esperado
    const vwapAbs = Math.abs(s.vwapDev);
    checks.push({ label: `VWAP dev ${s.vwapDev.toFixed(2)}%`, ok: vwapAbs >= 1.5 });
    if (vwapAbs >= 2.5)     score += 3;
    else if (vwapAbs >= 1.5) score += 2;
    else if (vwapAbs >= 0.8) score += 1;
    else                    score -= 1;

    // Mecha de rechazo inferior
    checks.push({ label: `Mecha inferior ${s.mecha.toFixed(1)}%`, ok: s.mecha >= 20 });
    if (s.mecha >= 35)      score += 2;
    else if (s.mecha >= 20) score += 1;

    // Volumen bajo = consolidación, no breakout
    checks.push({ label: `Volumen ${s.vol}x`, ok: s.vol < 1.2 });
    if (s.vol < 0.7)       score += 2;
    else if (s.vol < 1.2)  score += 1;
    else if (s.vol >= 1.5) score -= 1;

    // ATR 4h: mercado lateral confirmado
    checks.push({ label: `ATR 4h ${s.atr4h.toFixed(2)}% (lat.)`, ok: s.atr4h < 3 });
    if (s.atr4h < 2.0)     score += 2;
    else if (s.atr4h < 3.0) score += 1;

    // SMC 1h contexto (informativo)
    if (s.symBias === 'BULLISH') {
      checks.push({ label: 'Estructura 1h BULLISH (apoya rebote)', ok: true });
      score += 1;
    } else if (s.symBias === 'BEARISH') {
      checks.push({ label: 'Estructura 1h BEARISH (contra-trend ⚠)', ok: false });
      score -= 1;
    }
    if (s.choch === 'BULLISH') { checks.push({ label: 'CHoCH BULLISH reciente', ok: true }); score += 1; }
    if (s.hasOB)               { checks.push({ label: 'OB alcista como soporte', ok: true }); score += 1; }

  } else { // SHORT
    // SHORT: RSI overbought + precio sobre VWAP → fade hacia VWAP
    if (s.vwapDev < 0.3) {
      const resp = `🚫 SKIP — desviación VWAP insuficiente (+${s.vwapDev.toFixed(2)}%)\n\nPara un SHORT mean reversion, el precio debe estar al menos +0.3% sobre el VWAP.\nActualmente está casi en el VWAP — no hay recorrido suficiente de vuelta.\nEsperar señal con desviación más pronunciada.`;
      return { decision: 'SKIP', conviction: 'VETO', score: -99, response: resp };
    }

    checks.push({ label: `RSI 5m ${s.rsi5m.toFixed(1)}`, ok: s.rsi5m > RSI_THRESHOLD_SHORT });
    if (s.rsi5m > 77)      { score += 3; }
    else if (s.rsi5m > 74) { score += 2; }
    else if (s.rsi5m > 72) { score += 1; }

    const vwapAbs = Math.abs(s.vwapDev);
    checks.push({ label: `VWAP dev +${s.vwapDev.toFixed(2)}%`, ok: vwapAbs >= 1.5 });
    if (vwapAbs >= 2.5)      score += 3;
    else if (vwapAbs >= 1.5) score += 2;
    else if (vwapAbs >= 0.8) score += 1;
    else                     score -= 1;

    checks.push({ label: `Mecha superior ${s.mecha.toFixed(1)}%`, ok: s.mecha >= 20 });
    if (s.mecha >= 35)       score += 2;
    else if (s.mecha >= 20)  score += 1;

    checks.push({ label: `Volumen ${s.vol}x`, ok: s.vol < 1.2 });
    if (s.vol < 0.7)         score += 2;
    else if (s.vol < 1.2)    score += 1;
    else if (s.vol >= 1.5)   score -= 1;

    checks.push({ label: `ATR 4h ${s.atr4h.toFixed(2)}% (lat.)`, ok: s.atr4h < 3 });
    if (s.atr4h < 2.0)       score += 2;
    else if (s.atr4h < 3.0)  score += 1;

    if (s.symBias === 'BEARISH') {
      checks.push({ label: 'Estructura 1h BEARISH (apoya fade)', ok: true });
      score += 1;
    } else if (s.symBias === 'BULLISH') {
      checks.push({ label: 'Estructura 1h BULLISH (contra-trend ⚠)', ok: false });
      score -= 1;
    }
    if (s.choch === 'BEARISH') { checks.push({ label: 'CHoCH BEARISH reciente', ok: true }); score += 1; }
    if (s.hasOB)               { checks.push({ label: 'OB bajista como resistencia', ok: true }); score += 1; }
  }

  // ── Decisión ────────────────────────────────────────────────────────────────
  const maxScore = 16;
  const pct = score / maxScore;

  let decision, conviction;
  if (pct >= 0.56)      { decision = 'ENTRAR';  conviction = 'ALTA';  }
  else if (pct >= 0.37) { decision = 'ENTRAR';  conviction = 'MEDIA'; }
  else if (pct >= 0.18) { decision = 'ESPERAR'; conviction = 'BAJA';  }
  else                  { decision = 'SKIP';    conviction = 'BAJA';  }

  const okChecks   = checks.filter(c => c.ok);
  const failChecks = checks.filter(c => !c.ok);
  const checkLines = [
    ...okChecks.map(c => `  ✓ ${c.label}`),
    ...failChecks.map(c => `  ✗ ${c.label}`),
  ].join('\n');

  const header = decision === 'ENTRAR'
    ? `✅ ENTRAR ${s.direction} — convicción ${conviction}`
    : decision === 'ESPERAR'
    ? `⏳ ESPERAR — señal incompleta`
    : `🚫 SKIP — rebote poco probable`;

  const debiles = failChecks.filter(c => !c.label.startsWith('⚠'));
  const rationale = decision === 'ENTRAR'
    ? debiles.length === 0
      ? 'Rebote estadístico con alta confianza: agotamiento confirmado en múltiples timeframes.'
      : `Entrar con tamaño normal. Débil en: ${debiles.map(c=>c.label.split(' (')[0]).join('; ')}.`
    : `Señal de agotamiento insuficiente. Falta: ${failChecks.slice(0,2).map(c=>c.label.split(' (')[0]).join('; ')}.`;

  const response = `${header}\nScore: ${score}/${maxScore} (${Math.round(pct*100)}%)\n\nChecklist:\n${checkLines}\n\n${rationale}`;
  return { decision, conviction, score, response };
}

// Thresholds para el label en checks (sin acceso a args, usar defaults)
const RSI_THRESHOLD_LONG  = 28;
const RSI_THRESHOLD_SHORT = 72;

// ─── Main ─────────────────────────────────────────────────────────────────────

const data = JSON.parse(fs.readFileSync(INPUT, 'utf8'));
console.log(`\n📂 ${INPUT}`);
console.log(`   ${data.trades.length} trades — procesando decisiones de Claude...\n`);

let entered = 0, skipped = 0, waited = 0;
const skippedVeto = [];

for (const trade of data.trades) {
  const s = parseSnapshot(trade.detectorSnapshot);
  const { decision, conviction, score, response } = analyze(s);
  trade.claudeResponse = response;

  if (decision === 'ENTRAR') entered++;
  else if (decision === 'ESPERAR') waited++;
  else {
    skipped++;
    if (conviction === 'VETO') skippedVeto.push({ id: trade.id, reason: response.split('\n')[0] });
  }
}

fs.writeFileSync(OUTPUT, JSON.stringify(data, null, 2));

// Resultados filtrados (solo ENTRAR)
const filtered = data.trades.filter(t => {
  const s = parseSnapshot(t.detectorSnapshot);
  const { decision } = analyze(s);
  return decision === 'ENTRAR';
});

const wins   = filtered.filter(t => t.pnl > 0).length;
const total  = filtered.length;
const totalPnl = filtered.reduce((a,t) => a+t.pnl, 0);
const wr     = total ? (wins/total*100).toFixed(1) : 0;

console.log(`✅ Guardado: ${OUTPUT}\n`);
console.log(`── Decisiones ──────────────────────────────────────`);
console.log(`   ENTRAR:  ${entered} / ${data.trades.length}`);
console.log(`   ESPERAR: ${waited}`);
console.log(`   SKIP:    ${skipped} (${skippedVeto.length} vetos duros)\n`);
if (total > 0) {
  console.log(`── Con filtro Claude (solo ENTRAR) ─────────────────`);
  console.log(`   Trades:   ${total}`);
  console.log(`   Win rate: ${wr}%  (${wins}W / ${total-wins}L)`);
  console.log(`   PnL:      ${totalPnl>=0?'+':''}$${totalPnl.toFixed(2)}`);
  console.log(`   TP: ${filtered.filter(t=>t.result==='TP').length} | SL: ${filtered.filter(t=>t.result==='SL').length} | MAX: ${filtered.filter(t=>t.result==='MAX_TIME').length}`);
}
if (skippedVeto.length > 0) {
  console.log(`\n── Vetos duros ──────────────────────────────────────`);
  skippedVeto.slice(0, 5).forEach(v => console.log(`   #${v.id} ${v.reason}`));
  if (skippedVeto.length > 5) console.log(`   ... y ${skippedVeto.length - 5} más`);
}
console.log('');
