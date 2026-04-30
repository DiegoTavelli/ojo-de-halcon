'use strict';

const fs   = require('fs');
const path = require('path');

const args   = Object.fromEntries(process.argv.slice(2).map(a => { const [k,...v] = a.replace('--','').split('='); return [k, v.join('=')]; }));
const SYMBOL = args.symbol || 'SOLUSDT';
const MODE   = args.mode   || 'halcon';

const tradesFile = MODE === 'colibri'      ? `smcbb-${SYMBOL}-colibri-simple-trades.json`
                 : MODE === 'colibri-multi' ? `smcbb-${SYMBOL}-colibri-multi-trades.json`
                 : `smcbb-${SYMBOL}-trades.json`;
const INPUT  = path.join(__dirname, `../../../../../binance-front/public/pilar2/${tradesFile}`);
const OUTPUT = INPUT;

// ─── Parser de snapshot ──────────────────────────────────────────────────────

function parseSnapshot(snap) {
  if (!snap) return null;
  const get = (key) => { const m = snap.match(new RegExp(key + '=([^\\s%]+)')); return m ? m[1] : null; };

  const direction = snap.includes('SHORT:BB_SIGNAL') ? 'SHORT'
                  : snap.includes('LONG:BB_SIGNAL')  ? 'LONG' : null;
  const rsi15m  = parseFloat(get('rsi15m')  ?? '0');
  const pump24h = parseFloat(get('pump24h') ?? '0');
  const vol     = parseFloat(get('vol')     ?? '0');
  const mecha   = parseFloat(get('mecha')   ?? '0');
  const bbShort = snap.includes('bb_short=TOUCH');
  const bbLong  = snap.includes('bb_long=TOUCH');
  const symBias = get('sym_bias') ?? get('bias');
  const choch   = snap.match(/choch=(\w+)/)?.[1] ?? null;
  const btc4h   = get('btc_4h') ?? null;
  const hasOB   = snap.includes('ob_zone=');

  // Hora y mes del timestamp en el snapshot (UTC)
  const tsMatch = snap.match(/ts=\d{4}-(\d{2})-\d{2} (\d{2}):/);
  const month   = tsMatch ? parseInt(tsMatch[1]) : null;
  const hour    = tsMatch ? parseInt(tsMatch[2]) : null;

  return { direction, rsi15m, pump24h, vol, mecha, bbShort, bbLong, symBias, choch, btc4h, hasOB, month, hour };
}

// ─── Lógica de decisión ───────────────────────────────────────────────────────

function analyze(s) {
  if (!s || !s.direction) return { decision: 'SKIP', response: '— sin snapshot —', score: 0 };

  const checks = [];
  let score = 0;

  if (s.direction === 'SHORT') {

    // ── Vetos duros (SKIP inmediato) ──────────────────────────────────────────
    if (s.month === 8 || s.month === 12) {
      const resp = `🚫 SKIP — mes de veto\n\nAgosto y Diciembre históricamente destruyen el modelo SHORT.\nAgosto: WR 7%, -$305 | Diciembre: WR 6%, -$120.\nNo operar SHORT en estos meses. Esperar septiembre o enero.`;
      return { decision: 'SKIP', conviction: 'VETO', score: -99, response: resp };
    }
    if (s.hour !== null && s.hour >= 18) {
      const resp = `🚫 SKIP — hora de veto (${s.hour}h UTC)\n\nLa sesión 18–24h UTC es la peor para SHORT: WR 17%, -$114.\nMercado americano tardío = manipulación y reversiones falsas.\nEsperar sesión asiática (00–06h) o europea (06–18h).`;
      return { decision: 'SKIP', conviction: 'VETO', score: -99, response: resp };
    }
    if (s.vol >= 2.5) {
      const resp = `🚫 SKIP — volumen extremo (${s.vol.toFixed(2)}x)\n\nVol ≥ 2.5x en SHORT: WR 17%, -$208.\nVolumen masivo en el toque = compradores reales empujando, no sobreextensión.\nNo fadear momentum genuino. Esperar agotamiento del volumen.`;
      return { decision: 'SKIP', conviction: 'VETO', score: -99, response: resp };
    }

    // Scoring SHORT — mismo para Ojo de Halcón y Colibrí (validado: $206 Claude PnL en Colibrí)
    checks.push({ label: 'BB touch SHORT', ok: s.bbShort });
    if (s.bbShort) score += 2;

    checks.push({ label: 'Estructura 1h BEARISH', ok: s.symBias === 'BEARISH' });
    if (s.symBias === 'BEARISH') score += 2;
    if (s.symBias === 'BULLISH') { checks.push({ label: '⚠ Estructura 1h BULLISH — contra-trend', ok: false }); score -= 3; }

    checks.push({ label: 'CHoCH BEARISH', ok: s.choch === 'BEARISH' });
    if (s.choch === 'BEARISH') score += 1;
    if (s.choch === 'BULLISH') { checks.push({ label: '⚠ CHoCH BULLISH reciente', ok: false }); score -= 2; }

    const obOk = s.hasOB;
    checks.push({ label: obOk ? 'OB bajista confirmado (confluencia)' : 'Sin OB — solo CHoCH', ok: obOk });
    if (obOk) score += 2; else score -= 1;

    const rsiOk = s.rsi15m >= 65;
    checks.push({ label: `RSI 15m ${s.rsi15m.toFixed(1)} (≥65 sobrecomprado)`, ok: rsiOk });
    if (s.rsi15m >= 72) score += 3;
    else if (rsiOk)     score += 1;

    const pumpOk = s.pump24h >= 5;
    checks.push({ label: `Pump 24h ${s.pump24h.toFixed(1)}% (≥5% pump real)`, ok: pumpOk });
    if (pumpOk)            score += s.pump24h >= 12 ? 2 : 1;
    else if (s.pump24h < 0) score += 0;

    const mechaClean  = s.mecha < 20;
    const mechaTrap   = s.mecha >= 20 && s.mecha < 40;
    checks.push({
      label: `Mecha ${s.mecha.toFixed(1)}% (${mechaClean ? 'toque limpio ✓' : mechaTrap ? 'zona trampa ⚠' : 'spike grande ~'})`,
      ok: !mechaTrap,
    });
    if (mechaClean)   score += 2;
    else if (mechaTrap) score -= 2;

    // BTC 4h — contexto macro para SHORT (peso +1, informativo)
    // BEARISH: macro acompaña → suma un punto extra de confluencia
    // BULLISH/null: neutral — counter-trend SHORT puede funcionar con BB+SMC sólido
    const btc4hBearish = s.btc4h === 'BEARISH';
    const btcLabel4h = s.btc4h
      ? `BTC 4h=${s.btc4h} (${btc4hBearish ? 'macro bajista ✓' : 'macro alcista — counter-trend ~'})`
      : 'BTC 4h=sin dato (neutro)';
    checks.push({ label: btcLabel4h, ok: btc4hBearish });
    if (btc4hBearish) score += 1;

    if (s.hour !== null) {
      const asianSession = s.hour < 6;
      checks.push({ label: `Hora ${s.hour}h UTC (${asianSession ? 'asiática ✓' : '06-18h ~'})`, ok: asianSession });
      if (asianSession) score += 1;
    }

  } else { // LONG

    // ── Vetos duros ───────────────────────────────────────────────────────────
    if (s.month === 1 || s.month === 2) {
      const resp = `🚫 SKIP — mes de veto\n\nEnero y Febrero 2026: LONG destruidos sistemáticamente.\nEnero: WR 6%, -$220 | Febrero: WR 17%, -$217.\nMercado en distribución bajista extendida. No ir LONG.`;
      return { decision: 'SKIP', conviction: 'VETO', score: -99, response: resp };
    }
    if (s.hour !== null && s.hour >= 12 && s.hour < 18) {
      const resp = `🚫 SKIP — hora de veto (${s.hour}h UTC)\n\nSesión europea 12–18h UTC es la peor para LONG: WR 19%, -$120.\nVendedores europeos entran con fuerza en este horario.\nEsperar sesión asiática (00-06h) o americana tardía (18-24h).`;
      return { decision: 'SKIP', conviction: 'VETO', score: -99, response: resp };
    }
    if (s.btc4h === 'BEARISH') {
      const resp = `🚫 SKIP — BTC macro BEARISH\n\nBTC 4h en tendencia bajista = LONGs en altcoins son trampas alcistas.\nEn macro bajista, los CHoCH locales BULLISH son falsos en >70% de los casos.\nEsperar que BTC 4h gire BULLISH antes de entrar LONG.`;
      return { decision: 'SKIP', conviction: 'VETO', score: -99, response: resp };
    }
    // ── Checks con score ──────────────────────────────────────────────────────
    checks.push({ label: 'BB touch LONG', ok: s.bbLong });
    if (s.bbLong) score += 2;

    checks.push({ label: 'Estructura 1h BULLISH', ok: s.symBias === 'BULLISH' });
    if (s.symBias === 'BULLISH') score += 2;
    if (s.symBias === 'BEARISH') { checks.push({ label: '⚠ Estructura 1h BEARISH — contra-trend', ok: false }); score -= 3; }

    checks.push({ label: 'CHoCH BULLISH', ok: s.choch === 'BULLISH' });
    if (s.choch === 'BULLISH') score += 1;
    if (s.choch === 'BEARISH') { checks.push({ label: '⚠ CHoCH BEARISH reciente', ok: false }); score -= 2; }

    // BTC 4h — discriminador principal (validado: sin esto el LONG pierde en macro bajista)
    const btcOk = s.btc4h === 'BULLISH';
    const btcLabel = s.btc4h
      ? `BTC 4h=${s.btc4h} (${btcOk ? 'macro alcista ✓' : 'MACRO EN CONTRA ✗'})`
      : 'BTC 4h=sin dato (asumir neutro)';
    checks.push({ label: btcLabel, ok: btcOk });
    if (btcOk)             score += 4;
    else if (s.btc4h === 'BEARISH') score -= 4;

    // Mecha: <20% toque limpio (mejor). 20-40% trampa brutal (WR 13%, -$385). ≥40% neutral.
    const mechaClean = s.mecha < 20;
    const mechaTrap  = s.mecha >= 20 && s.mecha < 40;
    checks.push({
      label: `Mecha ${s.mecha.toFixed(1)}% (${mechaClean ? 'toque limpio ✓' : mechaTrap ? 'TRAMPA ALCISTA ✗' : 'spike grande ~'})`,
      ok: !mechaTrap,
    });
    if (mechaClean)    score += 2;
    else if (mechaTrap)  score -= 3; // -$385 en backtest = penalización fuerte

    // OB como soporte adicional
    if (s.hasOB) {
      checks.push({ label: 'OB alcista confirmado (confluencia)', ok: true });
      score += 1;
    }

    // Hora: 18-24h americana es la mejor para LONG (WR 31%, +$115)
    if (s.hour !== null) {
      const bestHour = s.hour >= 18;
      checks.push({ label: `Hora ${s.hour}h UTC (${bestHour ? 'americana ✓' : 'asiática/europea ~'})`, ok: bestHour });
      if (bestHour) score += 1;
    }
  }

  // ── Decisión ─────────────────────────────────────────────────────────────────
  const maxScore = s.direction === 'SHORT' ? 16 : 14;
  const pct = score / maxScore;

  let decision, conviction;
  if (pct >= 0.60)      { decision = 'ENTRAR';  conviction = 'ALTA';  }
  else if (pct >= 0.40) { decision = 'ENTRAR';  conviction = 'MEDIA'; }
  else if (pct >= 0.20) { decision = 'ESPERAR'; conviction = 'BAJA';  }
  else                  { decision = 'SKIP';    conviction = 'BAJA';  }

  const okChecks   = checks.filter(c => c.ok);
  const failChecks = checks.filter(c => !c.ok);
  const checkLines = [
    ...okChecks.map(c =>   `  ✓ ${c.label}`),
    ...failChecks.map(c => `  ✗ ${c.label}`),
  ].join('\n');

  const header = decision === 'ENTRAR'
    ? `✅ ENTRAR ${s.direction} — convicción ${conviction}`
    : decision === 'ESPERAR'
    ? `⏳ ESPERAR — condiciones incompletas`
    : `🚫 SKIP — setup débil`;

  const conflictos = failChecks.filter(c => c.label.startsWith('⚠'));
  const debiles    = failChecks.filter(c => !c.label.startsWith('⚠'));
  let rationale = '';
  if (decision === 'ENTRAR') {
    rationale = debiles.length === 0
      ? 'Setup limpio: todas las condiciones alineadas.'
      : `Entrar con tamaño normal. Débil en: ${debiles.map(c=>c.label.replace(/[✓✗⚠]/g,'')).join('; ')}.`;
  } else {
    rationale = conflictos.length > 0
      ? `Conflicto: ${conflictos.map(c=>c.label.replace('⚠ ','')).join('; ')}.`
      : `Insuficientes confirmaciones: ${debiles.slice(0,2).map(c=>c.label.replace(/[✓✗⚠~]/g,'')).join('; ')}.`;
  }

  const response = `${header}\nScore: ${score}/${maxScore} (${Math.round(pct*100)}%)\n\nChecklist:\n${checkLines}\n\n${rationale}`;
  return { decision, conviction, score, response };
}

// ─── Main ────────────────────────────────────────────────────────────────────

const data   = JSON.parse(fs.readFileSync(INPUT, 'utf8'));
const trades = data.trades;
const decisionMap = { ENTRAR: 0, ESPERAR: 0, SKIP: 0 };
const skipReasons = {};

// Ventana: si un trade ENTRAR en la misma ventana terminó en SL, el resto se invalida
const windowSLed = new Set();
// Colibri-multi: decisión de Claude por ventana (evaluada solo en posIdx=1)
const windowDecision = {};

const updated = trades.map(t => {
  let result;

  if (MODE === 'colibri-multi') {
    // En modo múltiple, Claude evalúa SOLO la primera posición de cada ventana (posIdx=1)
    // El resto de posiciones en la ventana heredan esa decisión automáticamente
    if (t.posIdx === 1 || t.posIdx == null) {
      const snap = parseSnapshot(t.detectorSnapshot);
      result = snap ? analyze(snap) : { decision: 'SKIP', response: '— sin snapshot —', score: 0 };
      windowDecision[t.windowId] = result;
    } else {
      // Posición 2, 3, etc. — heredar decisión del posIdx=1
      const winResult = windowDecision[t.windowId];
      if (winResult && winResult.decision === 'ENTRAR') {
        result = {
          decision: 'ENTRAR', conviction: winResult.conviction, score: winResult.score,
          response: `✅ AUTO-ENTRY — posición ${t.posIdx} en ventana validada\n\nVentana #${t.windowId} aprobada por Claude en posición 1.\nNueva señal BB dentro de la misma ventana → entrada automática.\nSL compartido actualizado a ${(t.entryPrice * (t.direction === 'SHORT' ? (1+1/100) : (1-1/100))).toFixed(3)}.`,
        };
      } else {
        result = {
          decision: 'SKIP', conviction: 'VETO', score: -99,
          response: `🚫 SKIP — ventana rechazada por Claude\n\nLa primera señal de esta ventana fue descartada.\nNo se abren posiciones adicionales en ventanas rechazadas.`,
        };
      }
    }
  } else {
    const snap = parseSnapshot(t.detectorSnapshot);
    result = snap ? analyze(snap) : { decision: 'SKIP', response: '— sin snapshot —', score: 0 };

    // Invalidar ventana por SL previo (Colibrí simple)
    if (MODE === 'colibri' && t.windowId != null && result.decision === 'ENTRAR') {
      if (windowSLed.has(t.windowId)) {
        result = {
          decision: 'SKIP', conviction: 'VETO', score: -99,
          response: `🚫 SKIP — ventana invalidada por SL\n\nUn trade anterior en esta ventana terminó en SL.\nLa extensión perdió estructura — no re-entrar en el mismo movimiento.`,
        };
        skipReasons['ventana invalidada (SL previo)'] = (skipReasons['ventana invalidada (SL previo)'] || 0) + 1;
      }
    }
    if (result.decision === 'ENTRAR' && t.result === 'SL' && t.windowId != null) {
      windowSLed.add(t.windowId);
    }
  }

  decisionMap[result.decision] = (decisionMap[result.decision] || 0) + 1;
  if (result.decision === 'SKIP' && result.conviction === 'VETO' && !result.response?.includes('ventana') && !result.response?.includes('AUTO')) {
    const m = result.response.match(/SKIP — (.+)/);
    const reason = m ? m[1] : 'veto-desconocido';
    skipReasons[reason] = (skipReasons[reason] || 0) + 1;
  } else if (result.decision === 'SKIP' && result.conviction !== 'VETO') {
    skipReasons['score bajo'] = (skipReasons['score bajo'] || 0) + 1;
  } else if (result.decision === 'ESPERAR') {
    skipReasons['score medio (ESPERAR)'] = (skipReasons['score medio (ESPERAR)'] || 0) + 1;
  }
  return { ...t, claudeResponse: result.response, claudeDecision: result.decision };
});

const entradas    = updated.filter(t => t.claudeDecision === 'ENTRAR');
const sEnter      = entradas.filter(t => t.direction === 'SHORT');
const lEnter      = entradas.filter(t => t.direction === 'LONG');
const total_tp    = updated.filter(t => t.result === 'TP').length;
const total_sl    = updated.filter(t => t.result === 'SL').length;
const total_pnl   = updated.reduce((a,t) => a+t.pnl, 0);
const ePnl        = entradas.reduce((a,t) => a+t.pnl, 0);
const eTP         = entradas.filter(t=>t.result==='TP').length;
const eSL         = entradas.filter(t=>t.result==='SL').length;

console.log('\n══════════════════════════════════════════');
console.log('  CLAUDE RESPONSE — ANÁLISIS A CIEGAS V2');
console.log('══════════════════════════════════════════');
console.log(`Total trades:  ${trades.length}`);
console.log(`  → ENTRAR:    ${decisionMap.ENTRAR}`);
console.log(`  → ESPERAR:   ${decisionMap.ESPERAR}`);
console.log(`  → SKIP:      ${decisionMap.SKIP}`);
console.log('');
console.log('  BREAKDOWN SKIP + ESPERAR:');
Object.entries(skipReasons).sort((a,b)=>b[1]-a[1]).forEach(([r,n]) => {
  console.log(`    ${String(n).padStart(4)}  ${r}`);
});
console.log('');
console.log(`Modelo mecánico:  TP ${total_tp} / SL ${total_sl}  WR ${(total_tp/(total_tp+total_sl)*100).toFixed(1)}%  PnL $${total_pnl.toFixed(2)}`);
console.log(`Claude aprobados: TP ${eTP} / SL ${eSL}  WR ${(eTP/(eTP+eSL)*100).toFixed(1)}%  PnL $${ePnl.toFixed(2)}`);
console.log('');
console.log(`SHORT: ${sEnter.length} → TP ${sEnter.filter(t=>t.result==='TP').length} / SL ${sEnter.filter(t=>t.result==='SL').length}  PnL $${sEnter.reduce((a,t)=>a+t.pnl,0).toFixed(2)}`);
console.log(`LONG:  ${lEnter.length} → TP ${lEnter.filter(t=>t.result==='TP').length} / SL ${lEnter.filter(t=>t.result==='SL').length}  PnL $${lEnter.reduce((a,t)=>a+t.pnl,0).toFixed(2)}`);
console.log('══════════════════════════════════════════\n');

fs.writeFileSync(OUTPUT, JSON.stringify({ ...data, trades: updated }, null, 2));
console.log(`✓ JSON actualizado: ${OUTPUT}`);
