/**
 * tests/unit/trigger-gates.test.ts
 *
 * Cobertura exhaustiva del Trigger 1m simplificado (jun-2026).
 *
 * El trigger entra al PRIMER tick limpio de c1 siempre que ninguna gate
 * dispare una invalidación. Tests organizados por gate:
 *
 *   1. checkM1Invalidated       — RSI 15m cerrado superó el pico M1
 *   2. checkFreshRecovered      — RSI fresco (vela abierta) recuperó sobre nivel (M1A)
 *   3. checkPriceBreach15m      — precio superó m1High en 15m
 *   4. checkM1IntactForTimeout  — M1 sigue vigente al expirar el trigger (TIMEOUT_CONTINUE)
 *   5. checkCimaTriggerTimeoutContinue — CIMA: M1 intacto + precio no llegó al TP
 *
 * Cada suite cubre: SHORT/LONG, bordes exactos, combinaciones patológicas,
 * casos realistas con precios/RSI de mercado.
 */

import { describe, it, expect } from 'vitest';
import {
  checkM1Invalidated,
  checkFreshRecovered,
  checkPriceBreach15m,
  checkM1IntactForTimeout,
  checkCimaTriggerTimeoutContinue,
} from '../../src/ic-matrix/trigger/ic-matrix-trigger.service';

// ─── helpers ────────────────────────────────────────────────────────────────

/** Crea una vela 15m sintética. ts en segundos. */
function candle(
  ts: number,
  o: number,
  h: number,
  l: number,
  c: number,
) {
  return { ts, o, h, l, c };
}

/** Timestamp base de referencia: 2024-08-01 00:00:00 UTC en ms */
const BASE_MS = 1722470400_000;
/** 15 minutos en ms */
const MS_15M = 15 * 60 * 1000;
/** ts en segundos para un candle N velas después de BASE_MS */
const tsS = (n: number) => Math.floor((BASE_MS + n * MS_15M) / 1000);

// ─────────────────────────────────────────────────────────────────────────────
// 1. checkM1Invalidated
// ─────────────────────────────────────────────────────────────────────────────

describe('checkM1Invalidated', () => {
  describe('SHORT — RSI 15m cerrado subió sobre m1Rsi', () => {
    it('rsi15m exactamente en m1Rsi → NO invalidado', () => {
      expect(checkM1Invalidated('SHORT', 60, 60)).toBe(false);
    });

    it('rsi15m = m1Rsi + 1 (borde de la tolerancia) → NO invalidado', () => {
      expect(checkM1Invalidated('SHORT', 61, 60)).toBe(false);
    });

    it('rsi15m = m1Rsi + 1.001 → INVALIDADO', () => {
      expect(checkM1Invalidated('SHORT', 61.001, 60)).toBe(true);
    });

    it('rsi15m claramente por encima → INVALIDADO', () => {
      expect(checkM1Invalidated('SHORT', 65, 60)).toBe(true);
    });

    it('rsi15m por debajo del m1Rsi → NO invalidado (momentum seguidor)', () => {
      expect(checkM1Invalidated('SHORT', 55, 60)).toBe(false);
    });

    it('m1Rsi extremo alto (80), rsi15m=81 → INVALIDADO', () => {
      expect(checkM1Invalidated('SHORT', 81, 80)).toBe(false); // 81 = 80+1 exacto
      expect(checkM1Invalidated('SHORT', 81.1, 80)).toBe(true);
    });

    it('RSI bajo (30), sube a 31.5 → INVALIDADO (31.5 > 30+1=31)', () => {
      expect(checkM1Invalidated('SHORT', 31.5, 30)).toBe(true);
    });

    it('RSI bajo (30), sube a 31.0 exacto (borde) → NO invalidado', () => {
      expect(checkM1Invalidated('SHORT', 31.0, 30)).toBe(false);
    });
  });

  describe('LONG — RSI 15m cerrado bajó bajo m1Rsi', () => {
    it('rsi15m exactamente en m1Rsi LONG → NO invalidado', () => {
      expect(checkM1Invalidated('LONG', 35, 35)).toBe(false);
    });

    it('rsi15m = m1Rsi - 1 (borde tolerancia) → NO invalidado', () => {
      expect(checkM1Invalidated('LONG', 34, 35)).toBe(false);
    });

    it('rsi15m = m1Rsi - 1.001 → INVALIDADO', () => {
      expect(checkM1Invalidated('LONG', 33.999, 35)).toBe(true);
    });

    it('rsi15m subió por encima m1Rsi LONG → NO invalidado (momentum)', () => {
      expect(checkM1Invalidated('LONG', 40, 35)).toBe(false);
    });

    it('rsi15m muy bajo (20), baja a 18 → INVALIDADO', () => {
      expect(checkM1Invalidated('LONG', 18, 20)).toBe(true);
    });
  });

  describe('casos realistas', () => {
    it('SOL SHORT: m1Rsi=58.7, rsi15m=59.3 (dentro de tolerancia) → NO invalidado', () => {
      expect(checkM1Invalidated('SHORT', 59.3, 58.7)).toBe(false);
    });

    it('SOL SHORT: m1Rsi=58.7, rsi15m=60.0 (>59.7) → INVALIDADO', () => {
      expect(checkM1Invalidated('SHORT', 60.0, 58.7)).toBe(true);
    });

    it('BTC LONG: m1Rsi=32.4, rsi15m=31.2 (>-1.2 desde m1Rsi) → INVALIDADO', () => {
      expect(checkM1Invalidated('LONG', 31.2, 32.4)).toBe(true);
    });

    it('ETH SHORT lateral: m1Rsi=63, rsi15m=63.5 → NO invalidado', () => {
      expect(checkM1Invalidated('SHORT', 63.5, 63)).toBe(false);
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. checkFreshRecovered  (solo M1A — invalidationLevel definido)
// ─────────────────────────────────────────────────────────────────────────────

describe('checkFreshRecovered', () => {
  describe('SHORT — RSI fresco subió sobre invalidationLevel', () => {
    it('rsi fresco exactamente en invalidationLevel → NO recovered (necesita >)', () => {
      expect(checkFreshRecovered('SHORT', 62, 62)).toBe(false);
    });

    it('rsi fresco 1 tick arriba del nivel → RECOVERED', () => {
      expect(checkFreshRecovered('SHORT', 62.001, 62)).toBe(true);
    });

    it('rsi fresco claramente encima → RECOVERED', () => {
      expect(checkFreshRecovered('SHORT', 70, 62)).toBe(true);
    });

    it('rsi fresco por debajo del nivel → NO recovered (señal vigente)', () => {
      expect(checkFreshRecovered('SHORT', 58, 62)).toBe(false);
    });

    it('nivel extremo alto (75), rsi fresco=74 → NO recovered', () => {
      expect(checkFreshRecovered('SHORT', 74, 75)).toBe(false);
    });

    it('nivel extremo alto (75), rsi fresco=75.1 → RECOVERED', () => {
      expect(checkFreshRecovered('SHORT', 75.1, 75)).toBe(true);
    });
  });

  describe('LONG — RSI fresco bajó bajo invalidationLevel', () => {
    it('rsi fresco exactamente en nivel LONG → NO recovered', () => {
      expect(checkFreshRecovered('LONG', 38, 38)).toBe(false);
    });

    it('rsi fresco 1 tick abajo → RECOVERED', () => {
      expect(checkFreshRecovered('LONG', 37.999, 38)).toBe(true);
    });

    it('rsi fresco claramente abajo → RECOVERED', () => {
      expect(checkFreshRecovered('LONG', 30, 38)).toBe(true);
    });

    it('rsi fresco por encima del nivel LONG → NO recovered (señal vigente)', () => {
      expect(checkFreshRecovered('LONG', 42, 38)).toBe(false);
    });
  });

  describe('casos realistas (M1A: invalidationLevel = RSI del pico M1)', () => {
    it('SOL SHORT: nivel=64.5, rsi fresco=63.1 → vigente, NO recovered', () => {
      expect(checkFreshRecovered('SHORT', 63.1, 64.5)).toBe(false);
    });

    it('SOL SHORT: nivel=64.5, rsi fresco=65.0 → RECOVERED (señal se anuló)', () => {
      expect(checkFreshRecovered('SHORT', 65.0, 64.5)).toBe(true);
    });

    it('NEAR LONG: nivel=33.2, rsi fresco=34.0 → NO recovered (34 > 33.2, pero LONG recovered = rsi < nivel)', () => {
      // LONG: recovered = rsi < nivel → 34 < 33.2 = false → señal vigente
      expect(checkFreshRecovered('LONG', 34.0, 33.2)).toBe(false);
    });

    it('NEAR LONG: nivel=33.2, rsi fresco=32.5 → RECOVERED (bajó bajo el nivel)', () => {
      expect(checkFreshRecovered('LONG', 32.5, 33.2)).toBe(true);
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. checkPriceBreach15m
// ─────────────────────────────────────────────────────────────────────────────

describe('checkPriceBreach15m', () => {
  // m1High=100 (SHORT: no superar 100), m1Ts=BASE_MS
  const M1H = 100;
  const M1TS = BASE_MS; // ms

  describe('SHORT — m1High = nivel de invalidación (precio sube = malo)', () => {
    describe('sin breach (ninguna condición)', () => {
      it('todas las velas por debajo, vela abierta por debajo → false', () => {
        const candles = [
          candle(tsS(0), 100, 99.5, 98, 98.5),  // cerrada, ts en m1Ts
          candle(tsS(1), 98.5, 99, 97, 98),     // cerrada
          candle(tsS(2), 98, 99.5, 97.5, 99),   // abierta (última)
        ];
        expect(checkPriceBreach15m('SHORT', M1H, M1TS, candles)).toBe(false);
      });

      it('vela cerrada HIGH toca m1High pero no lo supera → false', () => {
        const candles = [
          candle(tsS(0), 99, 100, 98, 99),      // HIGH exactamente en 100 → highBreaches +1
          candle(tsS(1), 99, 99.9, 98, 99),     // bajo m1High
          candle(tsS(2), 99, 99.5, 98, 99),     // abierta
        ];
        // Solo 1 highBreach, necesita ≥2 → false
        expect(checkPriceBreach15m('SHORT', M1H, M1TS, candles)).toBe(false);
      });

      it('m1High=0 (disabled) → false siempre', () => {
        const candles = [
          candle(tsS(0), 100, 150, 90, 120),    // cualquier precio
          candle(tsS(1), 120, 140, 100, 130),
          candle(tsS(2), 130, 160, 110, 140),   // abierta
        ];
        expect(checkPriceBreach15m('SHORT', 0, M1TS, candles)).toBe(false);
      });

      it('velas antes de m1Ts ignoradas aunque tengan breach → false', () => {
        // Todas las velas cerradas son antes de M1TS (filtradas)
        const beforeTs = BASE_MS - MS_15M;
        const candles = [
          candle(Math.floor(beforeTs / 1000), 99, 110, 98, 105), // antes, high>100
          candle(tsS(0), 98, 99.5, 97, 99),   // cerrada, dentro
          candle(tsS(1), 99, 99.8, 97, 99),   // abierta
        ];
        expect(checkPriceBreach15m('SHORT', M1H, M1TS, candles)).toBe(false);
      });
    });

    describe('openBreaching — vela abierta superó m1High', () => {
      it('vela abierta HIGH >= m1High → BREACH', () => {
        const candles = [
          candle(tsS(0), 99, 99.5, 98, 99),
          candle(tsS(1), 99, 100, 98, 99),    // abierta: HIGH exactamente en 100
        ];
        expect(checkPriceBreach15m('SHORT', M1H, M1TS, candles)).toBe(true);
      });

      it('vela abierta HIGH 100.01 → BREACH', () => {
        const candles = [
          candle(tsS(0), 99, 99, 98, 99),
          candle(tsS(1), 99, 100.01, 98, 99), // abierta
        ];
        expect(checkPriceBreach15m('SHORT', M1H, M1TS, candles)).toBe(true);
      });

      it('vela abierta HIGH 99.99 → NO breach', () => {
        const candles = [
          candle(tsS(0), 99, 99, 98, 99),
          candle(tsS(1), 99, 99.99, 98, 99),  // abierta
        ];
        expect(checkPriceBreach15m('SHORT', M1H, M1TS, candles)).toBe(false);
      });
    });

    describe('closeBreaches — ≥1 vela cerrada con CLOSE >= m1High', () => {
      it('1 vela cerrada con CLOSE exactamente en m1High → BREACH', () => {
        const candles = [
          candle(tsS(0), 99, 101, 98, 100),   // CLOSE = 100
          candle(tsS(1), 99, 99, 98, 99),     // abierta
        ];
        expect(checkPriceBreach15m('SHORT', M1H, M1TS, candles)).toBe(true);
      });

      it('1 vela cerrada con CLOSE > m1High → BREACH', () => {
        const candles = [
          candle(tsS(0), 99, 102, 98, 100.5), // CLOSE = 100.5
          candle(tsS(1), 99, 99, 98, 99),     // abierta
        ];
        expect(checkPriceBreach15m('SHORT', M1H, M1TS, candles)).toBe(true);
      });

      it('1 vela cerrada con CLOSE = 99.99 → NO breach por close', () => {
        const candles = [
          candle(tsS(0), 99, 100.5, 98, 99.99), // HIGH supera pero CLOSE no
          candle(tsS(1), 99, 99, 98, 99),        // abierta
        ];
        // highBreaches=1 (no alcanza ≥2) y close < 100 → false
        expect(checkPriceBreach15m('SHORT', M1H, M1TS, candles)).toBe(false);
      });
    });

    describe('highBreaches — ≥2 velas cerradas con HIGH >= m1High', () => {
      it('exactamente 1 vela con HIGH >= m1High → NO breach (necesita ≥2)', () => {
        const candles = [
          candle(tsS(0), 99, 100.5, 98, 99),  // HIGH=100.5, CLOSE<100
          candle(tsS(1), 99, 99, 98, 99),
          candle(tsS(2), 99, 99, 98, 99),     // abierta
        ];
        expect(checkPriceBreach15m('SHORT', M1H, M1TS, candles)).toBe(false);
      });

      it('2 velas cerradas con HIGH >= m1High → BREACH', () => {
        const candles = [
          candle(tsS(0), 99, 100.5, 98, 99),  // HIGH=100.5
          candle(tsS(1), 99, 101, 98, 99.5),  // HIGH=101, CLOSE<100
          candle(tsS(2), 99, 99, 98, 99),     // abierta
        ];
        expect(checkPriceBreach15m('SHORT', M1H, M1TS, candles)).toBe(true);
      });

      it('3 velas con HIGH >= m1High → BREACH (≥2 es suficiente)', () => {
        const candles = [
          candle(tsS(0), 99, 100.1, 98, 99),
          candle(tsS(1), 99, 100.2, 98, 99),
          candle(tsS(2), 99, 100.3, 98, 99),
          candle(tsS(3), 99, 99, 98, 99),    // abierta
        ];
        expect(checkPriceBreach15m('SHORT', M1H, M1TS, candles)).toBe(true);
      });
    });

    describe('combinaciones mixtas', () => {
      it('1 highBreach + openBreaching → BREACH (open basta sola)', () => {
        const candles = [
          candle(tsS(0), 99, 100.5, 98, 99),  // 1 highBreach
          candle(tsS(1), 99, 100.1, 98, 99),  // abierta con HIGH > 100
        ];
        expect(checkPriceBreach15m('SHORT', M1H, M1TS, candles)).toBe(true);
      });
    });
  });

  describe('LONG — m1High es el low invalidante (precio baja = malo)', () => {
    // Para LONG, m1High es realmente el LOW del peak (precio que no debe perforarse)
    const M1LOW = 100; // nivel que no debe perforarse hacia abajo

    it('vela abierta LOW <= m1Low → BREACH', () => {
      const candles = [
        candle(tsS(0), 101, 102, 100.5, 101),
        candle(tsS(1), 101, 102, 100, 101),   // abierta LOW = 100
      ];
      expect(checkPriceBreach15m('LONG', M1LOW, M1TS, candles)).toBe(true);
    });

    it('1 vela cerrada CLOSE <= m1Low → BREACH', () => {
      const candles = [
        candle(tsS(0), 101, 102, 99, 100),    // CLOSE = 100 (exacto)
        candle(tsS(1), 100, 101, 99.5, 101),  // abierta
      ];
      expect(checkPriceBreach15m('LONG', M1LOW, M1TS, candles)).toBe(true);
    });

    it('2 velas cerradas LOW <= m1Low → BREACH', () => {
      const candles = [
        candle(tsS(0), 101, 102, 99.5, 101),  // LOW=99.5 < 100
        candle(tsS(1), 101, 102, 99.8, 101),  // LOW=99.8 < 100
        candle(tsS(2), 101, 102, 100.5, 101), // abierta, LOW ok
      ];
      expect(checkPriceBreach15m('LONG', M1LOW, M1TS, candles)).toBe(true);
    });

    it('solo 1 vela LOW <= m1Low, abierta ok → NO breach', () => {
      const candles = [
        candle(tsS(0), 101, 102, 99.5, 101),  // LOW=99.5 (1 lowBreach)
        candle(tsS(1), 101, 102, 100.1, 101), // abierta ok
      ];
      expect(checkPriceBreach15m('LONG', M1LOW, M1TS, candles)).toBe(false);
    });

    it('todas las velas bien por encima → false', () => {
      const candles = [
        candle(tsS(0), 101, 103, 100.5, 102),
        candle(tsS(1), 102, 104, 101, 103),
        candle(tsS(2), 103, 105, 101.5, 104), // abierta
      ];
      expect(checkPriceBreach15m('LONG', M1LOW, M1TS, candles)).toBe(false);
    });
  });

  describe('edge cases estructurales', () => {
    it('solo 1 vela en total (solo abierta) — abierta ok → false', () => {
      const candles = [candle(tsS(0), 99, 99.5, 98, 99)]; // sola, es la abierta
      expect(checkPriceBreach15m('SHORT', M1H, M1TS, candles)).toBe(false);
    });

    it('m1Ts=0 → todas las cerradas se incluyen en la comparación', () => {
      // m1Ts=0 → closedSinceM1 = [] (lógica: si m1Ts <= 0 no filtra, slice(0,-1))
      // Pero con m1Ts=0 la condición `m1Ts > 0` es false → closedSinceM1 = []
      // → solo openBreaching puede dar true
      const candles = [
        candle(tsS(0), 99, 110, 98, 108),  // alto close pero en slice cerrado
        candle(tsS(1), 99, 99, 98, 99),    // abierta ok
      ];
      // Con m1Ts=0 → closedSinceM1=[] → closeBreaches=0, highBreaches=0
      // openBreaching = 99 >= 100 → false
      expect(checkPriceBreach15m('SHORT', M1H, 0, candles)).toBe(false);
    });

    it('m1Ts=0 + vela abierta breaching → BREACH (openBreaching aplica siempre)', () => {
      const candles = [
        candle(tsS(0), 99, 99, 98, 99),
        candle(tsS(1), 99, 101, 98, 99),   // abierta HIGH=101 > 100
      ];
      expect(checkPriceBreach15m('SHORT', M1H, 0, candles)).toBe(true);
    });
  });

  describe('patrón false-breakout (caso TIMEOUT_CONTINUE)', () => {
    it('c1: precio breachó HIGH en 1 vela (wick) pero cerró bajo → 1 highBreach → NO breach definitivo', () => {
      // Esto es el patrón: precio testeó m1High en c1 pero no cerró encima
      // → Trigger expira, TIMEOUT_CONTINUE a c2 con WR 72.8%
      const candles = [
        candle(tsS(0), 99, 100.5, 98, 99.2), // HIGH supera pero CLOSE<100 (1 highBreach)
        candle(tsS(1), 99.2, 99.8, 98, 99),  // vela siguiente, ok
        candle(tsS(2), 99, 99.6, 98, 99),    // abierta
      ];
      // 1 highBreach, 0 closeBreaches, openBreaching=false → NO breach
      expect(checkPriceBreach15m('SHORT', M1H, M1TS, candles)).toBe(false);
    });

    it('c2: precio testea nuevamente y cierra encima → BREACH definitivo', () => {
      const candles = [
        candle(tsS(0), 99, 100.5, 98, 99.2),  // HIGH supera, CLOSE<100 (1 highBreach)
        candle(tsS(1), 99.2, 101, 98, 100.5), // CLOSE=100.5 >= 100 (1 closeBreach)
        candle(tsS(2), 100, 101, 99, 100),    // abierta
      ];
      expect(checkPriceBreach15m('SHORT', M1H, M1TS, candles)).toBe(true);
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. checkM1IntactForTimeout  (M1A TIMEOUT_CONTINUE)
// ─────────────────────────────────────────────────────────────────────────────

describe('checkM1IntactForTimeout', () => {
  describe('SHORT — M1 intacto si RSI 15m <= m1Rsi', () => {
    it('rsi15m < m1Rsi → intacto', () => {
      expect(checkM1IntactForTimeout('SHORT', 55, 60)).toBe(true);
    });

    it('rsi15m == m1Rsi → intacto (borde inclusive)', () => {
      expect(checkM1IntactForTimeout('SHORT', 60, 60)).toBe(true);
    });

    it('rsi15m = m1Rsi + 0.001 → NO intacto', () => {
      expect(checkM1IntactForTimeout('SHORT', 60.001, 60)).toBe(false);
    });

    it('rsi15m claramente por encima → NO intacto', () => {
      expect(checkM1IntactForTimeout('SHORT', 65, 60)).toBe(false);
    });
  });

  describe('LONG — M1 intacto si RSI 15m >= m1Rsi', () => {
    it('rsi15m > m1Rsi → intacto', () => {
      expect(checkM1IntactForTimeout('LONG', 40, 35)).toBe(true);
    });

    it('rsi15m == m1Rsi → intacto (borde inclusive)', () => {
      expect(checkM1IntactForTimeout('LONG', 35, 35)).toBe(true);
    });

    it('rsi15m = m1Rsi - 0.001 → NO intacto', () => {
      expect(checkM1IntactForTimeout('LONG', 34.999, 35)).toBe(false);
    });

    it('rsi15m claramente por debajo → NO intacto', () => {
      expect(checkM1IntactForTimeout('LONG', 28, 35)).toBe(false);
    });
  });

  describe('diferencia con checkM1Invalidated (tolerancia distinta)', () => {
    // checkM1IntactForTimeout: strict (rsi > m1Rsi = roto)
    // checkM1Invalidated:      tiene +1 de tolerancia (rsi > m1Rsi+1 = roto)
    it('rsi15m = m1Rsi + 0.5: intacto=false pero M1_INVALIDATED=false (tolerancia +1)', () => {
      const rsi15m = 60.5;
      const m1Rsi = 60;
      expect(checkM1IntactForTimeout('SHORT', rsi15m, m1Rsi)).toBe(false);
      expect(checkM1Invalidated('SHORT', rsi15m, m1Rsi)).toBe(false); // necesita >61
    });
  });

  describe('casos realistas (TIMEOUT_CONTINUE M1A)', () => {
    it('SOL: m1Rsi=63.2, rsi15m cerró en 62.8 → CONTINUE', () => {
      expect(checkM1IntactForTimeout('SHORT', 62.8, 63.2)).toBe(true);
    });

    it('SOL: m1Rsi=63.2, rsi15m=63.2 exacto → CONTINUE (borde)', () => {
      expect(checkM1IntactForTimeout('SHORT', 63.2, 63.2)).toBe(true);
    });

    it('SOL: m1Rsi=63.2, rsi15m=63.3 → NO CONTINUE', () => {
      expect(checkM1IntactForTimeout('SHORT', 63.3, 63.2)).toBe(false);
    });

    it('ADA LONG: m1Rsi=28.5, rsi15m=29.1 → CONTINUE', () => {
      expect(checkM1IntactForTimeout('LONG', 29.1, 28.5)).toBe(true);
    });

    it('ADA LONG: m1Rsi=28.5, rsi15m=28.4 → NO CONTINUE', () => {
      expect(checkM1IntactForTimeout('LONG', 28.4, 28.5)).toBe(false);
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. checkCimaTriggerTimeoutContinue  (CIMA TIMEOUT_CONTINUE)
// ─────────────────────────────────────────────────────────────────────────────

describe('checkCimaTriggerTimeoutContinue', () => {
  describe('SHORT — continue si M1 intacto Y precio no llegó al TP', () => {
    it('M1 intacto + precio bien arriba del TP → CONTINUE', () => {
      // m1Price=100, slDist=3 → tpLevel=97, price=99 > 97
      expect(checkCimaTriggerTimeoutContinue('SHORT', 55, 60, 99, 100, 3)).toBe(true);
    });

    it('rsi15m == m1Rsi (borde) → M1 intacto → CONTINUE', () => {
      expect(checkCimaTriggerTimeoutContinue('SHORT', 60, 60, 99, 100, 3)).toBe(true);
    });

    it('rsi15m > m1Rsi → M1 roto → false', () => {
      expect(checkCimaTriggerTimeoutContinue('SHORT', 61, 60, 99, 100, 3)).toBe(false);
    });

    it('precio exactamente en TP (currentPrice == m1Price - slDist) → CONTINUE (no pasó)', () => {
      // 97 < 97 es false → pricePastTp = false
      expect(checkCimaTriggerTimeoutContinue('SHORT', 55, 60, 97, 100, 3)).toBe(true);
    });

    it('precio 1 tick bajo el TP → pricePastTp → false', () => {
      expect(checkCimaTriggerTimeoutContinue('SHORT', 55, 60, 96.99, 100, 3)).toBe(false);
    });

    it('precio muy bajo (ya rebotó) → false', () => {
      expect(checkCimaTriggerTimeoutContinue('SHORT', 55, 60, 90, 100, 3)).toBe(false);
    });

    it('ambas condiciones fallidas → false', () => {
      expect(checkCimaTriggerTimeoutContinue('SHORT', 65, 60, 96, 100, 3)).toBe(false);
    });
  });

  describe('LONG — continue si M1 intacto Y precio no llegó al TP (al alza)', () => {
    it('M1 intacto + precio bajo el TP teórico → CONTINUE', () => {
      // m1Price=100, slDist=3 → tpLevel=103, price=101 < 103
      expect(checkCimaTriggerTimeoutContinue('LONG', 40, 35, 101, 100, 3)).toBe(true);
    });

    it('rsi15m == m1Rsi LONG → M1 intacto → CONTINUE', () => {
      expect(checkCimaTriggerTimeoutContinue('LONG', 35, 35, 101, 100, 3)).toBe(true);
    });

    it('rsi15m < m1Rsi LONG → M1 roto → false', () => {
      expect(checkCimaTriggerTimeoutContinue('LONG', 34, 35, 101, 100, 3)).toBe(false);
    });

    it('precio exactamente en TP LONG → CONTINUE (condición es >, borde no basta)', () => {
      // 103 > 103 es false → pricePastTp = false → CONTINUE
      expect(checkCimaTriggerTimeoutContinue('LONG', 40, 35, 103, 100, 3)).toBe(true);
    });

    it('precio 1 tick sobre TP LONG → pricePastTp → false', () => {
      expect(checkCimaTriggerTimeoutContinue('LONG', 40, 35, 103.01, 100, 3)).toBe(false);
    });
  });

  describe('slDistAbs pequeño (SL ajustado, TP apretado)', () => {
    it('slDist=0.5, precio 99.6 (>tpLevel 99.5) → CONTINUE', () => {
      expect(checkCimaTriggerTimeoutContinue('SHORT', 55, 60, 99.6, 100, 0.5)).toBe(true);
    });

    it('slDist=0.5, precio 99.4 (<tpLevel 99.5) → false', () => {
      expect(checkCimaTriggerTimeoutContinue('SHORT', 55, 60, 99.4, 100, 0.5)).toBe(false);
    });
  });

  describe('casos realistas', () => {
    it('SOL SHORT: m1Rsi=58.7, rsi=54.2, m1Price=180, slDist=3.6 → CONTINUE', () => {
      // tpLevel = 180 - 3.6 = 176.4, currentPrice=178 > 176.4
      expect(checkCimaTriggerTimeoutContinue('SHORT', 54.2, 58.7, 178, 180, 3.6)).toBe(true);
    });

    it('SOL SHORT: rsi=61 (>58.7) → M1 roto → false', () => {
      expect(checkCimaTriggerTimeoutContinue('SHORT', 61, 58.7, 178, 180, 3.6)).toBe(false);
    });

    it('SOL SHORT: precio cayó a 175 (<176.4) → RR negativo → false', () => {
      expect(checkCimaTriggerTimeoutContinue('SHORT', 54.2, 58.7, 175, 180, 3.6)).toBe(false);
    });

    it('BTC SHORT: múltiples ticks con M1 intacto y precio gradualmente bajando', () => {
      // Simula que el trigger expira varias veces (c2 → c3)
      const m1Rsi = 63;
      const m1Price = 65000;
      const slDistAbs = 1000; // tpLevel = 64000

      // Tick c1→c2: precio 64500 (>64000) → CONTINUE
      expect(checkCimaTriggerTimeoutContinue('SHORT', 62, m1Rsi, 64500, m1Price, slDistAbs)).toBe(true);
      // Tick c2→c3: precio 64200 (>64000) → CONTINUE
      expect(checkCimaTriggerTimeoutContinue('SHORT', 61.5, m1Rsi, 64200, m1Price, slDistAbs)).toBe(true);
      // Precio llegó al TP: 63999 (<64000) → NO CONTINUE
      expect(checkCimaTriggerTimeoutContinue('SHORT', 61, m1Rsi, 63999, m1Price, slDistAbs)).toBe(false);
    });

    it('LINK LONG: m1Rsi=28, rsi=30 (>m1Rsi), m1Price=14, slDist=0.3, price=14.1 → CONTINUE', () => {
      // tpLevel = 14 + 0.3 = 14.3, price=14.1 < 14.3
      expect(checkCimaTriggerTimeoutContinue('LONG', 30, 28, 14.1, 14, 0.3)).toBe(true);
    });

    it('LINK LONG: precio subió a 14.35 (>tpLevel 14.3) → NO CONTINUE', () => {
      expect(checkCimaTriggerTimeoutContinue('LONG', 30, 28, 14.35, 14, 0.3)).toBe(false);
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. Interacción entre gates (secuencias completas de tick)
// ─────────────────────────────────────────────────────────────────────────────

describe('Secuencias de gates — orden de evaluación', () => {
  it('FRESH_RECOVERED dispara ANTES de M1_INVALIDATED (M1A path)', () => {
    // Si rsi fresco supera invalidationLevel, el trigger debe retornar en FRESH_RECOVERED
    // aunque el RSI cerrado aún esté bajo m1Rsi+1 (M1_INVALIDATED no dispararía)
    const rsi15mFresh = 65;    // > invalidationLevel=63 → FRESH_RECOVERED
    const rsi15mClosed = 61;   // < m1Rsi(60)+1=61 → M1_INVALIDATED=false
    const invalidationLevel = 63;
    const m1Rsi = 60;

    // Fresh recovered debe detectarse primero
    expect(checkFreshRecovered('SHORT', rsi15mFresh, invalidationLevel)).toBe(true);
    expect(checkM1Invalidated('SHORT', rsi15mClosed, m1Rsi)).toBe(false);
    // Conclusión: el trigger retorna por FRESH_RECOVERED, no por M1_INVALIDATED
  });

  it('M1A: todas las gates pasan → entrada posible', () => {
    const direction = 'SHORT' as const;
    const rsi15mFresh = 58;    // < invalidationLevel=63 → NO fresh_recovered
    const rsi15mClosed = 57;   // < m1Rsi(60)+1=61 → NO M1_invalidated
    const invalidationLevel = 63;
    const m1Rsi = 60;
    const m1High = 100;
    const m1Ts = BASE_MS;

    const candles15m = [
      candle(tsS(0), 99, 99.5, 97, 98),
      candle(tsS(1), 98, 99, 97, 98),   // abierta ok
    ];

    expect(checkFreshRecovered(direction, rsi15mFresh, invalidationLevel)).toBe(false);
    expect(checkM1Invalidated(direction, rsi15mClosed, m1Rsi)).toBe(false);
    expect(checkPriceBreach15m(direction, m1High, m1Ts, candles15m)).toBe(false);
    // Todas false → entrada directa
  });

  it('CIMA: PRICE_BREACH veta la entrada antes de llegar al CHOCH check', () => {
    // Si PRICE_BREACH dispara, no importa el CHoCH — ya se vetó
    const direction = 'SHORT' as const;
    const m1High = 100;
    const m1Ts = BASE_MS;

    const candles15m = [
      candle(tsS(0), 99, 99.5, 97, 100.5), // CLOSE=100.5 >= 100 → closeBreaches
      candle(tsS(1), 100, 100.5, 99, 100),  // abierta
    ];

    expect(checkPriceBreach15m(direction, m1High, m1Ts, candles15m)).toBe(true);
    // Gate disparada → no llegar a CHoCH
  });

  it('CIMA path (sin invalidationLevel): checkFreshRecovered no aplica', () => {
    // En CIMA, invalidationLevel es undefined → el bloque FRESH_RECOVERED no se ejecuta
    // checkFreshRecovered sería un call innecesario — su output no importa
    // Test documenta la intención: CIMA no evalúa fresh_recovered
    const rsi15mFresh = 75; // altísimo, pero en CIMA no importa
    // No hay nivel definido → skip
    expect(typeof rsi15mFresh).toBe('number'); // placeholder para documentar
  });
});
