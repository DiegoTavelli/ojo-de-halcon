# IC Matrix — Market Mood Gate

## Origen del problema

**Caso LDO, 13 Jun 2026, 17:00 ART:**
El motor generó una señal SHORT válida por el mecanismo CIMA. El trade hubiera entrado en el peor momento: justo cuando el precio terminó un dump y el mercado entró en choppiness lateral. El Choppiness Index en la vela de entrada ya marcaba 70.51 (subiendo desde 49 en la vela anterior). Por un error de BOM en JSON, la orden no se ejecutó — de haber entrado, habría perdido.

**Diagnóstico:** la señal miraba el RSI en 1h (correcto) y el S2 en snapshot cerrado (LATERAL — correcto). Lo que no vio: que ese LATERAL acababa de formarse, el mercado estaba en plena *transición* desde un impulso hacia ruido. Los indicadores en vela cerrada llegan siempre tarde a esa información.

---

## Qué existe en la literatura

### 1. Choppiness Index — Bill Dreiss (1992)

**Fuente:** "The Fractal Wave Algorithm, Charts, And Systems", Commodity Traders Consumer Report, Jul/Ago 1992.

**Fórmula original:**
```
CI = 100 × log10( Σ ATR(1,n) / (Highest High(n) − Lowest Low(n)) ) / log10(n)
```

Dreiss usó los niveles de Fibonacci **38.2 y 61.8** como umbrales naturales:
- CI < 38.2 → mercado en tendencia pura
- CI 38.2–61.8 → zona de transición
- CI > 61.8 → mercado lateral/ruidoso

**Lo que ya usamos:** el CI como clasificador estático de S2 en cada vela cerrada. Correcto según Dreiss.

**Lo que Dreiss NO documentó:** el rate-of-change del CI como pre-trade filter. Eso es una extensión lógica pero no está en su paper original.

---

### 2. Hidden Markov Models (HMM) para Regime Detection

**Fuentes:** Hamilton (1989) — primer uso financiero. QuantStart, QuestDB, PyQuantLab — implementaciones modernas.

**Concepto central:** en lugar de preguntar "¿en qué régimen estoy?", HMM pregunta "¿con qué probabilidad estoy en cada régimen dado lo que observé?". Se modelan estados ocultos (trending, ranging, volatile) y la transición entre ellos.

**Cómo funciona:**
- Se entrena sobre retornos y volatilidad históricos
- Cada timestamp tiene una probabilidad P(trending), P(ranging), P(volatile)
- En tiempo real se actualiza la probabilidad con el Algoritmo de Viterbi
- Trading filter: si P(ranging) > 0.7 → no entrar en momentum trades

**Por qué no es nuestra solución directa:**
- Requiere entrenamiento sobre IS data con sklearn/hmmlearn
- El modelo entrenado puede no generalizarse a regímenes no vistos
- Complejidad de implementación alta para un gate pre-trade
- Nuestra arquitectura no tiene capa de ML en el motor actual

**Relevancia:** conceptualmente es lo más riguroso. La idea central de "probabilidad de régimen" sí inspira el diseño del gate.

---

### 3. Yang-Zhang Volatility Estimator

**Fuente:** Yang, D. & Zhang, Z. (2000) — "Drift-Independent Volatility Estimation Based on High, Low, Open, and Close Prices". Journal of Business, 73(3), 477-491.

**Fórmula:**
```
σ²_YZ = σ²_overnight + k × σ²_open-close + (1-k) × σ²_RS

donde:
  k = 0.34 / (1.34 + (n+1)/(n-1))
  σ²_overnight = Var(log(Open_i / Close_{i-1}))
  σ²_RS = Rogers-Satchell intraday variance
  k empírico ≈ 0.34
```

**Ventaja sobre ATR:** captura gaps (overnight/session), mide volatilidad real incluyendo open-to-close y close-to-open. Mínima varianza estadística entre estimadores OHLC.

**Para crypto 24/7:** la ventaja de overnight gaps no aplica (no hay sesión). Yang-Zhang se reduce a Rogers-Satchell + retorno close-to-close. Útil pero no el diferenciador crítico para nuestro caso.

**Uso potencial:** reemplazar ATR en el CI para tener un Choppiness más robusto a la volatilidad real vs precio. Investigación futura.

---

### 4. Pre-Trade Execution Quality Score

**Fuente:** MQL5 "Formulating Dynamic Multi-Pair EA — Market Microstructure Execution Noise Filtering" (2024). Concepto análogo en sistemas institucionales (Virtu, Citadel).

**Concepto:** antes de ejecutar cualquier orden, correr un checklist de calidad de mercado en tiempo real:
- Spread actual vs spread histórico
- Tick velocity (¿cuántos ticks en el último minuto?)
- Micro-volatility (ATR de 1m vs baseline)
- Quote gaps (¿hay saltos en el bid/ask?)

Si el score de calidad está por debajo del umbral → delay o veto de la orden.

**Relevancia directa:** esto es el patrón exacto de lo que queremos implementar. La diferencia es que ellos miden microestructura (L2, ticks), nosotros mediríamos régimen de mercado (CI, ATR). El patrón arquitectónico es idéntico.

---

### 5. ATR Burst Ratio — Derivado de Wilder (1978)

**Fuente:** Wilder, J.W. — "New Concepts in Technical Trading Systems", 1978. Cap. 3: Average True Range.

**Wilder diseñó el ATR como indicador de volatilidad, no de dirección.** Un ATR alto = mercado activo/volátil. Un ATR bajo = mercado dormido. Esta dualidad es la base de muchos filtros.

**Extensión práctica (uso común, no Wilder explícitamente):**
```
ATR_burst_ratio = ATR(n_short) / ATR(n_long)

Si ratio > umbral → volatility burst activo → mercado en transición
```

**En el caso LDO:**
- ATR(4 velas 1h) era alto (el dump produjo velas grandes)
- ATR(20 velas 1h) era el baseline
- El ratio habría sido ~2.0-2.5 → detección de burst
- En el momento de la señal, el burst YA estaba terminando pero CI subiendo = el mercado absorbió la energía y entró en ruido

**Por qué es la fórmula más adaptada a nosotros:**
- Ya computamos ATR (base del CI de Dreiss)
- No requiere entrenamiento ni nuevas dependencias
- Funciona con la vela actual ABIERTA (podés calcular ATR parcial con High-Low del bar en curso)
- Concepto directo y auditables

---

## Diagnóstico honesto de mis propuestas anteriores

| Propuesta | Origen | ¿Literatura? |
|---|---|---|
| CI > 61.8 como gate estático | Dreiss 1992 + práctica común | ✅ Sí |
| CI delta (+6 en 4 velas) como filtro | Extensión lógica mía | ⚠️ No en literatura directa |
| Market Mood Gate como patrón | Inspirado en Pre-Trade Quality Score (MQL5/institucional) | ✅ Patrón existe |
| HMM como solución | QuantStart/Hamilton — sí existe | ✅ Pero overkill para nosotros |
| Yang-Zhang para CI mejorado | Yang & Zhang 2000 | ✅ Sí, pero ventaja marginal en crypto 24/7 |

**El CI delta no tiene respaldo literario directo como filtro pre-trade.** Es una idea derivada de combinar el CI de Dreiss con el concepto de "rate of change" que uso en otros indicadores. El h46 mostró que en crudo (sobre todas las barras) no discrimina +5%. Falta probar en la población de señales reales.

---

## Fórmula propuesta para nuestro caso

Combinando Dreiss (CI), Wilder (ATR burst), y el patrón institucional de pre-trade quality score:

### Market Mood Score (MMS)

```
Inputs (calculados en tiempo real, incluye vela actual abierta):

  CI_live    = CI de Dreiss sobre 14 velas cerradas + vela actual
  CI_prev4   = CI de Dreiss sobre las 14 velas cerradas de hace 4h
  ci_delta   = CI_live - CI_prev4

  ATR_short  = ATR(4) sobre últimas 4 velas cerradas + vela actual
  ATR_long   = ATR(20) sobre últimas 20 velas cerradas
  atr_ratio  = ATR_short / ATR_long

  ADX_delta  = ADX[ahora] - ADX[hace 4h]  (subiendo o bajando)

Clasificación:

  NOISY  si: CI_live > 61.8 AND ci_delta > +8
          o: atr_ratio > 1.8 AND ci_delta > +5
  
  CLEAN  si: CI_live < 50
          o: (CI_live < 61.8 AND atr_ratio < 1.2 AND ADX_delta > 0)

  NEUTRAL: todo lo demás

Acción:
  NOISY  → veto (loguear como MOOD_BLOCKED)
  CLEAN  → ejecutar con confianza
  NEUTRAL → ejecutar normal (comportamiento actual)
```

### Por qué esta fórmula

1. **CI > 61.8** — Dreiss textualmente: "por encima de 61.8 el mercado es lateral/ruidoso"
2. **ci_delta > +8** — detecta la transición (no el estado estático). Sin respaldo literario directo pero lógicamente necesario
3. **atr_ratio > 1.8** — Wilder: ATR como medida de actividad. Ratio corto/largo detecta burst de volatilidad
4. **AND (no OR)** — exigir ambas condiciones reduce falsos positivos. CI alto puede ser lateral estable (safe). ATR burst solo puede ser un breakout válido. Juntos = volatility burst seguido de absorción = ruido

---

## CI vs ADX — distinción conceptual

Una pregunta de la comunidad (useThinkScript, 2021) planteó exactamente: *¿en qué se diferencia el CI de un ADX bajo?* La respuesta es importante para nuestro diseño:

| Indicador | Mide | Cómo |
|---|---|---|
| ADX | Fuerza de la tendencia | Suavizado de la diferencia entre +DI y -DI |
| CI | Nivel de ruido/consolidación | Ratio entre rango real acumulado y rango total del período |

**Conclusión del debate:** matemáticamente se solapan (CI alto ≈ ADX bajo), pero capturan aspectos distintos:
- ADX bajo puede significar "mercado lateral pero limpio" (rango definido)
- CI alto puede significar "mercado que acumula volatilidad sin dirección" (ruido)
- **Juntos son más informativos que cada uno solo** — el AND de CI alto + ADX bajo elimina falsos positivos de ambos

**ADX slope (dirección):** la literatura (Wilder 1978, práctica contemporánea) enfatiza que la *dirección* del ADX importa tanto como el nivel. ADX subiendo = tendencia ganando fuerza. ADX bajando = tendencia perdiendo fuerza. Para nuestro gate: ADX subiendo desde bajo (ej: 10→16) con CI también subiendo = doble señal de ruido activo.

---

## Hallazgos experimentales — qué probamos y qué aprendimos

### h46 — CI delta 1h sobre todas las barras (2026-06-13)
**Resultado:** TRANSITION_IN OOS=39.8% vs STABLE OOS=41.0% → **1.2pp diferencia → no discrimina.**
**Por qué falló:** se probó sobre todas las barras 1h del período, no sobre la población de señales reales CIMA. La dilución entre barras sin señal destruye la señal estadística.

### h47 — Look-ahead bias en detección de pico 1h (2026-06-13)
**Resultado:** ESTÁNDAR OOS=90.1% vs LIVE-LIKE OOS=90.2% → **-0.1pp → bias inexistente.**
**Por qué:** el proceso natural de Failure Swing (M1→M2→Lupa→trigger 1m) consume suficiente tiempo para que el pico 1h ya esté confirmado cuando se entra. No hay inflación artificial del WR% por look-ahead en peak detection.
**Insight adicional:** trades con delay <1h del pico → N=0 en OOS. El mecanismo naturalmente evita entrar dentro de la primera hora del pico.

### Observación LDO 15m chart (2026-06-13)
Analizando el chart de 15m de LDO con CI y ADX superpuestos se observó:
- **Entrada mala (amarilla):** CI en 15m subía de 49 a 62 en una vela → TRANSITION_IN → mercado entrando en ruido
- **Entrada potencial buena (roja):** CI hizo pico en ~65 y cayó a 52 → TRANSITION_OUT → ruido disipándose, mercado tomando dirección. ADX estaba en ~10 (sin tendencia) pero el CI bajando era la señal real.

**Conclusión crítica:** el CI en 15m tiene más resolución para el momento exacto de entrada que el CI en 1h. El CI 1h da el contexto de régimen; el CI 15m da el estado intracandle del mercado en el instante de la señal.

---

## Limitación del backtesting

El h46 probó CI delta sobre TODAS las barras 1h indiscriminadamente → resultado inútil por dilución.

El test correcto es: entre todas las señales CIMA reales (pico 1h detectado + key match + Lupa ≥ 2), ¿las que tenían CI_15m subiendo perdieron más que las que tenían CI_15m bajando?

Esta población **sí es reconstructible desde backtesting** porque el CI 15m en la barra de señal se puede calcular con los datos históricos cerrados disponibles — no requiere intracandle.

**Solución validada en literatura** (QuantStart, QuestDB): implementar el gate en modo `LOG_ONLY` primero. El motor calcula MMS en cada trade, lo loguea, pero no veta. Después de 30-50 trades comparar outcomes por MMS. Esto es validación prospectiva sobre señales reales — más robusto que cualquier backtest para este tipo de filtro.

---

## Hipótesis para validar — próximo experimento (h48)

**Pregunta:** entre señales CIMA reales en OOS, ¿las que tienen CI_15m subiendo al momento de la señal tienen WR% significativamente menor?

**Método:**
```
ci_delta_15m = CI[i] - CI[i-4]   (delta en las últimas 4 velas 15m = 1 hora)

Buckets:
  SUBIENDO:  ci_delta_15m > +6
  BAJANDO:   ci_delta_15m < -6
  ESTABLE:   resto

Análisis: WR% OOS por bucket sobre población CIMA SOL (IS/OOS estándar)
```

**Ventaja sobre h46:** se aplica sobre la población real de señales CIMA, no sobre todas las barras. La dilución desaparece.

**Diferencia con CI 1h:** el CI 15m captura el estado intracandle del mercado al momento exacto de la señal. El CI 1h solo tiene resolución de vela cerrada 1h.

---

## Fórmula MMS actualizada (hipótesis en revisión)

```
Inputs disponibles en tiempo real:

  CI_1h_live    = CI 1h con vela actual abierta incluida  (para contexto de régimen)
  CI_15m_now    = CI 14 sobre las últimas 14 velas 15m cerradas (resolución intracandle)
  ci_delta_15m  = CI_15m[i] - CI_15m[i-4]                (dirección en última hora)
  
  ATR_short     = ATR(4) sobre últimas 4 velas 1h + vela actual
  ATR_long      = ATR(20) sobre últimas 20 velas 1h
  atr_ratio     = ATR_short / ATR_long

Clasificación:

  NOISY  si: CI_1h_live > 61.8 AND ci_delta_15m > +6
          o: atr_ratio > 1.8 AND ci_delta_15m > +4
  
  CLEAN  si: CI_1h_live < 50 AND ci_delta_15m < 0    (régimen limpio Y bajando = robusto)
          o: CI_15m_now < 45                           (15m ya está en zona trending)

  NEUTRAL: todo lo demás

Acción:
  NOISY   → veto (LOG_ONLY en fase 1)
  CLEAN   → ejecutar con confianza
  NEUTRAL → ejecutar normal
```

**Cambios respecto a versión anterior:**
- Se agrega `CI_15m_now` y `ci_delta_15m` como inputs primarios
- CLEAN requiere CI bajando (no solo nivel bajo) → más exigente, menos falsos positivos
- ADX_delta se elimina temporalmente — su aporte es redundante con CI en este timeframe

---

## Plan de implementación

### Fase 1 — LOG_ONLY (sin riesgo)

- Agregar `MarketMoodService` en el motor
- Corre en `entry-executor` antes de `executeEntry()`, con flag `LOG_ONLY = true`
- Fetch live: `fetchCandles(sym, '15m', ...)` — ya disponible, sin fetch adicional
- Calcula MMS y loguea: `[MTX] MOOD: NOISY | ci1h=70.5 ci15m_delta=+13 atr_ratio=2.1`
- No bloquea ninguna orden

### Fase 2 — Validación (30-50 trades)

- Cruzar outcomes (TP/SL) con MMS logueado
- Si NOISY WR% < CLEAN WR% por ≥ 10pp → activar veto
- Si diferencia < 10pp → el filtro no agrega valor, mantener LOG_ONLY indefinidamente

### Fase 3 — Veto activo (si Fase 2 valida)

- Cambiar `LOG_ONLY = false`
- El motor loguea `MOOD_BLOCKED` y no ejecuta

---

## Relación con otros documentos

- `docs/arquitectura/ic-matrix/` — arquitectura general IC Matrix
- `docs/arquitectura/rsi/` — mecanismo de failure swing que genera las señales
- `docs/arquitectura/biblioteca/art-attack.md` — marco intelectual del equipo

## Historial

| Fecha | Evento |
|---|---|
| 2026-06-13 | Caso LDO: señal SHORT en TRANSITION_IN, evitada por error BOM |
| 2026-06-13 | h46: CI delta crudo no discrimina (+1.2% sobre todas las barras 1h) |
| 2026-06-13 | Mesa de trabajo: investigación literatura, diseño MMS v1 (CI 1h + ATR burst) |
| 2026-06-13 | h47: look-ahead bias en pico 1h = mínimo (-0.1pp OOS). WR% backtesting es real |
| 2026-06-14 | Análisis LDO 15m chart: CI 15m tiene mayor resolución que CI 1h para el momento de entrada |
| 2026-06-14 | Mesa de trabajo: revisión MMS → incorporar CI_15m_delta como input primario |
| 2026-06-14 | Pendiente: h48 — validar CI_15m_delta sobre población CIMA real (no todas las barras) |
