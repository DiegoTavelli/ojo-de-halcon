# Auditoría: Backtesting vs Producción IC Matrix
**Fecha:** 2026-06-08  
**Estado:** DIVERGENCIAS CRÍTICAS DETECTADAS  
**Integridad estimada:** ~45% equivalente

---

## Resumen ejecutivo

El backtesting corre el **modelo v1 legacy**. Producción corre el **modelo v3**. Las diferencias
son suficientemente grandes como para que los resultados del backtesting no sean directamente
extrapolables al comportamiento productivo real en varios aspectos críticos.

---

## Análisis capa por capa

### C0 — Clasificación S1 4h ✅ IDÉNTICO
- Mismo algoritmo EMA13 + MACD hist → BULL/BEAR/NEUTRAL
- SHORT requiere S1 = BEAR | NEUTRAL; LONG = BULL | NEUTRAL
- Riesgo: ninguno

### Fresh Gate ✅ EQUIVALENTE (riesgo bajo)
- **Backtesting:** cuenta hasta 3 velas 1h opuestas consecutivas, requiere ≥2
- **Producción:** verifica las últimas 2 velas 1h cerradas explícitamente
- Comportamiento efectivamente igual en la práctica

### RSI Extremo en M1 ⚠️ DIVERGENCIA ALTA
- **Backtesting:** filtra RSI M1 ≥65 (SHORT) / ≤35 (LONG) — veto activo
- **Producción:** este filtro fue removido (sin comentario en código)
- Consecuencia: producción puede aceptar señales con M1 RSI=61-64 que backtesting rechaza

### Failure Swing M1 (umbral base) ✅ IDÉNTICO
- Mismo umbral: SHORT ≥60 declinando, LONG ≤40 subiendo
- Mismo mecanismo de detección de pico

### Lupa Score ❌ DIVERGENCIA CRÍTICA
| Aspecto | Backtesting v1 | Producción v3 |
|---------|---------------|---------------|
| Score máximo | 6-8 | 13 |
| Componentes | RSI height + peak count + timing | + slope + wick + rsi4h + macdCombo + flipPenalty |
| Gate M1 directo | score ≥ 4 | score ≥ 7 |
| Gate capital ratio | lineal 0.5-1.0 | función no-lineal con boost RSI 1h |

El backtesting **aprueba entradas que producción rechazaría** (score v1=4 vs v3 equivalente <7).
Los capital ratios tampoco son comparables.

### M2 Completo ❌ DIVERGENCIA ALTA
- **Backtesting:** ejecuta ciclo M2 completo: WAITING_PULLBACK → WAITING_M2 → WAITING_BREAK
- **Producción:** M2 deshabilitado. Si score <7 → vuelve a WAITING_M1. No hay ruta M2.
- Consecuencia: algunas entradas en backtesting son M2_CONFIRMED que jamás ocurrirían en prod

### Trigger 1m ⚠️ DIVERGENCIA MEDIA
- **Backtesting:** asume entrada en el cierre de la vela 15m M1 (aproximación)
- **Producción:** tiene `IcMatrixTriggerService` con lógica propia — puede diferir minutos
- Impacto en precio de entrada: potencialmente 0.1-0.3% de diferencia en precio real

### Timestamp de señal ts_signal ❌ DIVERGENCIA CRÍTICA
- **Backtesting:** `ts_signal` = timestamp de cierre de la vela 15m M1
- **Producción:** `ts_signal` = timestamp del último cierre de vela 1h del scanner
- Desfase posible: 0 a 60 minutos entre lo que muestra el chart y lo que ocurrió en prod
- Esto afecta directamente la visualización "entrada en chart" del Backtest UI

---

## Tabla resumen

| Capa | Estado | Severidad |
|------|--------|-----------|
| C0 S1 clasificación | ✅ IDÉNTICO | — |
| Fresh Gate | ✅ EQUIVALENTE | Baja |
| RSI Extremo M1 | ⚠️ Solo en backtest | Alta |
| Failure Swing umbral | ✅ IDÉNTICO | — |
| Lupa Score versión | ❌ v1 vs v3 | **Crítica** |
| Gate score M1 | ❌ ≥4 vs ≥7 | **Crítica** |
| Ruta M2 | ❌ activa vs deshabilitada | Alta |
| Trigger 1m timing | ⚠️ Aproximado | Media |
| ts_signal origen | ❌ 15m M1 vs 1h scanner | **Crítica** |

---

## Impacto en confiabilidad del backtest actual

**Lo que el backtest SÍ refleja fielmente:**
- Clasificación S1 y dirección de señal (BULL/BEAR)
- Umbral M1 base (≥60/≤40)
- SL/TP ratios (configurados externamente, no dependen del scoring)
- Estadísticas de win rate en términos de dirección estructural

**Lo que el backtest NO refleja:**
- Qué señales pasarían el gate de producción (score v3 ≥7 vs v1 ≥4)
- Cuántas entradas de backtest serían rechazadas en producción (posiblemente 30-40%)
- Timing exacto de entrada (diferencia de hasta 1 hora en ts_signal)
- Capital ratio por operación (v3 tiene boost RSI 1h que v1 no tiene)

---

## Plan de acción recomendado

### Prioridad 1 — Alinear Lupa a v3 (impacto más alto)
Actualizar `backtesting-matrix/framework/` con:
- Score v3: slope + wick + rsi4h + macdCombo + flipPenalty
- Gate M1: threshold ≥7 (igual que producción)
- Capital ratio: función con boost RSI 1h

### Prioridad 2 — Deshabilitar M2 en backtest
Eliminar rutas M2_CONFIRMED del simulador para que solo entre por M1.

### Prioridad 3 — Alinear ts_signal
Usar timestamp cierre vela 1h (origen del scanner), no el 15m M1.

### Prioridad 4 — RSI extremo gate
Decidir si el veto RSI ≥65/≤35 debe activarse en producción también
(actualmente está solo en backtest, lo que significa prod puede entrar más).

---

## Multi-timeframe chart (propuesta UI)

Pendiente de implementar una vez alineados los modelos:
- Botón **4H**: candles 4h + marker en vela donde se emitió la señal IC
- Botón **1H**: candles 1h + marker en el RSI peak M1
- Botón **15M** (actual): entry/TP/SL — ya funciona
- Requiere exportar `matrix-candles-SYMBOL-4h.csv` y `matrix-candles-SYMBOL-1h.csv`

**No implementar hasta tener modelo alineado** — mostraría señales incorrectas.

---

*Próxima auditoría: cuando se actualice el framework de backtesting a v3*
