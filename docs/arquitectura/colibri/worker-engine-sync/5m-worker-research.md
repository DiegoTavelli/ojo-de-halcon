# Worker 5m — Investigación y decisiones de diseño

> Investigado: 2026-05-31
> Motivación: el worker usa la vela 15m en formación para CLV y volRate — ambas métricas
> son inherentemente ruidosas sobre una vela no cerrada. Esta doc consolida la evidencia
> literaria y las decisiones de arquitectura resultantes.

---

## Hallazgo 1 — CLV sobre vela parcial es un error categórico

La fórmula `(close - low) / (high - low) * 2 - 1` es una métrica de post-cierre por definición
(Chaikin, Accumulation/Distribution Line). Usarla sobre una vela en formación introduce dos problemas:

**Denominador en expansión:** el rango `(high - low)` sigue creciendo durante los primeros 7-10
minutos de una vela 15m. Un rango comprimido (minuto 1-3) infla artificialmente el CLV a valores
extremos (+0.9 o -0.9) para movimientos moderados — lecturas que se revierten cuando el rango
se expande.

**Cierre no final:** el "close" es el último tick del momento, no el cierre definitivo de la vela.
Una vela que al minuto 5 muestra CLV = -0.7 (favorable para SHORT) puede cerrar en +0.2.

**Consenso en literatura:** los patrones de velas son válidos solo cuando la vela está completamente
cerrada. Usar una vela formándose para CLV de ejecución es ruido, no señal.

**Fuente directa (MQL5 "Intra-bar Pressure" research):**
> "For execution filters, the closed candle is the appropriate input. The intra-bar pressure reading
> is meaningful only for overlay indicators, not for decision logic."

---

## Hallazgo 2 — Vela 5m cerrada es el estándar MTF para ejecución

En sistemas multi-timeframe (MTF), la práctica estándar documentada es:
- El contexto y el patrón vienen del timeframe mayor (15m en nuestro caso).
- La **ejecución** se refina en el timeframe inmediatamente inferior (5m).

Múltiples fuentes confirman que el 5m es el "execution timeframe" cuando la señal viene de 15m:
> "After confirming the structure on the 15M chart, go even lower (5M, 3M, or 1M) to find the
> exact entry point." — TrendRider MTF Analysis

La ventaja clave: la vela 5m cerrada tiene un H/L/C completo y no repinta. El CLV calculado
sobre ella es un número estable que refleja la presión real del mercado durante esos 5 minutos.

**Dentro del worker (minuto 5-12 de la vela 15m):**
- Min 5 → hay 1 vela 5m completamente cerrada (min 0-5)
- Min 10 → hay 2 velas 5m cerradas
- Min 12 → hay 2 velas 5m cerradas (la tercera aún no cerró)

El worker siempre tiene al menos **1 vela 5m cerrada disponible** desde el minuto 5.

---

## Hallazgo 3 — VolRate: normalización por /3 es válida con caveats

El volumen intra-barra no se distribuye uniformemente — patrón en U (más volumen al inicio
y final de la vela 15m). Sin embargo, para un filtro binario ("hay volumen elevado o no"),
la aproximación `vol5m_expected = vol15m_avg / 3` es suficiente.

**Baseline correcto para la vela 5m cerrada:**
```
vol5m_baseline = vol20avg_15m / 3   ← "lo normal" para una vela 5m
volRate5m = vol_last_closed_5m / vol5m_baseline
```

Threshold razonable: `volRate5m > 1.0` (la vela 5m tuvo volumen normal o superior).
Para señal más fuerte: `> 1.5` (50% sobre lo esperado).

**Ventaja sobre el método actual:**
Actualmente `volRate = volume_15m_accumulated / (minutosElapsed/15 × vol20avg)`.
Al minuto 5, tienes `5/15 = 0.33` como divisor — pero eso asume distribución uniforme,
que no existe. Resultado: lecturas erráticas al principio de la vela.

---

## Hallazgo 4 — RSI period: 14 para engine, 14 (o 9) para velocity

**Engine (failure swing detection): RSI 14 Wilder — mantener.**

El failure swing es un patrón geométrico en la curva RSI: dos peaks con el segundo más bajo
(SHORT) o dos troughs con el segundo más alto (LONG). Este patrón requiere suficientes datos
para distinguir peaks/troughs reales de ruido. Con RSI 9, la curva es más rugosa — el segundo
peak puede parecer más bajo simplemente por una vela noisy, no por momentum real.

Bulkowski's research sobre RSI: los períodos cortos (<10) generan más señales falsas en mercados
laterales porque cada vela tiene peso mayor en el cálculo. Wilder eligió 14 precisamente para
balancear sensibilidad y estabilidad en el rango de días/semanas — para 15m, el mismo balance
se traslada correctamente.

**Worker (velocity signal): RSI 14 con liveCandle:true — mantener.**

La velocidad RSI en el worker mide el cambio del RSI entre snapshots de 20s. El período 14
con `liveCandle:true` ya captura la dinámica en tiempo real. RSI 9 daría respuesta más rápida
pero también más ruido — dado que los thresholds actuales (+1.0 / -2.0) son conservadores,
RSI 14 es adecuado. Postergado para validar con datos si RSI 9 mejora el velocity signal.

---

## Hallazgo 5 — OB polling: 20s es adecuado, consistencia 2-snaps es mejora válida

La literatura de HFT documenta que el OB imbalance signal es predictivo principalmente en
ventanas de 50ms a 5 minutos. A 20s de polling:
- Cada snapshot es casi independiente del anterior (el libro ya se renovó múltiples veces).
- No es HFT — es execution timing. El valor es binario: "¿está el libro sesgado ahora?"

**20s es el intervalo correcto** para una ventana de decisión de 30-90 segundos.

**Mejora validada:** requerir 2 snapshots consecutivos con el mismo sesgo OB antes de contar
como confirmación. Esto extiende el requisito de permanencia del sesgo a ~40s — dentro del
rango documentado de validez de señal OB (~1-5 min).

**No implementado todavía** — propuesta para siguiente iteración de datos.

---

## Decisión de arquitectura — cambio al worker

### Cambio a implementar

**Antes (actual):**
```typescript
// Worker usa vela 15m en formación para CLV y volRate
const ohlcv = await getFreshCandleOhlcv();  // limit=2, toma la última fila (formándose)
const midClv = (ohlcv.close - ohlcv.low) / (ohlcv.high - ohlcv.low) * 2 - 1;
const volRate = ohlcv.volume / (minutesElapsed / 15 * vol20avg);
```

**Después (5m closed candle):**
```typescript
// Worker usa última vela 5m CERRADA para CLV y volRate
const klines5m = await getKlines({ interval: '5m', limit: 3 });
const c5m = klines5m[klines5m.length - 2];  // [-2] = última CERRADA ([-1] es la formándose)
const midClv5m = (c5m.close - c5m.low) / (c5m.high - c5m.low) * 2 - 1;
const vol5m_baseline = vol20avg / 3;
const volRate5m = c5m.volume / vol5m_baseline;
```

### Qué no cambia

| Indicador | Dato | Razón |
|---|---|---|
| RSI velocity | Live 15m (liveCandle:true) | Es el único que cambia entre snaps de 20s correctamente |
| OB ratio | Live depth cada snap | Signal de 20-40s de validez, correcto refrescar cada 20s |
| bodyBias | Vela 15m formándose | Se mantiene como señal débil auxiliar (close vs open del 15m) |
| vol20avg | Promedio 15m heredado del engine | Es el baseline correcto — base para derivar vol5m_baseline |

### Sobre bodyBias

El `bodyBias` sigue la vela 15m formándose — no es necesariamente malo para este uso:
lo que queremos saber es si "en el contexto 15m, el precio está yendo en la dirección correcta
desde el open de esta vela". La vela 5m cerrada más reciente puede venir de la dirección
opuesta si el 15m abrió antes y viene corrigiendo.

Propuesta: conservar `bodyBias` de la vela 15m (close_15m vs open_15m) como ahora, y agregar
`bodyBias5m` del cierre de la vela 5m como factor adicional de score.

---

## Tabla de implementación

| Cambio | Indicador | Estado | Prioridad |
|---|---|---|---|
| CLV → vela 5m cerrada | midClv | **IMPLEMENTAR** | Alta |
| VolRate → vela 5m cerrada + /3 | volRate | **IMPLEMENTAR** | Alta |
| bodyBias5m opcional | bodyBias5m | Propuesta | Media |
| OB 2-consecutive-agreement | obRatio consistency | Propuesta post-datos | Baja |
| RSI velocity RSI 9 | rsiAtSnapshot | Postergado | Baja |

---

## Logs y validación

Al implementar, los logs del worker deben distinguir explícitamente:
```
[WORKER SNAP] AVAXUSDT SHORT min=6 clv5m=-0.62(5m✓) volR5m=1.4✓ ob=0.51✓ body15m=✓ rsiV=-1.2 score=4
```

Donde `clv5m` y `volR5m` indican que se usó el dato 5m cerrado.
El campo `(5m✓)` en el log confirma visualmente la fuente del dato.

---

*Fuentes principales:*
- *MQL5 "Price Action Analysis Toolkit Part 55: Intra-bar Pressure"*
- *TrendRider "Multi-Timeframe Analysis: Filter 80% False Signals"*
- *QuantVPS "Order Flow Imbalance Signals for High Frequency Traders"*
- *arXiv "Order Book Filtration and Directional Signal Extraction at High Frequency"*
- *Bulkowski's RSI research — thepatternsite.com*
