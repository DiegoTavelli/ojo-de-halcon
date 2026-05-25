import { Injectable } from '@nestjs/common';

export interface CallbackRates {
  ts1: number;
  ts2: number;
  ts3: number;
}

/**
 * Calcula los callback rates para el cascade de TS del ColibriGuard.
 *
 * La lógica es proporcional a la distancia entry→TP (distPct), con ajuste
 * fino por RSI 1h. Así un trade de 4% (Halcón) recibe callbacks de ~1.4/1/0.5%
 * y un trade de 20% (Mantis) recibe ~7/5/2.4% — sin hardcodear nada.
 *
 * Factores base:
 *   ts1 = distPct × 0.35 × rsiMultiplier   (TP_ZONE: queda ~60% del recorrido)
 *   ts2 = distPct × 0.25                    (STEP2: queda ~35%)
 *   ts3 = max(0.5, distPct × 0.12)          (STEP3: apretar al máximo, mínimo 0.5%)
 *
 * Binance mínimo: 0.1%. Máximo: 10%.
 */
@Injectable()
export class CallbackStrategyService {
  suggest(entry: number, tp: number, rsi1h: number): CallbackRates {
    const distPct = (Math.abs(entry - tp) / entry) * 100;

    const rsiMultiplier = this.rsiMultiplier(rsi1h);

    const ts1 = this.clamp(distPct * 0.45 * rsiMultiplier);
    const ts2 = this.clamp(distPct * 0.25);
    const ts3 = this.clamp(Math.max(0.5, distPct * 0.12));

    return { ts1, ts2, ts3 };
  }

  private rsiMultiplier(rsi1h: number): number {
    if (rsi1h < 30) return 1.3; // momentum muy fuerte bajista → dar más espacio
    if (rsi1h < 40) return 1.15;
    if (rsi1h < 50) return 1.0;
    return 0.9; // momentum moderado → apretar un poco más
  }

  private clamp(value: number): number {
    // Redondear a 1 decimal, respetar límites Binance (0.1–10%)
    return Math.min(10, Math.max(0.1, Math.round(value * 10) / 10));
  }
}
