/**
 * SOLUSDT — Filtro Ojo de Halcón calibrado v1
 * Backtest: smcbb-SOLUSDT-trades.json | TP 4% / SL 2% / 7x | 365d
 * Total señales: 336 | Claude aprobadas: 99 | WR: 54.5% | PnL: +$698
 * SHORT WR: 63.8% (+$482) | LONG WR: 46.2% (+$216)
 *
 * Hallazgos clave:
 *   - TRAMPA ALCISTA en LONG: WR 23%, -$40 → veto duro
 *   - Horas malas: 0h, 4h, 10h, 13h, 23h → WR 0-25%
 *   - Vol 1.5-2.5x (SHORT): WR 76% → mejor zona
 *   - OB presente: WR 59% vs sin OB (+3 pts)
 *   - CHoCH alineado: confirmación de estructura (+2 pts, proxy OB cuando OB no disponible)
 */
import { buildHalconResult, halconVeto } from '../halcon.helpers';
import type { HalconSignal, HalconFilterResult } from '../halcon.types';

const BAD_HOURS = new Set([0, 4, 10, 13, 23]);

export function filterSOLHalcon(s: HalconSignal): HalconFilterResult {
  const {
    direction,
    hourUTC,
    volRatio,
    mechaPct,
    rsi15m,
    btcBias,
    smcBias1h,
    obPresent,
    choch,
    funding,
  } = s;

  // ─── VETOS DUROS ───────────────────────────────────────────────────────────

  if (BAD_HOURS.has(hourUTC))
    return halconVeto(`Hora ${hourUTC}h UTC — WR<25% en backtest 365d`);

  // TRAMPA ALCISTA: mecha superior grande en LONG = spike bajista que rechaza (WR 23%, -$40)
  if (direction === 'LONG' && mechaPct > 20)
    return halconVeto(
      `TRAMPA ALCISTA — mecha top ${mechaPct.toFixed(1)}% en LONG (WR 23%, -$40/365d)`,
    );

  // Funding negativo en SHORT = longs no pagan = presión compradora → no shortear
  if (direction === 'SHORT' && funding < 0)
    return halconVeto(
      `Funding negativo (${funding.toFixed(4)}%) en SHORT — presión compradora`,
    );

  // ─── SCORING ────────────────────────────────────────────────────────────────

  const checks: { label: string; ok: boolean }[] = [];
  let score = 0;

  // OB activo — backtest: WR 59% con OB vs sin zona (mayor que promedio)
  if (obPresent) {
    checks.push({
      label: `OB activo — estructura confirmada (WR 59%)`,
      ok: true,
    });
    score += 3;
  } else {
    checks.push({ label: `Sin zona OB`, ok: false });
  }

  // CHoCH alineado — confirmación de cambio de estructura en dirección del trade
  if (choch !== null) {
    checks.push({ label: `CHoCH alineado — estructura ${direction} confirmada`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `Sin CHoCH`, ok: false });
  }

  // Vol ratio (SHORT) — 1.5-2.5x es el sweet spot: WR 76%
  if (direction === 'SHORT') {
    if (volRatio >= 1.5 && volRatio <= 2.5) {
      checks.push({
        label: `Vol ${volRatio.toFixed(2)}x óptimo SHORT (WR 76%)`,
        ok: true,
      });
      score += 3;
    } else if (volRatio >= 1.0) {
      checks.push({ label: `Vol ${volRatio.toFixed(2)}x moderado`, ok: true });
      score += 2;
    } else if (volRatio >= 0.7) {
      checks.push({ label: `Vol ${volRatio.toFixed(2)}x bajo`, ok: true });
      score += 1;
    } else {
      checks.push({ label: `Vol ${volRatio.toFixed(2)}x muy bajo`, ok: false });
    }
  }

  // Vol ratio (LONG)
  if (direction === 'LONG') {
    if (volRatio >= 1.0 && volRatio <= 1.5) {
      checks.push({
        label: `Vol ${volRatio.toFixed(2)}x bueno LONG`,
        ok: true,
      });
      score += 2;
    } else if (volRatio >= 0.7) {
      checks.push({ label: `Vol ${volRatio.toFixed(2)}x aceptable`, ok: true });
      score += 1;
    } else {
      checks.push({ label: `Vol ${volRatio.toFixed(2)}x bajo`, ok: false });
    }
  }

  // RSI 15m (SHORT) — 65-75 óptimo (WR 67%)
  if (direction === 'SHORT') {
    if (rsi15m >= 65 && rsi15m <= 75) {
      checks.push({
        label: `RSI ${rsi15m.toFixed(1)} zona óptima SHORT (WR 67%)`,
        ok: true,
      });
      score += 2;
    } else if (rsi15m >= 55) {
      checks.push({
        label: `RSI ${rsi15m.toFixed(1)} sobrecomprado`,
        ok: true,
      });
      score += 1;
    } else {
      checks.push({
        label: `RSI ${rsi15m.toFixed(1)} bajo para SHORT`,
        ok: false,
      });
    }
  }

  // RSI 15m (LONG) — 30-40 óptimo (WR 53%)
  if (direction === 'LONG') {
    if (rsi15m >= 30 && rsi15m <= 40) {
      checks.push({
        label: `RSI ${rsi15m.toFixed(1)} zona óptima LONG (WR 53%)`,
        ok: true,
      });
      score += 2;
    } else if (rsi15m >= 40 && rsi15m <= 50) {
      checks.push({
        label: `RSI ${rsi15m.toFixed(1)} sobreventa moderada`,
        ok: true,
      });
      score += 1;
    } else if (rsi15m < 30) {
      checks.push({
        label: `RSI ${rsi15m.toFixed(1)} extremo (WR 36%)`,
        ok: false,
      });
    } else {
      checks.push({
        label: `RSI ${rsi15m.toFixed(1)} alto para LONG`,
        ok: false,
      });
    }
  }

  // BTC bias
  if (direction === 'SHORT' && btcBias === 'BEARISH') {
    checks.push({ label: `BTC BEARISH acompaña SHORT`, ok: true });
    score += 2;
  } else if (direction === 'LONG' && btcBias === 'BULLISH') {
    checks.push({ label: `BTC BULLISH acompaña LONG`, ok: true });
    score += 2;
  } else if (direction === 'SHORT' && btcBias === 'BULLISH') {
    checks.push({ label: `BTC BULLISH contra SHORT`, ok: false });
    score -= 1;
  } else if (direction === 'LONG' && btcBias === 'BEARISH') {
    checks.push({ label: `BTC BEARISH contra LONG`, ok: false });
    score -= 1;
  } else {
    checks.push({ label: `BTC ${btcBias} neutral`, ok: true });
  }

  // SMC bias 1h alineado
  if (direction === 'SHORT' && smcBias1h === 'BEARISH') {
    checks.push({ label: `SMC 1h BEARISH alineado SHORT`, ok: true });
    score += 1;
  } else if (direction === 'LONG' && smcBias1h === 'BULLISH') {
    checks.push({ label: `SMC 1h BULLISH alineado LONG`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `SMC 1h ${smcBias1h} no alineado`, ok: false });
  }

  // Hora buena (5h, 6h, 7h, 12h, 15-19h, 22h — WR ≥ 57% en backtest)
  const goodHours = new Set([5, 6, 7, 12, 15, 16, 17, 18, 19, 22]);
  if (goodHours.has(hourUTC)) {
    checks.push({ label: `${hourUTC}h hora óptima (WR ≥57%)`, ok: true });
    score += 1;
  } else {
    checks.push({ label: `${hourUTC}h hora neutral`, ok: true });
  }

  return buildHalconResult(direction, volRatio, rsi15m, hourUTC, checks, score);
}
