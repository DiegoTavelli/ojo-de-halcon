# Pre-Patrones S2 LONG — Framework de Detección Anticipada
## Versión 1.0 — 2026-07-06

> Documento de investigación. Estado: activo — hipótesis en validación.
> Prerequisito: leer `elder-triple-screen-aplicado.md` y `variables-por-capa.md`.

---

## El problema que este documento resuelve

Los gates S2 LONG validados en h155–h159 tienen un dilema estructural:

| Gate | WR | N (15 syms, 19 meses OOS) | Problema |
|---|---|---|---|
| DESCENDING_PEAKS | 71.6% | 74 | N bajo para producción |
| rpr<40 | 52.2% | 634 | WR apenas sobre baseline |
| DP AND rpr<40 | 76.9% | 13 | N inutilizable |

La causa raíz: los shapes RSI (DESCENDING_PEAKS, W_BOTTOM) se detectan DESPUÉS de que
el patrón se completa — necesitan 2+ pivotes confirmados. Cuando el framework los detecta,
el movimiento escalpable ya está a punto de ocurrir o ya ocurrió.

**La solución:** detectar la CONDICIÓN que precede al patrón, no el patrón completo.
Abrir una ventana de tiempo donde el FS 15m puede disparar con alta probabilidad.

---

## Marco teórico — cuatro fuentes convergentes

### 1. Cardwell — RSI Range Rules y Positive Reversal

**Range Rules (2002):**
En un mercado alcista, el RSI oscila entre 40 y 80, NO entre 20 y 80.
- El "oversold" en un uptrend es 40, no 30
- Si el RSI en un uptrend llega a 30, no es "muy oversold" — es "los sellers son consistentes"
- Implicación para nuestro sistema: con S1 LONG activo (4h alcista), un RSI 1h que toca 40-45
  es el oversold legítimo — no hay que esperar 30

**Positive Reversal:**
Precondición: uptrend establecido (= nuestro S1 LONG).
Setup: precio hace higher low mientras RSI hace lower low (típicamente entre 30-50).
Señal: RSI hace lower low pero PRECIO no confirma ese low — el precio vuelve a subir.
Entrada: cuando el RSI bota desde el lower low y empieza a recuperar.

**Traducción a nuestros instrumentos:**
- S1 LONG = uptrend establecido (condición Cardwell satisfecha)
- DESCENDING_PEAKS en 1h = RSI haciendo lower highs (la fase de "pullback en uptrend")
- rpr<40-45 = RSI llegando al piso Cardwell (40 = oversold en bull regime)
- 15m FS dispara = el "lower low" del RSI que Cardwell identifica como Positive Reversal

El pre-patrón de Cardwell se detecta DURANTE la formación de DESCENDING_PEAKS:
después del primer peak decreciente + RSI aproximándose al piso 40.

### 2. Wilder — Bullish Failure Swing como mecanismo de 4 pasos

El FS de Wilder para LONG tiene estructura exacta:
1. RSI cae bajo 30 (oversold) → trough1
2. RSI rebota → forma un peak intermedio (P)
3. RSI retrocede pero NO llega a trough1 → higher low = trough2 (pre-confirmación)
4. RSI supera el peak P → confirmación del FS

**Lo que nuestro FS 15m detecta:** paso 1-2 en miniatura (trough + 5pp de rebote).
**Lo que necesitamos pre-detectar en 1h:** el contexto de que estamos en la fase 1-3,
es decir: ya hubo un trough1 en 1h, ya rebotó (P), y ahora el precio está bajando
hacia trough2 (el "pullback" que precede a la confirmación).

Pre-patrón concreto: en la 1h, si el zigzag muestra valley1 + peak intermedio formados
(el P de Wilder), y el RSI vuelve a bajar desde P hacia la zona del valley1,
estamos en la fase de "pullback hacia trough2". La ventana para el FS 15m es ahora.

### 3. Wyckoff — Spring como evento de Phase C

El Spring ocurre en Phase C de la acumulación:
- Price cae brevemente por debajo del soporte (stop hunt)
- Recuperación rápida con volumen bajo (sellers agotados)
- RSI: divergencia positiva (precio hace lower low, RSI hace higher low o igual)

**Para nuestro scalping:**
- El Spring en 1h = el trough2 de Wilder que NO confirma el trough1
- El Spring en 15m = exactamente lo que detecta nuestro FS 15m
- La pre-detección: cuando la 1h muestra que el soporte RSI fue testeado + volumen
  decreciente en la baja = Spring probable en las próximas 1-3 barras

Señal pre-Spring observable ANTES de que ocurra:
1. RSI 1h en zona 38-48 (Cardwell's bull oversold)
2. Volumen de las últimas 2 barras bajando vs las 2 anteriores (sellers agotando)
3. Precio cercanno a EMA 4h (soporte Elder) = punto de rebote institucional

### 4. Perspectiva Institucional — Smart Money en crypto

Los institucionales no entran en patrones completos — entran en CONDICIONES:
- No esperan el W_BOTTOM confirmado: acumulan cuando el RSI 1h está en el rango 40-50
  con volumen descendente en cada ola bajista
- La señal de entrada institucional es el "Change of Character" (CHoCH) en 15m:
  el precio forma un higher low en 15m dentro de un 1h que sigue bajando = smart money
  empieza a comprar ANTES de que el 1h dé la vuelta
- Orden de operación: 4h marca el sesgo → 1h identifica la zona → 15m da el CHoCH → entrada

**Traducción a nuestro framework:**
- 4h = S1 LONG (régimen)
- 1h = DESCENDING_PEAKS en la zona 40-50 (Cardwell) = "zona de interés institucional"
- 15m = FS dispara = CHoCH micro = momento de entrada

---

## Los pre-patrones por forma — detección específica

### Pre-patrón para DESCENDING_PEAKS → reversión

**Estado actual:** 2 peaks decrecientes confirmados en 1h → DESCENDING_PEAKS detectado
**Pre-patrón:** detectar DESPUÉS DEL PRIMER PEAK DECRECIENTE + RSI en zona 40-55

Condición detectable antes de que DESCENDING_PEAKS complete:
```
1h zigzag: peak_previo (P0) → valley (V) → peak_actual (P1)
  donde P1.rsi < P0.rsi - 2pp   ← primer peak decreciente
  Y rsi1h actual en [38, 55]     ← zona Cardwell de bull oversold/neutral
  Y S1 LONG activo               ← uptrend macro confirmado
```

En ese estado: "hay UN peak decreciente, el RSI está en zona de pullback".
Próxima probabilidad: otro descenso hacia la zona 38-45, luego rebote → 15m FS.

**Window duration:** la mayoría de reversiones dentro de DESCENDING_PEAKS ocurren en
2-6 barras 1h (2-6 horas) desde que el RSI toca el piso. Ventana propuesta: 8 barras.

### Pre-patrón para W_BOTTOM → segunda prueba del piso

**Estado actual:** valley1 + peak intermedio + valley2 confirmados = W_BOTTOM completo
**Pre-patrón:** detectar DESPUÉS de valley1 + peak intermedio (P), cuando RSI baja de nuevo

Condición:
```
1h zigzag: valley1 (V1, rsi ≤ 45) → peak (P, rsi subió ≥ 5pp desde V1)
  Y RSI actual bajando desde P     ← está retrocediendo
  Y rsi actual > V1.rsi - 3pp      ← no está haciendo lower low todavía
  Y S1 LONG activo
```

Este es el estado "entre valley1 y valley2 del W_BOTTOM" — el RSI está en el pullback
después del primer rebote. La ventana para que el FS 15m capture valley2 es ahora.

Esto es exactamente el estado que Wilder llama "RSI retrocede hacia trough2 sin
confirmar trough1" — la condición más precisa antes de una reversión.

### Pre-patrón para FAILURE_SWING LONG (no confundir con FS 15m)

En 1h: peak → valley (rsi ≤ 40) → lower_peak → ¿nuevo descenso?
FAILURE_SWING en 1h significa que el RSI hizo peak → valley → peak más bajo → la siguiente
caída debería ser la confirmación del FS 1h.

Este patrón 1h es el contexto donde el FS 15m tiene más sentido estructural:
estamos en la estructura exacta de Wilder a escala 1h, y el 15m captura
el piso de la caída final antes de la confirmación.

---

## Métricas alternativas al WR para evaluar pre-patrones

El WR mide "¿terminó en TP?". Para pre-patrones de scalping, las métricas relevantes son:

### 1. MAE (Maximum Adverse Excursion)
Cuánto baja el precio en contra DESPUÉS de la entrada antes de resolverse en TP.
Pre-patrón bueno: MAE < 0.3% (entrada en el fondo real, poca adversidad).
Pre-patrón tarde: MAE > 0.8% (el precio siguió bajando después de entrar).

### 2. MFE/MAE ratio
MFE (Maximum Favorable Excursion) / MAE.
Ratio > 3 = la operación fue "directa al TP con poca adversidad".
Evalúa si la entrada fue en el timing correcto, independientemente del WR.

### 3. Tiempo hasta TP (speed)
En scalping, una entrada pre-patrón correcta debería resolver más rápido (menos barras 1m).
Si el TP tarda 10+ horas, el "pre-patrón" no fue tan anticipado.

### 4. Frecuencia normalizada
N / (días de OOS × símbolos) = trades por símbolo por día.
Objetivo mínimo para producción: ≥ 0.15 trades/símbolo/día = ~1 por semana.
Actualmente DESCENDING_PEAKS da ~0.012 trades/símbolo/día — necesitamos 12x más N.

### 5. Consistencia cross-símbolo
Un gate válido debería funcionar en ≥ 70% de los símbolos testeados.
DESCENDING_PEAKS: funciona en ~10/14 símbolos con N>0 — aceptable.
El pre-patrón debería mantener esa distribución.

---

## Instrumentos propios disponibles para pre-detección

De `BarContext1h` ya implementados y disponibles en backtesting:

| Instrumento | Relevancia pre-patrón | Hipótesis |
|---|---|---|
| `rsiShape` | Detecta PARTIAL W (valley1+peak sin valley2) | ⬜ no implementado aún |
| `rsiTraj` | FALLING = RSI bajando → próximo a piso | ✅ disponible |
| `rsi` absoluto | 38-48 = Cardwell bull oversold zone | ✅ disponible |
| `rpr` | < 40 = RSI en piso de rango reciente | ✅ probado |
| `tsi` y `tsiSlope` | TSI < 0 + tsiSlope subiendo = momentum cediendo | ✅ disponible |
| `ker` y `kerSlope` | KER negativo + kerSlope subiendo = downtrend eficiente cediendo | ✅ disponible |
| `ci` | < 38 = mercado trending (no chop) → señal más limpia | ✅ disponible |
| `tsaSlope` | negativo = pullback activo → señal de acumulación cerca | ✅ disponible |

**El instrumento que FALTA:** `partialWBottom` — detectar que ya se formó valley1 + peak
en el zigzag 1h y el RSI está retrocediendo hacia valley2. Esto requiere exponer los
pivots del zigzag desde `buildShapeIndex` (actualmente solo devuelve el shape final).

---

## Roadmap de validación

### Fase 1 — Con instrumentos existentes (testeable hoy)
- h160: `rsiTraj=FALLING + rsi 38-50 + S1 LONG` — "RSI bajando en zona Cardwell"
- h161: `tsiSlope > 0 + tsi < 0 + rsi < 50` — "TSI cediendo desde negativo"
- h162: `DESCENDING_PEAKS (1 peak) + rsi 38-50` — explorar `shapeLookbackPivots=3` para
         detectar DESCENDING_PEAKS con solo 1 peak confirmado en lugar de 2

### Fase 2 — Extender el framework (decisión de arquitectura separada)
- Exponer `lastValleyBar` y `lastPeakBar` desde `buildShapeIndex` para detectar
  "valley1 + peak formados, RSI retrocediendo" = partial W pre-confirmación
- Integrar en `BarContext1h`: `rsiPartialW: boolean`, `rsiPeakCount: number`

### Fase 3 — Validación cross con métricas MAE/MFE
- Extender `sim-1m` para capturar MAE y MFE por trade
- Comparar pre-patrón vs patrón completo en MAE/MFE ratio

---

## Referencia cruzada

- `elder-triple-screen-aplicado.md` — S1/S2/S3 base del sistema
- `variables-por-capa.md` — instrumentos disponibles por capa
- `MESA-CIENTIFICA-S1S2.md` — resultados experimentales h154–h159
- `INTEGRIDAD-DATOS.md` — protocolo obligatorio antes de cualquier test
- Literatura base: Cardwell (RSI range rules, 2002), Wilder (New Concepts, 1978),
  Wyckoff (Stock Market Science, 1910), Bulkowski (thepatternsite.com)
