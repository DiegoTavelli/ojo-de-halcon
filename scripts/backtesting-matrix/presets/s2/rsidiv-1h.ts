/**
 * presets/s2/rsidiv-1h.ts
 *
 * RSI Divergence 1h vs 4h — divergencia entre el RSI de la ola (1h) y la marea (4h)
 *
 * ESTADO: bajo validación — NO usar en producción hasta confirmar WR OOS.
 *
 * Qué mide:
 *   La diferencia entre el RSI 1h y el RSI 4h en el momento de la señal.
 *   div = rsi_1h - rsi_4h
 *   Positivo = la ola 1h está "más fuerte" que la marea 4h
 *   Negativo = la marea 4h domina sobre la ola 1h
 *
 * Base teórica — Elder Triple Screen + FMZQuant multi-timeframe RSI (2024):
 *   BUY: RSI H1 > RSI H4 → el 1h está subiendo más que el 4h → momentum alcista emergente
 *   SELL: RSI H1 < RSI H4 → el 4h cae más fuerte que el 1h → impulso bajista dominante
 *   Referencia: https://medium.com/@FMZQuant/multi-timeframe-rsi-trading-strategy-169cc2771848
 *   Backtestada 2024: 85.9% WR con estructura RSI H1 < H4 para ventas.
 *
 * CONFIGURACIÓN ASIMÉTRICA:
 *
 *   SHORT — voteShort(div < -5):
 *     RSI 4h domina sobre RSI 1h en ≥5pp → la corriente 4h arrastra más fuerte
 *     que la ola 1h. Alineación máxima bajista entre timeframes.
 *     (validado h151: 68.3% N=123 EV=0.502)
 *
 *   LONG — voteLong(div > +3):
 *     RSI 1h supera al RSI 4h en ≥3pp → la ola 1h empieza a subir más que la marea 4h.
 *     Es la señal de iniciación de momentum alcista dentro del régimen 4h.
 *     Umbral más bajo (+3) que el SHORT (-5) porque en crypto el impulso alcista
 *     inicia antes de que el 4h lo confirme — capturar la aceleración temprana.
 *
 * Campos requeridos:
 *   ctx1h.rsi — RSI 1h (vela cerrada)
 *   ctx4h.rsi — RSI 4h (vela cerrada)
 */

export interface RsiDivResult {
  div:   number;   // rsi_1h - rsi_4h (positivo = 1h más alto)
  valid: boolean;
}

export function calcRsiDiv(rsi1h: number, rsi4h: number): RsiDivResult {
  if (isNaN(rsi1h) || isNaN(rsi4h)) return { div: 0, valid: false };
  return { div: rsi1h - rsi4h, valid: true };
}

// ── Votos por dirección ────────────────────────────────────────────────────────

/**
 * SHORT: RSI 4h domina sobre RSI 1h → corriente 4h arrastra hacia abajo.
 * div < -threshold (default -5)
 * (h151: C=rsi_div<-5 → 68.3% N=123 | C=rsi_div<-8 → 71.9% N=64)
 */
export function voteShort(result: RsiDivResult, threshold = 5): boolean | null {
  if (!result.valid) return null;
  return result.div < -threshold;
}

/**
 * LONG: RSI 1h supera al RSI 4h → ola 1h iniciando momentum alcista.
 * div > +threshold (default +3)
 *
 * Umbral menor que SHORT porque en uptrend crypto el impulso 1h aparece
 * antes de que el diferencial sea grande — capturar la aceleración temprana.
 */
export function voteLong(result: RsiDivResult, threshold = 3): boolean | null {
  if (!result.valid) return null;
  return result.div > threshold;
}

/**
 * Bucket para tablas de análisis.
 * Divide el rango de divergencia en zonas interpretables.
 */
export type DivBucket =
  | '4H_DOMINA_FUERTE'  // div < -8
  | '4H_DOMINA'         // -8 ≤ div < -3
  | 'ALINEADO'          // -3 ≤ div ≤ +3
  | '1H_LIDERA'         // +3 < div ≤ +8
  | '1H_LIDERA_FUERTE'; // div > +8

export function divBucket(div: number): DivBucket {
  if (div < -8)  return '4H_DOMINA_FUERTE';
  if (div < -3)  return '4H_DOMINA';
  if (div <=  3) return 'ALINEADO';
  if (div <=  8) return '1H_LIDERA';
  return '1H_LIDERA_FUERTE';
}
