/**
 * tests/h86-sim1m-solusdt.ts
 *
 * Primer test honesto del modelo 1m completo (sim-1m.ts) vs el modelo 15m
 * actual, para SOLUSDT IS+OOS. Ver docs/backtesting-matrix/ARQUITECTURA-FRAMEWORK-1M.md.
 *
 * Pipeline: scanSignals (15m) → evaluateM1A/evaluateCIMA (gate) → runTrigger (1m,
 * tick()-loop completo) → walkForward1m (SL/TP+Lock+cap 4h), con exclusividad
 * por símbolo: mientras hay un trade abierto, no se evalúan nuevas señales.
 */

import { fetchCandles } from '../framework/data/fetcher';
import { fetch1mWindow } from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import { evaluateM1A, evaluateCIMA } from '../framework/engine/gates';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';

const SYMBOL = 'SOLUSDT';
const FROM = Date.UTC(2024, 5, 1);   // 2024-06-01 — IS
const TO   = Date.now();             // hasta hoy — incluye OOS

async function main() {
  console.log(`Descargando 4h/1h/15m para ${SYMBOL}...`);
  const [c4h, c1h, c15m] = await Promise.all([
    fetchCandles(SYMBOL, '4h', FROM, TO, true),
    fetchCandles(SYMBOL, '1h', FROM, TO, true),
    fetchCandles(SYMBOL, '15m', FROM, TO, true),
  ]);
  console.log(`4h=${c4h.length} 1h=${c1h.length} 15m=${c15m.length}`);

  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);
  console.log(`Señales crudas detectadas: ${signals.length}`);

  // Gate — solo señales que pasarían M1A o CIMA en producción
  const gated = signals.filter((s) => {
    if (s.mechanism === 'M1A') return evaluateM1A(s).gate;
    return evaluateCIMA(s).gate;
  }).sort((a, b) => a.m1Bar.ts - b.m1Bar.ts);
  console.log(`Señales con gate aprobado: ${gated.length}`);

  console.log(`Descargando velas 1m (caché mensual)...`);
  const allBars1m = await fetch1mWindow(SYMBOL, FROM, TO);
  console.log(`1m bars: ${allBars1m.length}`);

  // ── Exclusividad por símbolo: trade abierto bloquea nuevas señales hasta su cierre ──
  let busyUntil = 0;
  let nEntered = 0, nCancelled = 0, nTimeout = 0;
  let nTp = 0, nSl = 0, nLock = 0, nOpen = 0;
  let sumWindowsChained = 0;
  const byMech: Record<string, { entered: number; cancelled: number; timeout: number; firstTickEnter: number }> = {
    M1A:  { entered: 0, cancelled: 0, timeout: 0, firstTickEnter: 0 },
    CIMA: { entered: 0, cancelled: 0, timeout: 0, firstTickEnter: 0 },
  };

  for (const sig of gated) {
    if (sig.m1Bar.ts < busyUntil) continue; // exclusividad: símbolo ocupado

    const result = runTrigger(sig, c15m, allBars1m, DEFAULT_SIM_PARAMS);
    sumWindowsChained += result.windowsChained;
    const m = byMech[sig.mechanism];

    if (result.result === 'CANCELLED') { nCancelled++; m.cancelled++; continue; }
    if (result.result === 'TIMEOUT')   { nTimeout++; m.timeout++; continue; }

    const windowStart0 = c15m[sig.entryIdx].ts + 900_000;
    m.entered++;
    if (result.fillTs - windowStart0 <= 60_000) m.firstTickEnter++;
    nEntered++;
    const wf = walkForward1m(
      sig.dir, result.fillPrice, result.fillTs, result.slPrice, result.tpPrice,
      allBars1m, DEFAULT_SIM_PARAMS,
    );
    if (wf.outcome === 'TP') nTp++;
    else if (wf.outcome === 'SL') nSl++;
    else if (wf.outcome === 'LOCK') nLock++;
    else nOpen++;

    busyUntil = wf.exitTs ?? (result.fillTs + DEFAULT_SIM_PARAMS.capMs);
  }

  const wins = nTp + nLock;
  const closed = nTp + nSl + nLock;
  console.log(`
══════════════════════════════════════════════════════════════
 RESULTADOS — Modelo 1m completo (sim-1m.ts) — ${SYMBOL}
══════════════════════════════════════════════════════════════
 Señales gate-aprobadas evaluadas por el Trigger: ${gated.length}
 ENTERED:    ${nEntered}
 CANCELLED:  ${nCancelled}
 TIMEOUT:    ${nTimeout}
 Promedio de ventanas 15m encadenadas (TIMEOUT_CONTINUE): ${(sumWindowsChained / gated.length).toFixed(2)}

 De las ENTERED:
   TP:   ${nTp}
   SL:   ${nSl}
   LOCK: ${nLock}
   OPEN (no resolvió en 4h cap): ${nOpen}

 WR (TP+LOCK / cerradas): ${closed > 0 ? ((wins / closed) * 100).toFixed(1) : 'N/A'}%
══════════════════════════════════════════════════════════════
 Desglose por mecanismo (diagnóstico — ¿entra siempre en el tick 1?)
   M1A:  entered=${byMech.M1A.entered} cancelled=${byMech.M1A.cancelled} timeout=${byMech.M1A.timeout} firstTickEnter=${byMech.M1A.firstTickEnter}
   CIMA: entered=${byMech.CIMA.entered} cancelled=${byMech.CIMA.cancelled} timeout=${byMech.CIMA.timeout} firstTickEnter=${byMech.CIMA.firstTickEnter}
══════════════════════════════════════════════════════════════
`);
}

main().catch((e) => { console.error(e); process.exit(1); });
