# Elder Triple Screen — Aplicación al IC Matrix

**Fuente:** Alexander Elder, *Trading for a Living* (1993), *Come Into My Trading Room* (2002)
**Investigación complementaria:** sesión 2026-06-30 (ver MESA-DE-TRABAJO)

---

## La jerarquía de timeframes (Tide / Wave / Ripple)

Elder establece que cada timeframe tiene un rol distinto y no intercambiable:

```
TIDE (Marea) — timeframe × 5 del base:
  Dirección macro. Opera siempre en su dirección. Si va contra, perder es inevitable.

WAVE (Ola) — timeframe base:
  Las olas se mueven sobre la marea. Detectar cuándo la ola tira en la dirección de la marea.
  Aquí ocurre la oportunidad de entrada: el retroceso que permite comprar bajo en uptrend
  o vender alto en downtrend.

RIPPLE (Rizo) — timeframe / 5:
  El movimiento pequeño. Timing preciso de entrada una vez que S1 y S2 están alineados.
```

**En nuestro sistema:**
```
S1 → TIDE  → 4h   → MACD impulso (EMA13 + histograma)
S2 → WAVE  → 1h   → Clasificador de régimen CI + ADX + RSI zone (PARCIAL)
S3 → RIPPLE→ 15m  → RSI Failure Swing (M1A o CIMA)
```

---

## S1 — Marea 4h (implementado correctamente)

**Qué hace Elder:** usa MACD con EMA de 13 períodos. Define el estado como:
- BULL: EMA13 subiendo Y histograma MACD subiendo
- BEAR: EMA13 bajando Y histograma MACD bajando
- NEUTRAL: uno sube, el otro baja

**Nuestra implementación:** idéntica. `calcImpulseArray()` en el framework.

**Variables S1 capturadas:**

| Variable | Descripción | Implementada |
|---|---|---|
| `s1` | BULL / BEAR / NEUTRAL actual | ✅ |
| `s1_prev` | S1 de la vela 4h previa (¿flipeó reciente?) | ⬜ h98 |
| `barsInS1` | Velas consecutivas en el régimen actual | ⬜ h98 |
| `rsi4h` | RSI Wilder 14 en 4h | ✅ |
| `rsi4hDelta` | rsi4h[i] - rsi4h[i-3] — momentum RSI macro | ⬜ h98 |
| `ema4hDistPct` | (precio - EMA13) / EMA13 × 100 | ✅ |
| `ema4hSlope` | EMA13[i] - EMA13[i-1] | ✅ |
| `macdHist4h` | Histograma MACD 4h | ✅ |
| `macdHistSlope4h` | hist[i] - hist[i-1] | ✅ |

---

## S2 — Ola 1h (implementado parcialmente — GAP IDENTIFICADO)

### Lo que Elder diseñó para S2

Elder usa **Force Index** como oscilador S2, no RSI ni CI/ADX.

```
Force Index(2) = EMA(2) de [(close - close_prev) × volume]

Señal SHORT: Force Index(2) sube sobre cero → retroceso activo (precio rebota contra tendencia)
             Esperar que vuelva a cero o negativo → ola termina → entrar SHORT
             
Señal LONG:  Force Index(2) cae bajo cero → retroceso activo (precio cae en uptrend)
             Esperar que vuelva a cero o positivo → entrar LONG
```

**Por qué Force Index:** incorpora VOLUMEN. Un retroceso sin volumen no tiene fuerza real.
El precio puede subir pero si el volumen cae, la ola es débil y el retroceso puede ser corto.

### Lo que implementamos nosotros

Usamos CI + ADX como **clasificador de régimen**, no como detector del momento del retroceso:

```
ciRegime = getCiRegime(ci14_1h, adx14_1h)
  CI > 62 + ADX < 25  → LATERAL     (mercado consolidando)
  CI 50-62 + ADX < 20 → GRIS_CLEAN  (zona ambigua tranquila)
  CI 50-62 + ADX ≥ 20 → GRIS_NOISY  (zona ambigua con fuerza)
  CI < 50             → TRENDING     (tendencia establecida)
```

Este clasificador responde: **¿el mercado está en condiciones para operar?**
Force Index responde: **¿el precio está ahora mismo en el punto de retroceso óptimo?**

Son preguntas complementarias, no equivalentes. **El S2 de Elder está incompleto.**

### Gap → plan de implementación

1. Agregar `forceIndex2` y `forceIndex13` al contexto 1h (requiere volumen 1h)
2. Capturar en h98 como variable adicional
3. Backtestear si señales con Force Index(2) ≈ 0 (ola terminando) tienen mejor WR

**Variables S2 capturadas:**

| Variable | Descripción | Implementada |
|---|---|---|
| `ciRegime` | LATERAL/GRIS_CLEAN/GRIS_NOISY/TRENDING | ✅ |
| `ci1h` | Choppiness Index raw (14 períodos) | ✅ |
| `adx1h` | ADX raw | ✅ |
| `rsiZone` | Zona RSI clasificada (PLATEAU_OB, etc.) | ✅ |
| `rsi1h` | RSI Wilder 14 en 1h | ✅ |
| `rsi1hSlope4h` | rsi1h[i] - rsi1h[i-4] — gate CIMA | ✅ |
| `s1_1h` | MACD impulso en 1h | ✅ |
| `ema1hDistPct` | (precio - EMA13_1h) / EMA13_1h × 100 | ✅ |
| `ema1hSlope` | EMA13_1h[i] - EMA13_1h[i-1] | ✅ |
| `forceIndex2_1h` | Force Index 2-período en 1h — S2 Elder real | ⬜ futuro |
| `stoch_k_1h` | Stochastic %K en 1h — alternativa S2 | ⬜ futuro |

---

## S3 — Rizo 15m (implementado correctamente)

**Qué hace Elder para S3:** usa Stochastic o Force Index en el timeframe rápido para
entrar en el momento exacto en que la ola (S2) está tocando fondo/techo.

**Lo que implementamos:** RSI Failure Swing (Wilder). Es más robusto que Stochastic
porque requiere estructura de pico/retroceso/breach, no solo cruzar un nivel.
La literatura valida Failure Swing como señal de alta calidad (segunda más confiable
después de divergencia+confluencia según Wilder).

**Variables S3 capturadas:**

| Variable | Descripción | Implementada |
|---|---|---|
| `mechanism` | M1A / CIMA | ✅ |
| `m1Rsi` | RSI en el pico estructural | ✅ |
| `score` | Lupa score 0-8 | ✅ |
| `peakCount` | Picos RSI ≥55 en 20 velas previas | ✅ |
| `anchorFired` | Drop acumulado (anchor) vs directo (VAV) | ✅ |
| `obDistPct` | Distancia al Order Block SMC (M1A) | ✅ |
| `effectiveDrop` | Drop total desde pico en pp (CIMA) | ✅ |

---

## Setup Elder completo — el que aún no backtestamos

```
Condición ideal SHORT (Elder puro):
  ✓ S1 4h BEAR: EMA13 bajando + histograma MACD bajando
  ✓ S2 1h: Force Index(2) sube sobre cero (rebote activo)
            RSI 1h llega a zona 55-65 (OB_APPROACH / PLATEAU_OB según Cardwell)
            Precio se acerca al EMA13 4h como resistencia (ema4hDistPct ≈ 0%)
  ✓ S3 15m: RSI Failure Swing (peak ≥60, drop ≥5pp, breach M2)
  
TP Elder: distancia al mínimo estructural 4h anterior (macro), no % fijo
SL Elder: sobre el EMA13 4h (si rompe hacia arriba, inversión del S1)
```

El setup actual opera el S3 en cualquier momento que los gates pasen —
no específicamente cuando S2 confirma que el retroceso terminó.
H98 va a cuantificar si capturar el S2 mejora el WR.

---

## Temporal context — "de dónde venía el precio"

Elder no lo documenta explícitamente pero la literatura de RSI divergencia sí:

**Escenario de alta calidad:**
```
S1 estaba en BULL largo (barsInS1 ≥ 8 velas 4h = 32h+)
→ RSI 4h llegó a zona 70-80 (rsi4h alto)
→ Failure Swing RSI hace pico más bajo (divergencia)
→ S1 flipea a BEAR (s1_prev = BULL, s1 = BEAR)
→ En ese contexto llega una señal SHORT Failure Swing 15m
```

Este escenario está documentado como "bearish divergence + regime change" en StockCharts
y Alchemy Markets — considerado de alta probabilidad porque combina:
- Agotamiento del trend previo (duración + RSI alto)
- Confirmación estructural (S1 flipeó)
- Señal de entrada precisa (Failure Swing 15m)

La variable `s1_prev` + `barsInS1` + `rsi4hDelta` capturan este contexto para análisis en H98.
