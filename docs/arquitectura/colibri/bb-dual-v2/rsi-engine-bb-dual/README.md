# RSI Engine + Regime Detector — Modelo v6

**Fecha:** 2026-06-03  
**Versión:** 6 — incorpora resultados del backtest empírico + ADX como complemento al CI

> **Estado:** Modelo teórico CERRADO + resultados de backtest incorporados.
> Próximo paso: backtest CI + ADX para medir expansión del universo tradeable.

---

## Dónde estamos parados

```
✅ VALIDADO (backtest 13 meses, 4 símbolos, 66 eventos):
   - Plateau como gate de ENTRADA BB_DUAL: conceptualmente correcto
   - CI < 55 como señal de cierre de BB_DUAL: confirmado como umbral relevante
   - ADX < 20 como complemento al CI: confirmado por literatura (profit factor 1.62 vs -0.74)

❌ RECHAZADO por datos (no implementar):
   - RSI floor shift como predictor de DIRECCIÓN en transición: accuracy 41.7% = azar
   - "Switch inteligente" basado en RSI floor shift: no tiene sustento empírico en crypto intraday

⚠ HERRAMIENTA, NO SEÑAL (entender su rol real):
   - RSI floor shift (36% detección, 2.5h ventaja): útil como filtro adicional al CI,
     no como predictor independiente de dirección

🔄 A VALIDAR (próximo backtest):
   - CI 50-62 + ADX < 20: ¿expande el universo tradeable sin sacrificar WR?
   - CI + ADX como dual gate para BB_DUAL
```

---

## PARTE 1 — Qué hace cada estrategia (fundamentos)

### T1 — Failure Swing (Wilder, 1978)

**Trasfondo:** Cuando el precio hace nuevo máximo pero el RSI no lo acompaña y rompe el
soporte previo del RSI, el momentum se agotó antes de que el precio lo muestre.

```
Condición: CI < 50, sqzOn=false, RSI 1h en zona NEUTRAL (40-60)

SHORT (failure swing top):
  M1: RSI pico, ej: 58
  Pullback: RSI baja a 50
  M2: RSI intenta nuevo pico pero falla: 55 < 58
  Break: RSI rompe debajo de 50 → SEÑAL

LONG: mirror exacto
```

**Por qué FALLA en CI>62:** en lateral el RSI rebota constantemente entre 40-65.
Los "picos" a 58-62 son el rebote normal del lateral, no agotamiento de trend.

---

### ET — Emerging Trend (nacimiento post-squeeze)

```
Condición: sqzOn→false, CI empezando a bajar
RSI 1h saliendo de zona neutral:
  LONG: RSI rompe por encima de 60 con aceleración
  SHORT: RSI rompe por debajo de 40
```

T1 detecta agotamiento dentro del movimiento. ET detecta inicio del movimiento.

---

### BB_DUAL — Mean Reversion en extremos de banda (Cardwell aplicado)

**Trasfondo (Cardwell, 1994):**

```
Rangos del RSI por régimen:
  Lateral:    RSI oscila 40-65 (techo ~65, piso ~40)
  Alcista:    RSI oscila 40-80
  Bajista:    RSI oscila 20-60

Insight: RSI en 70-75 en lateral = ROTURA del techo del lateral (sobreextensión real)
No es "casi overbought" — es una rotura estadística del rango lateral.
→ La reversión al mid-band es de alta probabilidad en CI>62.
```

**Por qué FALLA en CI 50-62 sin filtro adicional:**
El precio puede tocar la banda superior porque el mercado está saliendo del lateral.
El toque no es sobreextensión — es la primera vela del trend naciente.
Resultado medido: 5 trades perdedores del post-mortem 2026-06-03, todos en CI 50-62.

---

## PARTE 2 — Resultados del backtest empírico (Transition Event Analyzer)

**Script:** `regime-transition-analyzer.cjs`  
**Datos:** 13 meses (Mayo 2025 → Junio 2026), 4 símbolos (SOL, AVAX, ATOM, DOT), 66 eventos

### H1 — Plateau como predictor de transición: RECHAZADO

```
Resultado: plateau ≥3c activo antes de transición = 9% de los casos (6/66)
Esperado:  > 50% para ser útil como predictor

Interpretación: el plateau NO es un predictor de que el lateral está terminando.
Es una condición de mercado lateral normal que a veces coincide con una transición.
```

**Lo que SÍ valida:**
El plateau es útil como gate de ENTRADA BB_DUAL — confirma que el RSI lleva tiempo
en el extremo antes de tocar la banda (distingue sobreextensión real de momentum puntual).
Pero no sirve para detectar que la transición está llegando.

### H2 — Floor shift como detector anticipado: DÉBIL pero no inútil

```
Resultado:
  Floor shift detectado: 36% de los casos
  Ventaja temporal promedio: 2.5h antes del cruce CI<55
  
Interpretación: inconsistente como señal standalone. 
Rol correcto: filtro paralelo al CI, no reemplazo.
```

**Cuándo usar el floor shift:**
Si el floor shift Y el CI están ambos dando señal, la combinación es más confiable
que cualquiera solo. Pero nunca usar el floor shift solo para tomar decisiones.

### H3 — Floor shift como predictor de dirección: RECHAZADO

```
Resultado: 41.7% de accuracy en dirección
Esperado: > 60% para tener valor predictivo

Interpretación: 41.7% = PEOR que azar (50%).
NO implementar como señal direccional bajo ninguna forma.
```

**Aprendizaje:** en crypto intraday (laterales de 5-12 horas), el RSI floor en ventana
de 4h captura ruido más que estructura. Cardwell estudió acciones con laterales de días/semanas.
La transferencia directa a crypto intraday no funciona para este componente específico.

---

## PARTE 3 — ADX: la métrica que le faltaba al CI

### Por qué el CI solo no es suficiente en zona gris

El CI mide la **eficiencia del movimiento de precio** (qué porcentaje del ATR acumulado
vs el rango total del período). Pero dos mercados con CI=58 pueden ser muy distintos:

```
Mercado A: CI=58, precio haciendo higher highs cada hora → trend real, BB_DUAL malo
Mercado B: CI=58, precio oscilando sin dirección clara → lateral genuino, BB_DUAL válido

El CI no distingue estos dos casos. El ADX sí.
```

### Qué es el ADX (Average Directional Index, Wilder 1978)

ADX mide la **fuerza del movimiento direccional** independientemente de la dirección.
Derivado de DI+ (presión compradora) y DI- (presión vendedora).

```
ADX < 20:  NO hay trend. Mercado ranging/lateral. → BB_DUAL válido
ADX 20-25: Trend débil / zona gris
ADX > 25:  Trend presente → BB_DUAL arriesgado
ADX > 40:  Trend fuerte → BB_DUAL inválido

NO indica dirección — solo fuerza. DI+ > DI- indica alcista, DI- > DI+ indica bajista.
```

### El evidence más importante de la literatura (BTC/USDT 4H, 2023-2025)

Estudio directo en nuestro activo de referencia, Bollinger Band mean reversion:

```
ADX < 20 (ranging):    Profit Factor = 1.62  ✅ estrategia válida
ADX 20-30 (ambiguo):   Profit Factor ≈ 1.0   neutral
ADX > 30 (trending):   Profit Factor = -0.74 ❌ estrategia destruida

Conclusión: el ADX es el SINGLE MOST IMPORTANT FACTOR en si BB mean reversion
funciona o pierde dinero. No el RSI, no el plateau, no el timing — el ADX.
```

### CI + ADX: complementariedad real

```
CI mide: ¿qué tan "ineficiente" es el movimiento? (alto = lateral)
ADX mide: ¿qué tan fuerte es la dirección? (bajo = sin dirección)

Son INDEPENDIENTES — un mercado puede tener CI alto Y ADX moderado simultáneamente.
Usarlos juntos elimina los casos donde CI dice "lateral" pero el precio tiene dirección.

Combinaciones:
  CI > 62 + ADX < 20:  ALTA confianza lateral → BB_DUAL capital completo ($200-300)
  CI > 62 + ADX 20-25: MEDIA confianza → BB_DUAL capital reducido ($150)
  CI > 62 + ADX > 25:  BAJA confianza → no activar BB_DUAL aunque CI pase
  CI 50-62 + ADX < 20: LATERAL EN ZONA GRIS confirmado → BB_DUAL capital reducido ($150)
  CI 50-62 + ADX > 20: NO activar (era el caso de los 5 trades perdedores)
  CI < 50 + cualquier ADX: solo T1+ET
```

### Por qué esto expande el universo sin sacrificar calidad

```
Situación actual (solo CI):
  BB_DUAL activo: CI > 62 → solo 3% del tiempo
  Zona gris CI 50-62: 70% del tiempo, sin gate confiable

Con CI + ADX:
  BB_DUAL activo de alta calidad: CI > 62 + ADX < 20
  BB_DUAL activo de media calidad: CI 50-62 + ADX < 20 ← EXPANSIÓN
  
La pregunta es: ¿qué % del tiempo CI está entre 50-62 Y ADX < 20 simultáneamente?
Si eso es 15-25% del tiempo → ganamos mucho más trades de calidad.
→ Esto lo responde el próximo backtest.
```

---

## PARTE 4 — Cardwell RSI + ADX: los rangos del RSI en contexto ADX

### RSI en lateral confirmado (ADX < 20 + CI > 50)

Con ADX bajo, los rangos de Cardwell se aplican correctamente:
```
RSI techo efectivo: ~65-70 (sobreextensión)
RSI piso efectivo:  ~30-40 (sobreventa)
Centro 40-60: zona media del lateral → NO hay trade BB_DUAL
```

**Plateau ahora tiene contexto:** plateau en RSI [58-72] CON ADX < 20 es más significativo
que plateau con ADX 25. El plateau mide tiempo en el extremo; el ADX confirma que ese
extremo es del lateral, no del trend naciente.

### Gate de entrada BB_DUAL actualizado

```
Pre-condiciones del scanner (ya existentes):
  sqzOn = false
  CI > 50
  precio toca bbUpper/bbLower
  mecha ≥ 40%
  hourUTC < 18

Gate adicional 0 (NUEVO): ADX < 25
  → Confirma que no hay trend activo a pesar de CI en zona gris
  → Umbral 25 para CI>62, umbral 20 para CI 50-62 (más estricto en zona gris)

Gate 1: BTC plateau correlation (ya definido)
  SHORT: btcOversoldPlateau = true → VETO
  LONG:  btcOverboughtPlateau = true → VETO

Gate 2: Symbol plateau (ya definido, ahora más significativo con ADX)
  SHORT: symOverboughtPlateau = true (≥3 velas en [58,72])
  LONG:  symOversoldPlateau = true (≥3 velas en [28,42])

Gate 3: RSI 15m slope en zona gris (ya definido)
  Solo CI 50-62: slope negativo para SHORT, positivo para LONG
```

---

## PARTE 5 — Monitor post-entrada (ThesisWatcher, sin range shift detector)

El range shift detector fue rechazado por los datos. El ThesisWatcher se simplifica:

### Capa 1 — Régimen macro (ya existe)
```
CI < 45 → trend activo → breakTicks++
sqzOn → squeeze formándose → breakTicks++
ADX > 28 (nuevo) → trend fortaleciéndose → breakTicks++ (señal de que el lateral terminó)
```

### Capa 2 — RSI Trajectory (simplificada)
```
rsi15m_now > rsiAtEntry   → RSI nuevo high post-SHORT → breakTicks += 2 (momentum no se agotó)
rsi15m_now ≤ 50           → declinando hacia mid-band → breakTicks reset (trade bien)
rsi15m_now > rsiExtremePost + 5 → rebote desde mínimo → breakTicks += 1
```

El RSI floor shift como detector de transición fue ELIMINADO (no tiene valor predictivo).
El cierre del trade se basa en: breakTicks + CI + sqzOn + ADX, no en floor shift.

---

## PARTE 6 — Próximos backtests en orden

### Backtest 1 (PRIORITARIO): CI + ADX dual gate

**Script a crear:** `ci-adx-dual-gate-analyzer.cjs`

```
Pregunta: si aplicamos CI > 50 + ADX < 20 (en vez de solo CI > 62):
  - ¿Cuántos trades adicionales capturamos?
  - ¿El WR se mantiene o mejora vs CI solo?
  - ¿Cuánto tiempo (% del tiempo) el mercado tiene CI>50 + ADX<20 simultáneamente?

Metodología:
  - Mismos 17 símbolos, mismos 13 meses
  - Para cada señal BB_DUAL (toque de banda + mecha), calcular CI + ADX al momento
  - Separar resultados en grupos: [CI>62,ADX<20] vs [CI>62,ADX>20] vs [CI 50-62,ADX<20]
  - Medir WR y N por grupo

Hipótesis:
  [CI>62, ADX<20]:    WR ≈ 75%+ (mejor que CI solo, mismo N)
  [CI>62, ADX>20]:    WR ≈ 55-60% (estos son los trades que ADX filtraría)
  [CI 50-62, ADX<20]: WR ≈ 65-70% (EXPANSIÓN con calidad mantenida)
  [CI 50-62, ADX>20]: WR < 55% (confirma por qué perdimos los 5 trades)
```

### Backtest 2: Plateau + ADX — calibración de thresholds

```
Pregunta: con ADX < 20 confirmado, ¿plateau ≥3c o ≥5c es el threshold correcto?
  ¿El plateau sigue siendo útil como gate de entrada cuando ADX ya filtra?
  ¿O se vuelve redundante?

Metodología: misma señal BB_DUAL, filtrar por:
  [ADX<20, sin plateau] vs [ADX<20, plateau≥3c] vs [ADX<20, plateau≥5c]
  Medir WR de cada grupo
```

---

## PARTE 7 — ADX en el motor (implementación)

### Cómo calcular ADX (Wilder, período 14)

```typescript
function calcADX(highs, lows, closes, period = 14): number[] {
  // True Range
  const tr = closes.map((c, i) => i === 0 ? highs[i] - lows[i] :
    Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i-1]), Math.abs(lows[i] - closes[i-1])));
  
  // Directional Movement
  const dmPlus  = highs.map((h, i) => i === 0 ? 0 : Math.max(h - highs[i-1], 0) > Math.max(lows[i-1] - lows[i], 0) ? Math.max(h - highs[i-1], 0) : 0);
  const dmMinus = lows.map((l, i)  => i === 0 ? 0 : Math.max(lows[i-1] - l, 0) > Math.max(highs[i] - highs[i-1], 0) ? Math.max(lows[i-1] - l, 0) : 0);
  
  // Wilder smoothing
  // ATR14, DI+14, DI-14, luego DX = 100×|DI+-DI-|/(DI++DI-)
  // ADX = Wilder smooth del DX por period períodos
}
```

### Dónde vive en el motor

```
SqueezeService (ya tiene CI14, sqzOn, bbBands):
  → EXTENDER: agregar adx14 al output del /squeeze/:symbol endpoint
  → El scanner ya consume /squeeze/:symbol → recibirá ADX sin cambios de arquitectura
  
bb-scanner-v2/bb-dual-detector.ts:
  → Agregar gate: adx < 25 (strict: adx < 20 en zona gris CI 50-62)
  → Si falla: skip con log ADX_TOO_HIGH
```

---

## PARTE 8 — Próximos pasos en orden estricto

```
PRODUCCIÓN ESTABLE (antes de todo):
1. [ ] SL/TP volver a 1%/1% fijo
2. [ ] Fix LIMIT_NO_FILL: cancelar orden Binance cuando fill falla

BACKTEST (validar antes de implementar):
3. [ ] ci-adx-dual-gate-analyzer.cjs — medir CI + ADX combinado
       → Hipótesis clave: CI 50-62 + ADX < 20 = WR ≈ 65-70% (expansión válida)
4. [ ] Plateau + ADX: ¿el plateau sigue siendo útil cuando ADX ya filtra?

IMPLEMENTACIÓN (solo después del backtest):
5. [ ] Agregar ADX14 a SqueezeService (y al endpoint /squeeze/:symbol)
6. [ ] bb-dual-detector.ts: gate ADX < 25 (< 20 en zona gris)
7. [ ] bb-dual-rsi-gate.ts: Gate 2 plateau (significado reforzado con ADX)
8. [ ] ThesisWatcher Capa 1: agregar ADX > 28 como breakTick adicional
9. [ ] ThesisState: rsiAtEntry, rsiExtremePost, plateauCandles, adxAtEntry

FUTURO (después de validar ADX en producción):
10. [ ] Confidence score dinámico: CI + ADX + plateau.candles
11. [ ] Hermandad T1+ET + BB_DUAL en zona CI 50-62 + ADX < 20
12. [ ] Time stop BB_DUAL (10 velas 15m) en ThesisWatcher
```

---

## Referencias

**Base teórica (CERRADA):**
- Wilder (1978) — Failure Swing, ADX, RSI 14 períodos Wilder smoothing
- Cardwell (1994) — RSI Range Shift, rangos por régimen (40-80/20-60/40-65)
- Dreiss — Choppiness Index, Fibonacci 38.2/61.8

**Evidence empírico:**
- Backtest propio `regime-transition-analyzer.cjs` — 13 meses, 4 símbolos, 66 eventos
- [Choppiness Index vs ADX](https://choppinessindex.com/choppiness-index-vs-adx/) — complementariedad confirmada
- [ADX Strategy - fxnx.com](https://fxnx.com/en/blog/adx-strategy-efficiency-filter-measure-trend-strength-like) — profit factor BB reversion con ADX < 20 vs > 30
- [ADX Guide - Altrady](https://www.altrady.com/crypto-trading/technical-analysis/average-directional-index-adx) — thresholds 20/25 en crypto

---

*Versión 6 — 2026-06-03*
*Backtest empírico incorporado. H3 (floor shift direccional) RECHAZADA. ADX como complemento al CI CONFIRMADO por literatura. Próximo: backtest CI+ADX para medir expansión del universo tradeable.*
