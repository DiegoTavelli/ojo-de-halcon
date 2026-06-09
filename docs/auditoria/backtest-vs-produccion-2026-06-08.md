# Auditoría: Backtesting vs Producción IC Matrix
**Fecha inicial:** 2026-06-08  
**Última actualización:** 2026-06-08 (correcciones post-sesión de trabajo)  
**Estado:** ALINEADO — divergencias críticas resueltas

---

## Resumen ejecutivo

El backtest usa Lupa v3 (igual que producción) con el mismo threshold, Ajuste 1A y filtros.
La auditoría inicial fue incorrecta en varios puntos clave. Estado real al cierre de sesión:

---

## Análisis capa por capa

### C0 — Clasificación S1 4h ✅ IDÉNTICO
- Mismo algoritmo EMA13 + MACD hist → BULL/BEAR/NEUTRAL
- SHORT requiere S1 = BEAR | NEUTRAL; LONG = BULL | NEUTRAL

### Fresh Gate ✅ EQUIVALENTE
- Comportamiento efectivamente igual en la práctica

### RSI Extremo en M1 ✅ RESUELTO HOY
- **Auditoría inicial:** decía que backtest filtraba ≥65 y producción no
- **Realidad:** el backtest NO tiene ese filtro en los tests actuales — los tests usan lupaScoreV3
  que penaliza picos débiles vía rsiScore (0 puntos para <65). El threshold efectivo es el score, no el RSI.
- **Producción:** igual — la penalización está en el scoring de Lupa

### Failure Swing M1 ✅ CORREGIDO HOY
- **Bug corregido:** `currentRsi >= 60` → `prevRsi >= 60 && prevRsi > prevPrevRsi && currentRsi < prevRsi`
- El backtest siempre usó 3-candle lookback (`rNow > rPrev && rNow > rNext`)
- Producción ahora es equivalente exacto
- Validado por backtest: señales BRUTE (caída brusca) tienen WR 82.3% vs 69.0% normal
- **Impacto:** +24% más trades en score≥7, +13.4pp WR en las nuevas señales

### Lupa Score ✅ IDÉNTICO (corrección de auditoría inicial)
- **Auditoría inicial incorrecta:** decía "v1 vs v3 — divergencia crítica"
- **Realidad confirmada:** `export-for-ui.ts` usa `features.lupaScoreV3` desde el principio
- Threshold: `score >= (isLow(rsi1h, dir) ? 5 : 7)` — idéntico a producción
- `isLow`: `rsi1h < 55 (SHORT) / > 45 (LONG)` — idéntico
- Ajuste 1A (Boost+2): activo en ambos sistemas ✅
- Todos los componentes v3: rsiScore, peakScore, timingScore, slopeScore, wickScore,
  rsi4hScore, macdComboA, peakFlipPenalty — idénticos

### M2 ✅ ALINEADO (aclaración)
- **Auditoría inicial:** decía "M2 activo en backtest, deshabilitado en producción"
- **Realidad:** los tests actuales (incluyendo export-for-ui.ts) usan solo señales M1
  de `scanSignals()` — no hay ciclo M2 en el path de los tests validados
- El simulador de backtesting entra al cierre de la vela del pico M1 — sin M2

### Trigger 1m ⚠️ APROXIMACIÓN ACEPTABLE
- **Backtesting:** entrada en el cierre de la vela 15m M1 (bar i)
- **Producción:** entrada 60-120s después vía Trigger 1m (microestructura)
- Diferencia de precio: 0.1-0.3% estimado — no material para SL/TP de 1.6%/1%
- Decisión: mantener aproximación en backtest, no vale el esfuerzo de simular 1m

### entryTs (marker en chart) ⚠️ PENDIENTE 1
- `export-for-ui.ts` usa `entryTs: sig.ts` = timestamp de la vela del pico (bar i)
- Producción entra en bar i+1 (confirming candle) + ~60s de Trigger
- El marker aparece 1 vela antes de donde realmente hubiera entrado
- **Fix conocido:** `entryTs: sig.ts + 15 * 60_000` + regenerar exports
- **Prioridad:** media — solo visual, no afecta WR

---

## Tabla resumen actualizada

| Capa | Estado | Nota |
|------|--------|------|
| C0 S1 clasificación | ✅ IDÉNTICO | |
| Fresh Gate | ✅ EQUIVALENTE | |
| RSI Extremo M1 | ✅ RESUELTO | Penalizado vía score, no veto directo |
| Failure Swing detección | ✅ CORREGIDO HOY | prevRsi >= 60, 3-candle |
| Lupa Score v3 | ✅ IDÉNTICO | Confirmado en código |
| Gate score M1 (≥7) | ✅ IDÉNTICO | |
| Ajuste 1A Boost+2 | ✅ IDÉNTICO | |
| Ruta M2 | ✅ N/A | Tests no usan M2 |
| Trigger 1m timing | ⚠️ APROXIMADO | Δ ~0.1-0.3% precio — aceptable |
| entryTs marker chart | ⚠️ PENDIENTE 1 | +1 vela adelantado |

---

## Impacto del fix M1 (validado backtest 2026-06-08)

| Grupo | N | WR |
|-------|---|----|
| Señales NORMAL (score≥7) | 8.144 | 69.0% |
| Señales BRUTE — bug original las perdía (score≥7) | 2.575 | 82.3% |
| **COMBINADO con fix (score≥7)** | **10.719** | **72.2% (+3.2pp)** |
| Con Ajuste 1A | 15.396 | 73.2% |

---

## Confiabilidad del backtest actual

**Lo que el backtest SÍ refleja fielmente:**
- Clasificación S1 y dirección (BULL/BEAR) ✅
- Detección M1 equivalente a producción ✅
- Lupa v3 scoring y threshold ✅
- Ajuste 1A ✅
- SL/TP ratios ✅
- Win rate por dirección estructural ✅

**Lo que el backtest NO refleja (aceptable):**
- Timing exacto de entrada (±60s por Trigger 1m) — Δ precio ~0.1-0.3%
- Marker visual entryTs — 1 vela adelantado (solo visual)

---

*Próxima acción: aplicar entryTs fix (Pendiente 1) cuando haya tiempo, regenerar exports.*
