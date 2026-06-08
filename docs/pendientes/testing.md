# Testing — Plan de Tests Unitarios e Integración

> Motor IC Matrix. Sin llamadas a Binance — todo mockeado con candles sintéticas.
> Objetivo: ejercer el flujo productivo al máximo para detectar crashes silenciosos.

---

## Estrategia general

**No tests unitarios por función aislada.**
Tests de **flujo completo** con candles sintéticas diseñadas para ejercer un path específico.
Cada test construye 100-300 candles 15m con propiedades controladas y verifica el resultado end-to-end.

**Qué se mockea:**
- `fetchCandles` → arrays de velas sintéticas con RSI controlado
- `BinanceCustomFuturesNewOrder` / `AlgoOrder` → respuestas exitosas fijas
- Lectura/escritura de `capital-state.json` → en memoria

**Qué corre real:**
- `calcWilderRsi`, `detectFailureSwing`, `countRsiPeaks`
- Toda la Lupa v3 (score, breakdown, capitalRatio)
- Toda la máquina de estados de FailureSwingEntry
- Capital reconciler
- Token bucket rate limiter

---

## Casos de prueba prioritarios

### T1 — Máquina de estados: flujo completo limpio
Construir candles donde RSI sube a 63, declina → debe emitir señal con score calculable.
Valida al mismo tiempo: RSI Wilder, detectFailureSwing, countRsiPeaks, Lupa, transición de estado.

### T2 — Invalidación durante Trigger activo
M1 confirmado, Trigger corriendo TTL, RSI 15m sube por encima de M1+2 → Trigger debe abortar y estado resetear.
Caso de crash real si la invalidación no se propaga correctamente.

### T3 — Doble M1: ¿acumula o reemplaza?
RSI → 62 (M1 detectado), declina a 59, vuelve a subir a 65 (nuevo peak).
¿El segundo peak reemplaza el primero o el sistema acumula dos picos?

### T4 — Timeout de ventana exacto en mismo tick que M1
Ventana de espera expira en exactamente el mismo tick que llega el M1.
Race condition potencial si el orden de evaluación no está garantizado.

### T5 — RSI Wilder en condiciones extremas
- Array de precios todos iguales → RSI=50 o indefinido
- Array de exactamente 14 candles (mínimo requerido)
- Array de 13 candles → no debe calcular
- Spike 50% en una vela seguido de flat total

### T6 — Lupa score en bordes del umbral 7
- Combinaciones que suman exactamente 6 (no entra) vs 7 (entra) con cada eje al límite
- `peakFlipPenalty` cuando `barsSinceFlip4h > 8 AND peakCount >= 4` → resta correctamente
- Score 13/13 → capitalRatio no excede 1.0

### T7 — Fresh Gate boundary temporal
- S1 flip en la vela actual vs en la anterior → diferencia de comportamiento
- Flip BULL→BEAR→BULL en 3 velas consecutivas → tercero no debe quedar bloqueado

### T8 — Capital Reconciler bajo estrés
- Binance devuelve posición no registrada en estado local (manual open)
- Posición liquidada por Binance sin cierre del motor → estado no queda corrupto
- Dos símbolos resueltos en el mismo tick (race condition en escritura JSON)

### T9 — Token bucket: burst exacto al límite
- 10 llamadas en 1 segundo → la 11° debe esperar
- Recuperación después del burst: tokens se recargan en intervalo correcto

### T10 — ATR edge cases
- ATR = 0 (flat market 15m) → no debe dividir por cero en cálculo de SL
- ATR extremo (>50% del precio) → SL fuera del rango Binance, debe manejar el error

### T11 — Flood de señales simultáneas
- 10 símbolos llegan a M1 en el mismo scan → capital máximo no debe excederse
- El undécimo símbolo debe ser vetado correctamente por concurrencia

### T12 — ATR dinámico SL/TP simétrico
Verificar que `slPrice = high_M1 + ATR×0.20` y `tpDist = slDist` producen R:R exactamente 1:1
en diferentes niveles de precio (no hay error de redondeo que rompa la simetría).

---

## Estructura de archivos propuesta

```
scripts/motor/src/ic-matrix/__tests__/
├── fixtures/
│   ├── candle-builder.ts     ← helper: construir arrays de candles con RSI target
│   └── mock-binance.ts       ← mock de todas las llamadas a Binance
├── rsi-engine.spec.ts        ← T5: Wilder RSI en extremos
├── failure-swing.spec.ts     ← T1, T3: detectFailureSwing flujos
├── state-machine.spec.ts     ← T2, T4: máquina de estados FailureSwingEntry
├── lupa-score.spec.ts        ← T6: score en bordes
├── fresh-gate.spec.ts        ← T7: Fresh Gate boundary
├── capital-reconciler.spec.ts ← T8: reconciler bajo estrés
├── token-bucket.spec.ts      ← T9: rate limiter
└── executor.spec.ts          ← T10, T11, T12: executor con ATR y concurrencia
```

---

## Herramienta de test

Jest ya está disponible en el motor (NestJS). Correr con:
```bash
cd scripts/motor && npx jest --testPathPattern=ic-matrix
```

---

## Prioridad de implementación

1. `candle-builder.ts` + `mock-binance.ts` — bloquea todo lo demás
2. T1 — flujo limpio (smoke test completo)
3. T2 — invalidación durante Trigger (caso de crash más probable)
4. T5 — RSI en extremos (silently wrong, difícil de detectar sin test)
5. T8 — Capital reconciler (data corruption)
6. Resto en cualquier orden
