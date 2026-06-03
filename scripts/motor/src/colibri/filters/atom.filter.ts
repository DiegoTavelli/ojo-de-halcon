/**
 * ATOMUSDT — Filtro Colibrí v0 (pendiente calibración T1+ET)
 *
 * Estado: SIN CALIBRACIÓN con datos T1+ET reales.
 * Scoring base: vol + btcBias + mecha — sin vetos duros propios aún.
 *
 * Backtest T1+ET 13.2m populate.ts:
 *   Mecánico: N=52, WR=63.5%, $+10.5/mes
 *   Con filtro threshold=4: N=40, WR=65.0%, $+9.2/mes → NEUTRO (score bajo corta +$20)
 *   → threshold bajado a 3 para capturar señales de vol moderado (ATOM no tiene vol extremo)
 * BB dual v1: sin vetos propios registrados (PASS puro).
 *
 * Próximos pasos: populate.ts con 30+ trades reales → segmentación → calibrar.
 * ATOM es candidato para BB dual v2 por lateralización histórica (CI alto).
 */
import type { ColibriSignal, FilterResult } from '../colibri.config';

export function filterATOM(s: ColibriSignal): FilterResult {
  // BB_DUAL_V2 — mean-reversion lateral, gates ya aplicados por el scanner
  // Backtest Config C 13.2m: SHORT 92% WR, LONG 64% WR → sin vetos duros
  if (s.source === 'BB_DUAL_V2') {
    return { approved: true, decision: 'ENTRAR', conviction: 'ALTA', score: 5, threshold: 3, reason: 'BB_DUAL_V2 ATOM — PASS (SHORT 92% WR, LONG 64% WR en backtest)' };
  }

  const { direction, volRatio, mechaPct, rsi15m, hourUTC, btcBias } = s;

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  if (volRatio >= 2.0) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x alto`, ok: true });
    score += 3;
  } else if (volRatio >= 1.2) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x bueno`, ok: true });
    score += 2;
  } else if (volRatio >= 0.8) {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x normal`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `Vol ${volRatio.toFixed(2)}x bajo`, ok: false });
  }

  if (direction === 'SHORT' && btcBias === 'BEARISH') {
    checks.push({ label: 'BTC BEAR alineado SHORT', ok: true });
    score += 2;
  } else if (direction === 'LONG' && btcBias === 'BULLISH') {
    checks.push({ label: 'BTC BULL alineado LONG', ok: true });
    score += 2;
  } else if (btcBias === 'NEUTRAL') {
    checks.push({ label: 'BTC NEUTRAL', ok: true });
    score += 1;
  } else {
    checks.push({ label: `BTC ${btcBias} contra dirección`, ok: false });
    score -= 1;
  }

  if (mechaPct >= 60) {
    checks.push({ label: `Mecha ${mechaPct.toFixed(0)}% alta`, ok: false });
    score -= 1;
  }

  // threshold=3: populate muestra que score bajo (thr=4) bloqueaba 12 trades con PnL +$20.
  // ATOM no genera vol extremo — threshold estricto corta señales válidas de vol moderado.
  const ok=checks.filter(c=>c.ok).map(c=>`✓ ${c.label}`).join(' | ');
  const fail=checks.filter(c=>!c.ok).map(c=>`✗ ${c.label}`).join(' | ');
  let decision: 'ENTRAR'|'ESPERAR'|'SKIP';
  let conviction: 'ALTA'|'MEDIA'|'BAJA';
  if(score>=5){decision='ENTRAR';conviction='ALTA';}
  else if(score>=3){decision='ENTRAR';conviction='MEDIA';}
  else if(score>=1){decision='ESPERAR';conviction='BAJA';}
  else{decision='SKIP';conviction='BAJA';}
  return{
    approved:decision==='ENTRAR',decision,conviction,score,threshold:3,
    reason:`${decision} ${conviction} (score ${score}) — ${ok}${fail?' — '+fail:''} | Vol ${volRatio.toFixed(2)}x Mecha ${mechaPct.toFixed(1)}% RSI ${rsi15m.toFixed(1)} ${hourUTC}h ${btcBias}`,
  };
}
