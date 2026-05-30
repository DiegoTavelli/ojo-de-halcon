// ── Condición: Mecanismo B — Bid withdrawal ───────────────────────────────────
// Detecta caída por retiro pasivo de bids: nadie vende agresivamente pero
// tampoco hay compradores sosteniendo el precio → cae por vacío de liquidez.
//
// Evidencia empírica (backtest 60 días, 7 símbolos):
//   vol < 0.8x en peak1 → WR SHORT consistentemente inferior al baseline (−4 a −11pp).
//   Señal más robusta disponible sin obRatio histórico.
//   vol < 0.8x activa requirePeak2 independientemente del OB.
//
// OB refina la decisión cuando está disponible en tiempo real:
//   OB < 0.75 → bid vacuum confirmado → Mecanismo B válido (+1)
//   OB > 1.2  → compradores presentes → peak es pausa, no techo → requirePeak2

import type { Peak1Input, Peak1ConditionResult } from '../peak1-quality.types';

const VOL_VERY_LOW = 0.8; // < 0.8x = sin convicción → requirePeak2 (validado empíricamente)
const VOL_MAX = 1.0; // < 1.0x = sin sellers agresivos (umbral Mec B clásico)
const OB_SELL = 0.75; // OB < 0.75 = bids claramente retirados → Mec B confirmado
const OB_BUY_DANGER = 1.2; // OB > 1.2 = compradores activos → peak es pausa

export function evalBidWithdrawal(input: Peak1Input): Peak1ConditionResult {
  const { volRatio, obRatio, direction } = input;

  // Espejo para LONG: ask withdrawal → precio sube sin vendedores absorbiendo
  const volVeryLow = volRatio < VOL_VERY_LOW;
  const volLow = volRatio < VOL_MAX;
  const obSell =
    direction === 'SHORT' ? obRatio < OB_SELL : obRatio > 1 / OB_SELL;
  const obBuyDanger =
    direction === 'SHORT'
      ? obRatio > OB_BUY_DANGER
      : obRatio < 1 / OB_BUY_DANGER;

  // Tier 1 — vol muy bajo (< 0.8x): sin convicción en el peak → requirePeak2
  // Validado empíricamente: 5/7 símbolos SHORT muestran WR inferior al baseline.
  // Funciona independientemente del OB (no requiere datos en tiempo real).
  if (volVeryLow) {
    return {
      score: 0,
      requirePeak2: true,
      reason: `vol=${volRatio.toFixed(2)}x<${VOL_VERY_LOW}x → sin convicción en peak1, requirePeak2`,
    };
  }

  // Tier 2 — vol bajo + OB: confirma o descarta Mecanismo B (requiere obRatio real)
  // Red flag: vol 0.8–1.0x + compradores activos = peak es pausa, no agotamiento
  if (volLow && obBuyDanger) {
    return {
      score: 0,
      requirePeak2: true,
      reason: `vol=${volRatio.toFixed(2)}x bajo + OB=${obRatio.toFixed(2)} comprador → peak probablemente pausa`,
    };
  }

  // Mecanismo B confirmado: bid vacuum con vol bajo
  if (volLow && obSell) {
    return {
      score: 1,
      requirePeak2: false,
      reason: `vol=${volRatio.toFixed(2)}x<${VOL_MAX}x + OB=${obRatio.toFixed(2)}<${OB_SELL} → bid withdrawal confirmado`,
    };
  }

  return {
    score: 0,
    requirePeak2: false,
    reason: `bid-withdrawal: condiciones no se cumplen (vol=${volRatio.toFixed(2)}x OB=${obRatio.toFixed(2)})`,
  };
}
