# Mecanismos APEX y ZONE — Hallazgos OOS 2024-06-01 → 2026-06

## Estado: VALIDADO EN BACKTESTING 🔬 — no en producción todavía

Estos mecanismos reemplazan conceptualmente M1A (APEX) y CIMA (ZONE).
El framework productivo sigue usando M1A/CIMA hasta integración decidida.

---

## Contexto — por qué se renombraron

M1A y CIMA eran nombres de implementación, no de concepto.
El renombre clarifica la función de cada uno:

| Anterior | Nuevo   | Qué captura                                   |
|----------|---------|-----------------------------------------------|
| M1A      | APEX    | RSI ≥60 en 15m + failure swing — pico de agotamiento en zona alta |
| CIMA     | ZONE    | RSI [48,62) en 15m + contexto BEAR stale — peak en zona media     |

APEX es un mecanismo de **reversión en zona extrema**.
ZONE es un mecanismo de **continuación en zona media**.
Son arquitecturalmente distintos y requieren scores distintos.

---

## ZONE — Score validado

### Componentes del score (0-5 posible, rango efectivo 0-5)

```
rsi1hScore      0-3   RSI 1h normalizado por dirección
                       norm = rsi1h (SHORT) | 100-rsi1h (LONG)
                       ≤40 → +3 | ≤45 → +2 | ≤50 → +1 | >50 → 0

dropScore       0-1   effectiveDrop (caída RSI desde el pico) ≥8pp → +1

shape1hScore   -1/0/+1
                       W_BOTTOM 1h          → +1  (1h consolidando, buena zona)
                       ASCENDING_VALLEYS 1h → -1  (1h bullish, contra la entrada)
                       V_BOTTOM 1h          → -1  (1h en recuperación fuerte)
                       otros                →  0

shape15mScore   0/-1  V_BOTTOM 15m → -1  (leve)
```

### Thresholds validados (16 símbolos OOS, n=36440 señales base)

| Score | WR      | Delta vs base | n      | Cobertura |
|-------|---------|---------------|--------|-----------|
| ≥2    | 63.9%   | +2.3pp        | 26743  | 73%       |
| **≥3**| **66.7%**| **+5.1pp ◄** | **16320** | **45%** |
| **≥4**| **71.3%**| **+9.7pp ◄** | **5970**  | **16%** |
| ≥5    | 77.8%   | +16.3pp ◄     | 1010   | 3%        |

Baseline sin filtro: WR 61.5%, n=36440.

**Umbral de producción recomendado: ≥3** (balance cobertura/calidad).
**Umbral premium: ≥4** para operaciones con mayor sizing o en contexto de mercado incierto.

### Por qué ZONE discrimina bien con este score

ZONE se activa cuando el RSI 15m está en zona media ([48,62)).
En esa zona el RSI 1h es el discriminador natural — si la 1h está en sobrevendido extreme
(RSI 1h ≤40 normalizado), la entrada 15m está capturando el techo de un rebote técnico
contra la tendencia mayor. Eso es el contexto más favorable para ZONE.
El shape 1h agrega contexto estructural: si el 1h está en ASCENDING_VALLEYS (momentum alcista
en construcción), la entrada SHORT va contra la marea del timeframe superior → malo.

### Implementación — archivo de referencia

`framework/engine/apex-zone-lupa.ts` → función `computeZoneLupa()`
`framework/indicators/rsi-shape/precompute.ts` → `buildShapeIndex()` para shapes eficientes

---

## APEX — Contexto cualitativo (no score unificado)

### Por qué el score unificado no funciona para APEX

APEX (M1A) es un mecanismo de 15m con señal propia fuerte: RSI ≥60 + failure swing.
Cuando se construye un score sumando 8-9 factores independientes, la distribución
resultante es una campana centrada en el promedio — la mayoría de señales cae en el
medio con WR similar. Los factores no son aditivos para APEX.

Validado: score 0-14 para APEX da WR entre 55.5-56.2% en casi todos los buckets.
Sin discriminación útil. El score unificado no aplica para APEX.

### Qué sí funciona para APEX — contexto cualitativo

Estas variables discriminan cuando se leen en aislado (validadas en OOS):

**Señales NEGATIVAS de calidad** (cuando están presentes, reducir confianza):

| Variable | Condición | Impacto |
|----------|-----------|---------|
| Shape 1h | V_BOTTOM | −7 a −10pp ◄ — 1h en recuperación fuerte, no shortear |
| Traj 1h  | NEUTRAL  | −2.7pp · — 1h sin dirección definida              |
| CI 1h    | <38.2 (trending puro) | −4.7pp · — tendencia establecida, RSI peaks revierten menos |
| Shape 15m | V_BOTTOM | −5.8pp ◄ — pico poco fiable                    |
| RSI 1h   | >65 normalizado (muy alto) | −4.5pp — 1h acompañando el peak, sin divergencia |

**Señales POSITIVAS de calidad**:

| Variable | Condición | Impacto |
|----------|-----------|---------|
| RSI 1h   | ≤45 normalizado (divergencia) | +8pp ◄ — 1h bajo mientras 15m pica = divergencia genuina |
| Shape 1h | DESCENDING_PEAKS | +4.7pp · — 1h confirmando momentum bajista |
| Shape 15m | W_BOTTOM | +2.4pp — señal en contexto de rebote (válido) |
| Shape 1h | W_BOTTOM | +2-3pp — 1h consolidando, no en recovery agresivo |

### Uso en producción (propuesto)

No como gate adicional — como **modificadores de sizing o confianza**:

```
if (shape1h === 'V_BOTTOM')          → sizing reducido / no entrar
if (traj1h === 'NEUTRAL')            → sizing normal pero sin escalar
if (rsi1hNorm <= 45)                 → señal de alta confianza, sizing completo
if (shape1h === 'DESCENDING_PEAKS')  → señal de alta confianza
```

El gate de entrada sigue siendo el lupaScoreV3 actual + fresh gate existentes.
El contexto de shape/CI/traj informa el sizing, no el bloqueo.

---

## Triple Screen — arquitectura S1/S2/S3

```
S1 (4h): EMA + MACD — define la marea (BEAR / NEUTRAL / BULL)
S2 (1h): CI + RSI shape — define el capítulo actual del mercado
           CI >50: chop → APEX más confiable
           CI <38: trending → ZONE más confiable, cuidado con APEX
           Shape 1h: qué está contando el RSI en la ola intermedia
S3 (15m): Lupa + failure swing — la entrada concreta
           APEX: RSI ≥60, shape V1/neckline
           ZONE: RSI [48,62), drop ≥5pp, score ≥3
```

S2 no es un gate binario. Es contexto que modifica la interpretación de S3.

---

## Mecanismos futuros (en diseño, no validados)

| Nombre   | Descripción                                                      | Estado   |
|----------|------------------------------------------------------------------|----------|
| APEX-DOUBLE | Neckline Wilder real: dos picos + V1 break. Más confirmado que APEX-SINGLE. | 🔬 Diseñado, pendiente backtest |
| CASCADE  | shape1h DESCENDING_PEAKS activo → cada pico 15m ≥48 es entrada. SL desde último high 1h. | 📐 Diseñado |
| CARDWELL | Precio new high + RSI lower high → divergencia precio/RSI cross-timeframe | 📐 Diseñado |

→ **Ver diseño completo con parámetros a backtestear:** `arquitectura-mecanismos-v2.md`

---

## Archivos de referencia

```
framework/engine/apex-zone-lupa.ts          ← scores APEX y ZONE
framework/indicators/rsi-shape/precompute.ts ← precomputador O(k) de shapes
framework/data/context-builder.ts           ← CI y ADX en BarContext1h
tests/apex-zone-lupa-validation.ts          ← validación thresholds ZONE
tests/shape-sync-matrix.ts                  ← shape 1h × shape 15m cross-matrix
tests/ci-gate-all.ts                        ← CI como discriminador 16 símbolos
tests/s1s2-cross-matrix.ts                  ← RSI4h × CI1h y RSI4h × RSI1h
```
