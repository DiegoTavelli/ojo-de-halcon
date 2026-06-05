# Capa 3 — "La Lupa" (Calidad del Pico M1/L1)

## Estado: VALIDADA ✅ — pendiente implementación

**Función:** dada una señal M1/M2 detectada por Capa 2, evaluar su calidad intrínseca
antes de autorizar la entrada. No detecta el pico — lo examina.

**Pre-requisito:** Capa 0 activa (4h BEAR+NEUTRAL) + Capa 1 activa (S1_1h=BULL o NEUTRAL)
+ Capa 2 detectó un pico M1 o M2.

---

## Por qué existe esta capa (y no está dentro de Capa 2)

Capa 2 responde: **¿cuál es el mecanismo de entrada?** (M1 agresivo / M2 confirmado)
Capa 3 responde: **¿qué tan buena es esta señal en particular?**

Son preguntas distintas. Capa 2 es estructural (Wyckoff timing). Capa 3 es probabilística
(IC quality del pico específico). La distinción importa porque en producción se pueden
tener señales M1 con IC muy diferente según el contexto del pico.

---

## Base literaria

### Cardwell (1994) — RSI Range Shift

En un downtrend, el RSI oscila en un rango comprimido: **20–60** (no 30–70 como asumía Wilder).
En un uptrend oscila en **40–80**.

Consecuencia directa para la Capa 3:
- Dentro de una ventana 4h BEAR, el RSI 15m en el rally (Capa 1 activa) tiene un **techo natural ~60-65**
- Cuando el RSI alcanza 65–75 en ese contexto, está empujando contra el techo del rango bajista
- Cuando llega a 75+, está en zona de agotamiento extremo para un downtrend

Esto explica empíricamente por qué el RSI height del pico tiene predictividad creciente:
el RSI *no debería* llegar ahí en un downtrend sano — cuando lo hace, la distribución
está sobreextendida y la reversión es más probable.

### Cardwell (1994) — Negative Reversal

En downtrend: RSI hace higher high pero precio hace lower high o equal high.
Eso confirma que la tesis bajista sigue activa a pesar del impulso del rally.

Este patrón es el fundamento literario del candidato A (divergencia precio/RSI) que probamos.
Los datos mostraron que A solo no aporta WR — probablemente porque sin el contexto del
range shift (RSI height), la divergencia puede ocurrir en cualquier zona del rango.

### Wilder (1978) — Failure Swing

El pico M1 ya implementa el failure swing de Wilder (RSI peak + declining = distribución).
La Lupa agrega la pregunta: ¿*qué tan fuerte* fue ese failure swing?

---

## Hallazgos validados (OPUSDT 2022–2026, N=3255 picos)

### Hallazgo 1 — RSI height del pico es el mejor predictor disponible

Dentro de ventana Capa 0+1 activa, WR SHORT a 4 velas 15m por altura del pico:

| Zona RSI del pico | N | WR |
|---|---|---|
| 60–65 | ~1800 | ~77% |
| 65–70 | ~900 | ~82% |
| 70–75 | ~400 | ~88% |
| **75+** | **76** | **93.4%** |
| Base (sin filtro) | 3255 | 80.1% |

**Interpretación Cardwell:** RSI 75+ en downtrend = intento extremo de romper el techo
del rango bajista. La falla en ese intento (el pico cede) tiene muy alta probabilidad
de continuación bajista.

**Nota de robustez:** N=76 para RSI 75+ es moderado. El patrón es consistente con la teoría
pero requiere más datos (validación multi-símbolo) antes de ser condición de producción.

### Hallazgo 2 — Candidatos A/B/C descartados (con datos)

Probados en todas las combinaciones:

| Filtro | Resultado |
|---|---|
| A: divergencia precio/RSI | WR baja vs base — descartado |
| B: CLV bearish en el pico | WR baja vs base — descartado |
| C: volumen >1.1× avg14 | +2.3pp vs base — marginal |
| Combinaciones A+B, A+C, B+C, ABC | No superan C solo |

La razón más probable: A y B son señales de vela única que sin el contexto del
range shift pierden discriminación. El RUNE 06/04 (RSI 27, sin range shift) tenía CLV
bearish y cayó igual — sin context, CLV es ruido.

---

## Hipótesis pendientes de validación

### H1 — RSI ceiling persistence (Cardwell aplicado)

> Cuántas velas 15m del rally actual pasaron con RSI > 55 (techo del rango bajista)

```
bars_above_55 = count de velas consecutivas con RSI > 55
                antes del pico M1 actual
```

**Hipótesis:** más tiempo en el techo = más distribución acumulada = mayor WR

Relacionado con el concepto de "rounded top" vs "sharp spike":
- Sharp spike: RSI sube rápido a 65+ y cae → distribución rápida, puede seguir
- Rounded top: RSI pasa 5-8 velas sobre 55 → distribución sostenida, más confiable

### H2 — Peak count en el rally (Cardwell negative reversal aplicado)

> Cuántos picos RSI > 55 tiene el rally actual antes del pico M1 detectado

```
peak_count = número de maximos locales RSI > 55
             en las últimas 20 velas 15m
```

**Hipótesis:** peak_count >= 2 con último pico no superior al previo (negative reversal)
= confirmación de distribución = WR > primer pico solo

Este patrón es el que describe visualmente "entrada suprema" en los charts de AVAX/SOL/OP:
la última de una serie de intentos fallidos de romper el techo.

### H3 — RSI de referencia de la sesión (rango dinámico)

> En vez de threshold fijo (75), usar el RSI máximo de la ventana 4h activa como referencia

```
rsi_ceiling_distance = max_rsi_in_window - rsi_current_peak
```

Si el pico actual está cerca del techo histórico de esa ventana → distribución más avanzada.

---

## Pendientes de test

- [ ] Test H1: `bars_above_55` vs WR en OPUSDT (ventanas Capa 0+1 activas)
- [ ] Test H2: `peak_count` vs WR — ¿peak N=2 mejor que N=1?
- [ ] Test RSI height en SOLUSDT y NEARUSDT (validar que el patrón es multi-símbolo)
- [ ] Combinar RSI height × peak_count → ¿IC aditivo o redundante?
- [ ] Calcular IC formal (no solo WR) con señal binaria de cada hipótesis

---

## Relación con el IC Score 4h

Hipótesis no testada: en ventanas con IC Score 4h muy fuerte (MACD hist muy negativo),
el primer pico M1 es suficiente aunque sea en RSI 60–65. En ventanas con IC Score moderado,
se necesita RSI 70+ o peak_count >= 2.

Si se valida: el IC Score 4h selecciona el threshold de Capa 3, no solo el mecanismo M1/M2.

---

## Script de referencia

`scripts/backtesting/pilar2-direccional/ema-bb-compare/ic-matrix-capa3-15m.cjs`

Resultados raw: OPUSDT 2022–2026, ventanas Capa 0+1 activas, 3255 picos detectados.
