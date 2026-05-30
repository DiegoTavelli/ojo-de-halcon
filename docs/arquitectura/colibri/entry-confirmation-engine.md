# Entry Confirmation Engine — 15m + 5m en el momento de ejecución

## Estado: DISEÑO — reemplaza peak1-quality-5m-engine.md (concepto anterior descartado)

**Problema que resuelve:**
El sistema hoy ejecuta `MARKET` en el instante en que RSI 15m rompe el pivot (`CONFIRMED`).
En ese momento el sistema es ciego: no evalúa la calidad del candle de confirmación ni
qué dice el 5m en ese instante. El pivot break solo dice "el RSI rompió" — no dice nada
sobre convicción, velocidad, flujo o alineación de timeframes.

---

## El punto ciego actual — qué pasa en el momento exacto de entrada

```
Timeline SHORT:
  PEAK1_FOUND    → RSI 15m > 60 (registrado, histórico)
  PULLBACK_FOUND → RSI 15m bajó (registrado, histórico)
  PEAK2_FOUND    → RSI 15m intentó superar peak1 y falló (histórico)
  CONFIRMED      → RSI 15m rompe el pivot ≥ 2pts
                   ↑ ACÁ ejecuta MARKET
                   ↑ ACÁ el sistema no mira nada más
```

Lo que el sistema NO evalúa en ese momento:
- ¿La vela 15m actual (la que rompe) tiene volumen real?
- ¿El 5m ya confirmó o está alineado?
- ¿CVD en los últimos 5m está divergiendo del precio?
- ¿La vela confirmadora cierra en la parte baja del rango (CLV < 0)?

---

## Dos capas del Entry Confirmation Engine

### Capa 1 — Calidad del candle 15m confirmador (inmediata, misma data)

La vela que rompe el pivot en 15m dice mucho sobre la calidad de la señal.
Referencia: SFP quality scoring (QuantVPS, 2026): Reversal Speed (30%), Break Cleanliness (25%),
Volume Pattern (25%), Market Context (20%).

**Condiciones a evaluar en el candle confirmador:**

```
1. VELOCIDAD DE RUPTURA — ¿rompió rápido o está arrastrando?
   Mejor: RSI rompió el pivot en la primera parte de la vela (detectado por vela virtual 1m)
   Peor: RSI llegó al pivot lentamente durante toda la vela (débil)
   → señal ya disponible: minuto_de_entrada de la vela virtual 1m (usamos el min4.5 promedio)
   → min < 5: ruptura temprana = FUERTE (+1 score)
   → min > 10: ruptura tardía = DÉBIL (−1 score o neutro)

2. VOLUMEN DEL CANDLE CONFIRMADOR
   La vela 15m que rompe el pivot: ¿tiene volumen real?
   → vol > 1.5x baseline: ruptura con convicción (+1 score)
   → vol < 0.8x baseline: pivot break sin participación (−1 o neutro)
   Evidencia: "volume outside the swing level < 25% of candle's total = weak breakout" (QuantVPS)

3. CLV DEL CANDLE CONFIRMADOR
   La vela confirmadora: ¿cierra en la parte baja (SHORT) o parte alta (LONG)?
   → SHORT: CLV < −0.3: close cerca del low = sellers dominaron la vela ✅
   → SHORT: CLV > +0.3: close cerca del high = compradores recuperaron → señal débil ⚠️
   → LONG: espejo
   Evidencia: CLV como componente de A/D line — cierre en zona opuesta = absorción opuesta
```

**Score del candle confirmador: 0 a 3 puntos**
- 3 puntos: entrada fuerte, no cambia nada
- 2 puntos: entrada normal
- 1 punto: entrada débil → subir threshold en 1 punto (misma lógica que requirePeak2)
- 0 puntos: ABORT o PENDING → esperar siguiente vela

---

### Capa 2 — Alineación 5m en el momento de entrada (mediano plazo)

El 5m corre en paralelo al 15m. Tres velas 5m = una vela 15m.
Cuando el 15m confirma, los últimos 3 candles 5m ya vivieron lo que el 15m está confirmando.

**Lo que el 5m puede decir en ese instante:**

```
1. RSI 5m — dirección y nivel
   Para SHORT: ¿el RSI 5m está por encima de 50 y bajando?
   → RSI_5m > 50 AND declinando (RSI_5m < RSI_5m_hace_1_vela): momentum vendedor activo
   → RSI_5m < 40 ya: oversold en 5m = puede rebotar antes de moverse a nuestro favor ⚠️
   Evidencia: "RSI 50 midline — cuando RSI baja de 50 = vendedores tomaron control" (Wilder, Brown)

2. CVD 5m divergence — el más importante
   Precio 5m sube (o está plano) pero CVD 5m declina → hidden sellers
   → CVD_5m_3velas < CVD_5m_inicio: flujo vendedor neto en las últimas 3 velas 5m
   → CVD_5m diverge de precio: compradores están pagando más pero con menos volumen agresivo
   Evidencia: "CVD divergence from price at known reference = early exhaustion signal" (Kingfisher, Bookmap)
   → Esta es la señal más confiable de las 3 — identifica "smart money distribuyendo"

3. CLV promedio de las 3 últimas velas 5m
   Para SHORT: CLV promedio < 0 en las últimas 3 velas 5m
   → Los cierres están en la parte baja del rango 5m → presión vendedora en microtf
   → Complementa el CLV de la vela 15m confirmadora
```

**Score 5m: 0 a 3 puntos**
- 3/3: 5m totalmente alineado → convicción máxima → bajar threshold en 1
- 2/3: alineado → normal
- 1/3: mixto → neutro o subir threshold en 1
- 0/3: 5m en contra → ABORT o fuerte PENDING

---

## Score combinado — regla de decisión

```
score_15m_confirmador  (0-3)
score_5m_alignment     (0-3)
score_combinado        = score_15m + score_5m

≥ 5: ENTRAR con convicción máxima
  3-4: ENTRAR normal
  2: ESPERAR — re-evaluar en próxima vela (30s)
  ≤ 1: ABORT — señal débil, requiere reset del pattern
```

Esto NO reemplaza el failure swing ni el RSI 1h gate — va como **capa post-CONFIRMED**.
Solo evalúa en el momento exacto de ejecución.

---

## Datos necesarios — disponibilidad

| Dato | TF | Ya disponible | Costo |
|---|---|---|---|
| Volumen candle confirmador 15m | 15m | ✅ en buffer | 0 API calls |
| CLV candle confirmador | 15m | ✅ en buffer | 0 API calls |
| Minuto de entrada (vela virtual) | 1m | ✅ ya existe | 0 API calls |
| RSI 5m (últimas 3 velas) | 5m | ❌ no existe | +1 API call |
| CVD 5m (últimas 3 velas) | 5m | ❌ no existe | +1 API call (klines 5m) |
| CLV 5m (últimas 3 velas) | 5m | ❌ (calculable de klines 5m) | incluido arriba |

**Capa 1**: zero costo extra de API — usa datos ya presentes en el buffer.
**Capa 2**: 1 API call extra (klines 5m, últimas 6 velas) al momento de CONFIRMED.

---

## Relación con mecanismos existentes

```
Capa existente (pre-CONFIRMED):
  BB touch scanner → filtro per-símbolo → failure swing 15m → RSI 1h gate

Nuevo (en el momento CONFIRMED):
  Entry Confirmation Engine
    ├─ Capa 1: candle 15m confirmador (vol + CLV + velocidad)    ← zero costo
    └─ Capa 2: alineación 5m (RSI_5m + CVD_5m + CLV_5m)         ← 1 API call

Capa existente (post-entrada):
  pressure-1m → guard → TP/SL
```

---

## Por qué este diseño es correcto (y el anterior estaba mal)

**Diseño anterior (descartado):** "calificar peak1 con volumen"
→ Error: el peak1 ya cerró. Es análisis retrospectivo sobre datos que ya vivimos.
→ Problema: agregar score a un candle histórico que probablemente no tiene relación
   con la vela de confirmación actual.

**Este diseño:** evalúa exclusivamente el MOMENTO de ejecución.
→ Correcto: todo es tiempo presente (candle activo + últimas 3 velas 5m).
→ El 15m confirmador y el 5m hablan del flujo AHORA, no de 30 minutos atrás.

---

## Plan de implementación

### Fase 0 — Capa 1 sola (costo cero, riesgo bajo)
Agregar a `rsi-pattern.filter.ts` en el momento del CONFIRMED:
```typescript
const confirmCandle = closedBuf.at(-1); // la vela que rompió el pivot
const volRatio = confirmCandle.volume / baselineVol;
const confirmClv = clv(confirmCandle);
const entryMinute = virtualEntry?.minute ?? 7; // ya existe en el sistema

let score15mConfirm = 0;
if (entryMinute < 5) score15mConfirm++;
if (volRatio > 1.5) score15mConfirm++;
if (direction === 'SHORT' && confirmClv < -0.3) score15mConfirm++;
if (direction === 'LONG' && confirmClv > 0.3) score15mConfirm++;

if (score15mConfirm === 0) → PENDING (esperar siguiente vela)
if (score15mConfirm === 1) → threshold += 1 (más exigente)
```

### Fase 1 — Capa 2 (post-30 trades con Capa 1)
Construir `entry-confirmation-5m.filter.ts` como nuevo `IEntryFilter`:
- Fetch 6 velas 5m del par
- Calcular RSI 5m (9 periodos) sobre esas velas
- Calcular CVD 5m (taker_buy_vol - taker_sell_vol por vela)
- Calcular CLV 5m promedio de las 3 últimas
- Retorna score_5m + razón para el trade log

### Fase 2 — Backtest de ambas capas
Script separado que aplica las reglas sobre los trades históricos:
- ¿Cuántos SL_HIT tenían score_combinado ≤ 2?
- ¿Cuántos TP_HIT tenían score_combinado ≥ 4?
- Target: correlación ≥ 60% para validar

---

## Fuentes

- [Swing Failure Pattern Quality Scoring — QuantVPS](https://www.quantvps.com/blog/swing-failure-pattern-strategy)
- [CVD Divergence Trading Strategy 2026 — Buildix](https://www.buildix.trade/blog/cvd-divergence-trading-strategy-step-by-step-guide-2026)
- [RSI Divergence + SMC Confluence — Quantum Algo](https://www.quantum-algo.com/blog/rsi-divergence-strategy-guide/)
- [CVD Explained — LuxAlgo](https://www.luxalgo.com/blog/cumulative-volume-delta-explained/)
- [The Kingfisher — Candle Exhaustion + CVD](https://docs.thekingfisher.io/tools/candle-exhaustion-indicator-and-cvd)
- [Multi-TF CVD Entry Confirmation — TrueData](https://www.truedata.in/blog/importance-of-cumulative-volume-delta-cvd-and-vd-volume-delta-on-1min-5min-and-15min-bars)
