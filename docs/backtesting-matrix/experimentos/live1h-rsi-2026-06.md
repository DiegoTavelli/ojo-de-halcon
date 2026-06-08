# Experimento: Live 1h RSI desde velas 15m
**Fecha:** 2026-06-08  
**Autor:** Diego + Claude  
**Test:** `ic-matrix-live1h-rsi.ts`  
**OOS:** 2024-06-01 → hoy | 15 símbolos

---

## Hipótesis

Computar RSI y S1 de 1h usando velas 15m (RSI-56 ≡ RSI-14 en 1h) permite:
- Filtrar mejor los trades cuando la 1h está alineada (WR más alto)
- Detectar el setup hasta 45 min antes del cierre 1h formal (Grupo B)

## Equivalencias matemáticas (sin lookahead)

| Indicador 1h | Equivalente 15m |
|---|---|
| RSI-14 | RSI-56 |
| EMA-13 | EMA-52 |
| MACD(12,26,9) | MACD(48,104,36) |
| S1 1h | EMA-52 ↑↓ + MACD-hist ↑↓ |

## Grupos de análisis

- **A** — RSI 1h cerrada ≥55 (SHORT) / ≤45 (LONG) en el momento del M1
- **B** — RSI-56 live ≥55 PERO 1h cerrada aún no alcanzó umbral (anticipación pura)
- **C** — Ninguna alineación activa
- **D** — Live 1h alineada (A ∪ B) — filtro completo

## Resultados

| Grupo | Dir | N | WR ±CI95 | PnL@5x | Anticipación |
|---|---|---|---|---|---|
| A (1h cerrada) | SHORT | 2774 | 69.2% ±1.7% | +10130 | — |
| A (1h cerrada) | LONG | 2976 | 69.2% ±1.7% | +10845 | — |
| **B (anticip.)** | **SHORT** | **46** | **91.3% ±8.1%** | **+295** | **≈60m** |
| **B (anticip.)** | **LONG** | **43** | **97.7% ±4.5%** | **+310** | **≈60m** |
| C (sin alin.) | SHORT | 841 | 74.4% ±2.9% | +3620 | — |
| C (sin alin.) | LONG | 765 | 78.7% ±2.9% | +3700 | — |
| D (A∪B) | SHORT | 2820 | 69.6% ±1.7% | +10425 | — |
| D (A∪B) | LONG | 3019 | 69.6% ±1.6% | +11155 | — |

### Consolidado (SHORT + LONG)

| Grupo | N | WR ±CI95 | PnL@5x |
|---|---|---|---|
| A (1h cerrada) | 5750 | 69.2% ±1.2% | +20975 |
| **B (anticip.)** | **89** | **94.4% ±4.8%** | **+605** |
| C (sin alin.) | 1606 | 76.5% ±2.1% | +7320 |
| D (A∪B) | 5839 | 69.6% ±1.2% | +21580 |

## Hallazgos

### 1. Grupo B — WR extraordinario (94.4%, N=89)

Las señales donde RSI-56 ya superó el umbral 55/45 pero la vela 1h cerrada todavía no lo refleja tienen WR **94.4%** con anticipación de 60 minutos promedio.

**Cuidado estadístico:** N=89 con CI95 ±4.8% es prometedor pero no definitivo. Para un filtro operativo se necesitarían más datos o un test con 25 símbolos.

### 2. Grupo C supera Grupo A (76.5% vs 69.2%) — resultado contra-intuitivo

Cuando ninguna alineación 1h está activa, el WR es **mayor** que cuando sí lo está. Posibles interpretaciones:
- El umbral RSI1H_ZONE=55 está sobre-ajustado para este sistema — selecciona señales en pullback extendido donde la corrección ya recorrió mucho
- Las señales del grupo C son más tempranas en el pullback (1h RSI aún bajo), con más recorrido disponible
- FreshGate + S1_4h ya filtra suficientemente bien; exigir RSI 1h ≥55 adicional puede ser redundante o contraproducente

### 3. Grupo D no mejora sobre Grupo A

Agregar el grupo B (live) no mueve el WR consolidado de A significativamente (69.2% → 69.6%). El efecto B es real pero el N es demasiado pequeño vs A para mover la aguja en D.

## Conclusiones

1. **Grupo B — señal real, N insuficiente para producción.** WR 94% con N=89 es estadísticamente significativo pero operativamente pequeño. Requiere test con 25 símbolos para confirmar.

2. **El umbral RSI1H_ZONE=55 no discrimina como se esperaba.** El filtro RSI 1h invierte el WR esperado (C > A). Esto sugiere que el sistema IC Matrix ya captura la alineación 1h de forma implícita via FreshGate, y el umbral RSI 1h adicional puede estar descartando señales válidas.

3. **La anticipación de 60 minutos es real.** El grupo B tiene consistentemente anticip≈60m — llega al setup una vela 1h antes del cierre formal.

## Próximos pasos

1. **Ampliar a 25 símbolos** para consolidar el WR de Grupo B con más N
2. **Investigar Grupo C** — ¿qué tiene de diferente? ¿Son señales más tempranas en el pullback?
3. **H1 Alignment Gate** — propuesto pero requiere definir si es un FILTRO (excluir señales) o un BOOST (aumentar score) dado que C > A
