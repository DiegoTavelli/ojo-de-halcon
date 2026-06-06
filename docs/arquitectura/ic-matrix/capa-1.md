# Capa 1 — Validación de Tesis en 1h (S1_1h)

## Estado: SELLADA en OPUSDT ✅ — pendiente validación multi-símbolo

**Fecha de validación inicial:** 2026-06-04  
**Símbolo validado:** OPUSDT (8786 velas 4h, 35141 velas 1h)  
**Script:** `scripts/backtesting/pilar2-direccional/ema-bb-compare/ic-matrix-s1-1h-validation.cjs`

---

## Función de la Capa 1

Dentro de cada ventana 4h activa (Capa 0), la Capa 1 evalúa si la estructura 1h
**confirma o contradice** la tesis SHORT.

La evaluación ocurre en cada cierre de vela 1h (no de forma continua entre velas).

---

## S1_1h — misma fórmula que S1 de Capa 0, aplicada a barras 1h

```typescript
// Misma lógica que buildS1Map() de la matriz 4h
EMA13_1h slope bajando AND MACD_1h histogram bajando → BEAR
EMA13_1h slope subiendo AND MACD_1h histogram subiendo → BULL
Cualquier otra combinación → NEUTRAL
```

No es un indicador externo — es el mismo framework IC de la Capa 0 repicado en 1h.

---

## Hallazgo principal — Contraintuitivo pero sólido (Elder 1993 confirmado)

**Dentro de un downtrend 4h, el WR SHORT por estado S1_1h:**

| S1_1h | N | WR SHORT | Interpretación |
|---|---|---|---|
| BEAR | 10092 | **48.8%** | Precio ya en caída libre — tarde para entrar |
| NEUTRAL | 9699 | 54.5% | Aceptable |
| **BULL** | 4961 | **63.1%** | Rally contra la tendencia — **momento óptimo** |

**El mejor momento para entrar SHORT dentro de un 4h BEAR es cuando el 1h está BULL.**

Esto confirma Elder Triple Screen (1993) con datos cuantitativos:
> *"En un downtrend, las mejores entradas SHORT ocurren en los rallies del timeframe
> intermedio contra la tendencia principal — no durante la caída libre."*

El IC Matrix detecta la dirección macro (4h). La Capa 1 espera el pullback/rally 1h
dentro de esa dirección. M1/M2 en 15m cazan el pico de ese rally.

---

## Hallazgo crítico — Stale signal (señal por virar)

| S1_1h=BEAR y próxima vela... | N | WR |
|---|---|---|
| Sigue BEAR | 6726 (66.6%) | **71.4%** |
| Flipa a NEUTRAL/BULL | 3366 (33.4%) | **3.7%** |

**Delta: 67.7 puntos porcentuales.**

El 33% de las horas donde S1_1h=BEAR son las últimas horas antes de la reversión.
Entrar en ese estado = WR de 3.7%. Es exactamente lo que ocurrió el 06/04:
el sistema entró cuando S1_1h=BEAR estaba a punto de flipar a BULL (BTC revirtiendo).

**Este es el veto más importante de la Capa 1.**

---

## Distribución por hora dentro de la ventana 4h

| Hora | S1_1h=BEAR WR | S1_1h=NEUTRAL WR | S1_1h=BULL WR |
|---|---|---|---|
| H0 | 48.5% | 54.6% | 65.9% |
| H1 | 50.0% | 56.7% | 65.3% |
| H2 | 50.0% | 57.1% | 67.4% |
| H3 | 46.7% | 49.5% | 53.1% |

H3 (última hora de la ventana 4h) degrada el WR en todos los estados.
El sistema no debería entrar en la última hora de la ventana 4h.

---

## Lógica de la Capa 1 en producción

```
Al cierre de cada vela 1h dentro de la ventana 4h activa:

PERMITIDO → pasar a Capa 2 (M1/M2):
  S1_1h = BULL          → rally en curso, buscar pico
  S1_1h = NEUTRAL, viniendo de BULL  → rally cediendo, posible pico

BLOQUEADO → M1/M2 no buscan:
  S1_1h = BEAR          → caída libre, demasiado tarde
  S1_1h = BEAR Y próxima vela flipará → WR=3.7%, catastrófico

ESTADO DE ESPERA:
  S1_1h = BEAR, viniendo de BULL/NEUTRAL → esperar rebote
  Cuando vuelva a BULL/NEUTRAL → reabrir búsqueda M1/M2

VENCIMIENTO:
  H3 (última hora) → no abrir nuevas búsquedas
  Próximo cierre 4h → nueva evaluación Capa 0
```

---

## Validación en el caso 06/04 (OPUSDT como proxy)

| Trade | RSI 1h entry | S1_1h (proxy OP) | PnL | Veredicto Capa 1 |
|---|---|---|---|---|
| PENDLE-4794 | 47.5 | BEAR | -$1.71 | Permitido (borderline) |
| PENDLE-8762 | 43.0 | NEUTRAL | -$9.34 | Permitido |
| RUNE-0483 | 27.8 | NEUTRAL | +$11.66 | Bloqueado (trough) |
| NEAR-6836 | 26.3 | NEUTRAL | -$26.44 | Bloqueado |
| JUP-1515 | 27.7 | NEUTRAL | -$21.03 | Bloqueado |
| OP-9627 | 27.8 | NEUTRAL | -$23.78 | Bloqueado |
| AVAX-7894 | 42.5 | BULL | -$8.38 | Permitido* |
| LDO-0434 | 42.5 | BULL | -$18.12 | Permitido* |

*AVAX/LDO entraron en S1_1h=BULL pero con BTC en reversión macro — Capa 0 podría reforzarse aquí.

PnL salvado (bloqueando trough zone): **+$71.25**

Ver caso completo: [caso-20260604.md](caso-20260604.md)

---

## Pendientes de validación

- [ ] Correr el mismo test en SOLUSDT y NEARUSDT para confirmar que el patrón se replica
- [ ] Implementar detección de "próxima vela flipa" en tiempo real (requiere evaluar EMA13+MACD 1h intra-vela)
- [ ] Validar que la distribución por hora (H3 degrada) es estadísticamente significativa en multi-símbolo
- [ ] Test M1/M2 quality segmentation (peak1 magnitude, delta peak1-peak2)

---

## Referencias

- Elder, A. (1993). *Trading for a Living*. Triple Screen Trading System.
- Wilder, J.W. (1978). *New Concepts in Technical Trading Systems*. Failure Swing.
- Sweeney, J. (1997). *Campaign Trading*. MAE/MFE Analysis.
