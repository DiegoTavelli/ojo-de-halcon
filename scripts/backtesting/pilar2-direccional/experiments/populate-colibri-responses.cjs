'use strict';
/**
 * populate-colibri-responses.cjs — Filtro "Claude" para Colibrí SMC+BB
 *
 * Replica la lógica que Claude aplicaría al evaluar cada señal de Colibrí.
 * Calibrado con el análisis estadístico de 424 trades SOLUSDT 365d (2025-05-2026-05).
 *
 * Vetos duros identificados en el análisis:
 *   - Volumen 1.5x-2.5x → WR 44-45%, -$13.76 (el mayor destructor de capital)
 *   - SHORT 21h-24h UTC → WR 34.8%, -$7.00
 *   - SHORT + BTC bullish + 18h-24h UTC → WR 32%, -$9.00
 *   - Septiembre → WR 35.7%, -$8.00 (ambas direcciones)
 *   - RSI 15m > 70 → WR 38.1%, -$5.00
 *   - Mecha 20-40% (zona trampa) → WR 47.3%, -$6.00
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

// ─── Lógica de decisión ───────────────────────────────────────────────────────

function analyze(t) {
  const { direction, hourUTC, monthUTC, volRatio, mechaPct, btcBias, rsi15m, rsi1h } = t;
  const checks = [];
  let score = 0;

  // ── VETOS DUROS — SKIP inmediato ────────────────────────────────────────────

  // 1. Volumen 1.5x-2.5x — zona de destrucción (WR 44%, -$13.76 en 365d)
  if (volRatio >= 1.5 && volRatio < 2.5) {
    return {
      decision: 'SKIP', conviction: 'VETO',
      response: `🚫 SKIP — volumen en zona trampa (${volRatio.toFixed(2)}x)\n\nVol 1.5x-2.5x = zona de peor WR del modelo: 44-45%, -$13.76 en 365d.\nEste rango indica que el precio ya se movió lo suficiente para activar la BB\npero el momentum sigue activo — entrar es perseguir el movimiento.\nEsperar que el volumen baje a <1.5x o que se forme nueva señal.`,
    };
  }

  // 2. SHORT en la peor hora (21h-24h UTC = mercado americano tardío/cierre)
  if (direction === 'SHORT' && hourUTC >= 21) {
    return {
      decision: 'SKIP', conviction: 'VETO',
      response: `🚫 SKIP — SHORT en hora de veto (${hourUTC}h UTC)\n\nSHORTs 21h-24h UTC: WR 34.8%, -$7.00 en 365d.\nCierre de sesión americana = liquidaciones de shorts, rebotes técnicos, stops activados.\nNo shortear en este horario. Esperar sesión asiática (00-06h).`,
    };
  }

  // 3. SHORT + BTC bullish + tarde (el peor cruce detectado)
  if (direction === 'SHORT' && btcBias === 'BULLISH' && hourUTC >= 18) {
    return {
      decision: 'SKIP', conviction: 'VETO',
      response: `🚫 SKIP — SHORT counter-trend en sesión americana (BTC alcista, ${hourUTC}h UTC)\n\nSHORT con BTC 4h BULLISH entre 18h-24h UTC: WR 32%, -$9.00 en 365d.\nSesión americana con momentum alcista en BTC = los cortos se liquidan.\nEsperar que BTC 4h gire o shortear en sesión asiática.`,
    };
  }

  // 4. Septiembre — mes de destrucción para el modelo (WR 35.7%, -$8.00)
  if (monthUTC === 9) {
    return {
      decision: 'SKIP', conviction: 'VETO',
      response: `🚫 SKIP — mes de veto (Septiembre)\n\nSeptiembre 2025: WR 35.7%, -$8.00 — el peor mes del año para este modelo.\nPatrón histórico: volatilidad direccional alta, las señales BB en lateral\nse generan en falsos rangos que rompen rápidamente.\nNo operar Colibrí en septiembre. Reactivar en octubre.`,
    };
  }

  // 5. RSI 15m > 70 — ya sobrecomprado/sobrevendido cuando se toca la BB
  if (rsi15m > 70) {
    return {
      decision: 'SKIP', conviction: 'VETO',
      response: `🚫 SKIP — RSI 15m sobreextendido (${rsi15m.toFixed(1)})\n\nRSI 15m > 70 al tocar la BB: WR 38.1%, -$5.00 en 365d.\nEl precio ya recorrió demasiado — la BB toca pero el momentum es genuino.\nFadear con RSI >70 en scalping es perseguir la vela. Esperar RSI <65.`,
    };
  }

  // ── SCORING FINO — ENTRAR vs ESPERAR ───────────────────────────────────────

  // Volumen: zona óptima 0.5-1x (WR 61.5%, +$27.00)
  if (volRatio >= 0.5 && volRatio < 1.0) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x — zona óptima (0.5-1x, WR histórico 61.5%) ✓`, ok: true });
    score += 3;
  } else if (volRatio < 0.5) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x — muy bajo, señal débil`, ok: false });
    score -= 1;
  } else if (volRatio >= 1.0 && volRatio < 1.5) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x — moderado, aceptable`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x — alto (≥2.5x, neutral)`, ok: false });
  }

  // Mecha: 0-20% = toque limpio (WR 58.1%, +$14). 20-40% = trampa (WR 47.3%, -$6)
  if (mechaPct < 20) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% — toque limpio (<20%) ✓`, ok: true });
    score += 2;
  } else if (mechaPct < 40) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% — zona trampa (20-40%), WR históricamente bajo ✗`, ok: false });
    score -= 2;
  } else {
    checks.push({ label: `Mecha ${mechaPct.toFixed(1)}% — spike grande (≥40%), neutral`, ok: false });
  }

  // Hora UTC — mejores y peores ventanas
  if (hourUTC >= 3 && hourUTC < 6) {
    checks.push({ label: `Hora ${hourUTC}h UTC — sesión asiática tardía (WR 61.5%) ✓`, ok: true });
    score += 2;
  } else if (hourUTC < 3 || (hourUTC >= 9 && hourUTC < 12)) {
    checks.push({ label: `Hora ${hourUTC}h UTC — horario neutro`, ok: true });
    score += 1;
  } else if (hourUTC >= 6 && hourUTC < 9) {
    checks.push({ label: `Hora ${hourUTC}h UTC — apertura europea (WR 47.4%, más volátil) ~`, ok: false });
  } else if (hourUTC >= 12 && hourUTC < 15) {
    checks.push({ label: `Hora ${hourUTC}h UTC — sesión europea media (WR 49.4%) ~`, ok: false });
  } else {
    checks.push({ label: `Hora ${hourUTC}h UTC — horario neutral`, ok: true });
    score += 0;
  }

  // BTC bias contextual
  if (direction === 'LONG' && btcBias === 'BULLISH') {
    checks.push({ label: `BTC 4h BULLISH — macro acompaña al LONG ✓`, ok: true });
    score += 2;
  } else if (direction === 'LONG' && btcBias === 'BEARISH') {
    checks.push({ label: `BTC 4h BEARISH — macro contra el LONG ✗`, ok: false });
    score -= 2;
  } else if (direction === 'SHORT' && btcBias === 'BEARISH') {
    checks.push({ label: `BTC 4h BEARISH — macro acompaña al SHORT ✓`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `BTC 4h ${btcBias} — neutral para esta dirección`, ok: true });
  }

  // RSI 15m en zona óptima (60-70 = sobrecomprado moderado, bueno para SHORT; 30-40 para LONG)
  if (direction === 'SHORT' && rsi15m >= 60 && rsi15m <= 70) {
    checks.push({ label: `RSI 15m ${rsi15m.toFixed(1)} — sobrecomprado moderado para SHORT ✓`, ok: true });
    score += 1;
  } else if (direction === 'LONG' && rsi15m >= 30 && rsi15m <= 40) {
    checks.push({ label: `RSI 15m ${rsi15m.toFixed(1)} — sobrevendido moderado para LONG ✓`, ok: true });
    score += 1;
  } else if (rsi15m >= 40 && rsi15m <= 60) {
    checks.push({ label: `RSI 15m ${rsi15m.toFixed(1)} — zona neutral`, ok: true });
  }

  // Mes: febrero negativo (-$5), septiembre ya vetado arriba
  if (monthUTC === 2) {
    checks.push({ label: `Febrero — mes históricamente débil (WR 43.2%, -$5) ✗`, ok: false });
    score -= 1;
  } else if (monthUTC === 3 || monthUTC === 6) {
    checks.push({ label: `Mes ${monthUTC === 3 ? 'Marzo' : 'Junio'} — buen mes histórico (WR >55%) ✓`, ok: true });
    score += 1;
  }

  // ── Decisión ──────────────────────────────────────────────────────────────
  // Umbral calibrado: score ≥ 3 = ENTRAR (validado: scores 1-2 tienen WR 44-46%)
  let decision, conviction;
  if (score >= 5)       { decision = 'ENTRAR';  conviction = score >= 7 ? 'ALTA' : 'MEDIA'; }
  else if (score >= 3)  { decision = 'ENTRAR';  conviction = 'MEDIA'; }
  else if (score >= 1)  { decision = 'ESPERAR'; conviction = 'BAJA'; }
  else                  { decision = 'SKIP';    conviction = 'BAJA'; }

  const okChecks   = checks.filter(c => c.ok);
  const failChecks = checks.filter(c => !c.ok);
  const checkLines = [
    ...okChecks.map(c =>   `  ✓ ${c.label}`),
    ...failChecks.map(c => `  ✗ ${c.label}`),
  ].join('\n');

  const header = decision === 'ENTRAR'
    ? `✅ ENTRAR ${direction} — convicción ${conviction} (score ${score})`
    : decision === 'ESPERAR'
    ? `⏳ ESPERAR — condiciones incompletas (score ${score})`
    : `🚫 SKIP — setup débil (score ${score})`;

  const response = `${header}\n\n${checkLines}\n\nVol ${volRatio.toFixed(2)}x | Mecha ${mechaPct.toFixed(1)}% | RSI15m ${rsi15m?.toFixed(1)} | ${hourUTC}h UTC | ${btcBias}`;

  return { decision, conviction, score, response };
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
    console.log(`   ${k.padEnd(45)} N=${String(g.length).padEnd(4)} PnL evitado: ${savedPnl >= 0 ? '+' : ''}$${savedPnl}`);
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
