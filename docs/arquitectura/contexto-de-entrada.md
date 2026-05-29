# Contexto de Entrada — Régimen de Mercado en el Momento del Peak

Documento de síntesis: qué necesita saber el sistema sobre el estado del mercado
ANTES de validar un failure swing como señal de entrada.

Basado en investigación 2026-05-28 + análisis de los trades SOL/LINK de ese día.

---

## El problema central

El RSI failure swing 15m detecta correctamente el patrón técnico.
Lo que no detecta es si ese patrón ocurre en el contexto correcto para ser una reversión real
o si es una pausa dentro de una recuperación alcista.

**La pregunta real antes de entrar:** ¿el peak del RSI es distribución activa
(vendedores entrando) o es simplemente el límite natural de un rebote?

Son dos cosas técnicamente indistinguibles si solo mirás el RSI 15m.

---

## Los 6 regímenes de contexto que importan

### 1. Régimen de volatilidad — ATR expanding vs contracting

**Hallazgo:** los SHORT reversals son más confiables en ATR *contraction*.
En ATR expansion (post-dump, volatilidad alta) las señales de reversión tienen
menor win rate estructural.

```
ATR expanding (ATR actual > ATR promedio 14 velas)
→ el mercado está en movimiento brusco
→ el "peak" puede ser una pausa en movimiento, no un techo
→ SHORT requiere confirmación adicional (PEAK2 preferible)

ATR contracting (ATR actual < ATR promedio 14 velas)
→ volatilidad comprimiéndose → rango estable → mean-reversion es el edge
→ PEAK1 es suficiente con el resto del contexto OK
```

**Lo que tenemos:** ya calculamos ATR en el buffer 15m de RsiPatternFilter
(se usa para umbrales de stale). Agregar `atrRatio = atrCurrent / atrAvg14` al log
no requiere nada nuevo.

**Lo que no tenemos:** el ATR de 1h. El régimen relevante es el 1h, no el 15m.

---

### 2. Régimen Wyckoff — DCB vs acumulación genuina

Esta es la distinción más importante para SHORTs después de un dump.

**Marco conceptual:**

```
REDISTRIBUCIÓN / DCB (SHORT válido):
  → bounce con volumen DECRECIENTE
  → precio NO hace nuevo máximo por encima de la resistencia anterior
  → niveles de soporte no aguantan retests
  → RSI del bounce se queda por debajo del pico previo (divergencia bajista)
  → La recuperación es superficial

ACUMULACIÓN FASE B (SHORT peligroso):
  → precio sube desde el Selling Climax con soporte persistente
  → volumen en subidas > volumen en bajadas dentro del rango
  → CHoCH alcista en 1h dentro del rango
  → Precio se mantiene sobre el nivel del Selling Climax
  → La recuperación AGUANTA — smart money está comprando
```

**Aplicación al caso 2026-05-28:**
El dump de SOL a $79.50 fue un Selling Climax. La recuperación de 8 horas hacia $82.44
tenía las características de Acumulación Fase B:
- Price holding above SC level ($79.50)
- CHoCH alcista en 1h
- Smart money no dejó caer de vuelta al piso

Entrar SHORT en Acumulación Fase B = pelea contra el smart money comprando.

**Señal diferenciadora medible:**
```
DCB (SHORT ok):      vol_recovery_1h < vol_dump_1h  Y  precio NO supera resistencia
Acumulación (SHORT peligroso): precio aguanta SC + CHoCH alcista 1h
```

El `vol_entry` en el peak 15m es una proxy del volumen del bounce, pero la señal
de Wyckoff más poderosa es el CHoCH 1h reciente, que ya tenemos en SignalContext.

---

### 3. Posición respecto al VWAP — fair value anchor

**Hallazgo:** la calidad del SHORT es significativamente mayor cuando el precio está
*por encima* del VWAP. Si el precio está *por debajo* del VWAP, el precio busca
recuperar el fair value — shortearlo es ir contra esa atracción.

```
Precio > VWAP (diario o anclado al dump):
  → precio está en "premium" vs fair value
  → vendedores tienen razón estructural para entrar
  → SHORT más confiable

Precio < VWAP:
  → precio aún no recuperó fair value
  → el mercado tiene razón estructural para subir hasta VWAP
  → SHORT counter-productive, precio tiene imán alcista cerca
```

**Caso 2026-05-28 SOL:** el dump desde $84 arrastró el VWAP hacia abajo (digamos
$81-82 zona). La entrada a $82.44 podría haber sido justo en VWAP o levemente
por encima — zona de transición, no zona de distribución clara.

**Lo que necesitamos:** calcular VWAP anclado al último dump significativo.
No el VWAP diario estándar — el VWAP desde el momento del Selling Climax.

**No existe en el sistema todavía.** Es la adición de mayor valor a investigar
en próxima iteración.

---

### 4. Funding rate trajectory — no el nivel, la dirección

**Hallazgo:** lo que importa no es el funding actual sino su trayectoria desde el washout.

```
Funding post-washout trajectory:

  Muy negativo → neutral → ligeramente positivo (nuestro caso: 0.0029)
  → el mercado está en RECOVERY MODE
  → los shorts que forzaron el dump ya fueron liquidados
  → el equilibrio natural es alcista en el corto plazo

  Neutral → positivo creciente → muy positivo (>0.01%)
  → acumulación de longs sobre-apalancados
  → SHORT válido — el mercado está sobrecomprado en derivados
```

**Proxy medible con datos actuales:**
`funding_entry = 0.0029` de SOL es un valor bajo. Pero comparado con las últimas
4-6 horas de funding (¿venía de -0.01%? ¿de +0.01%?) cambia completamente la lectura.

**No logueamos la trayectoria del funding.** Solo logueamos el valor en el momento
de entrada. Agregar `funding_6h_ago` o `funding_direction` ("rising" / "falling"
calculado como diferencia de las últimas 3 lecturas de funding) sería suficiente.

---

### 5. Volumen en el peak — no ratio aislado sino confirmación de distribución

**Hallazgo de literatura (RVOL):**

```
RVOL < 1.0x en el peak:   sin convicción — ni compradores ni vendedores
RVOL 1.0-1.5x:            volumen normal — señal ambigua
RVOL > 1.5x:              volumen elevado — distribución posible (vendors entrando)
RVOL > 3.0-5.0x:          volumen climático — PROBABLE pico (SHORT de máxima calidad)
```

**Nuestros trades hoy:** SOL 0.86x, LINK 0.69x → ambos por debajo de 1.0x.
Esto es lo más bajo posible — sin vendedores, sin compradores. Zona muerta.
Una señal en zona muerta de volumen en el peak = pausa, no distribución.

**Umbral correcto validado por literatura:** 1.5x (no 1.2x como intuíamos).
El 1.5x tiene respaldo empírico en múltiples estudios de RVOL. El 1.2x no.

**Implementación directa:** vol_entry ya se logea. Solo falta usarlo como gate.

---

### 6. RSI 1h slope — velocidad de la recuperación

**Hallazgo:** el slope del RSI 1h es directamente proporcional a la velocidad
del cambio de tendencia. RSI 1h subiendo rápido desde oversold = impulso real.
RSI 1h subiendo lento = grind sin convicción.

```
rsi1h_delta_3c = RSI_1h[ahora] - RSI_1h[hace 3 velas]

rsi1h_delta_3c > +15pts  → impulso fuerte, RSI 1h cruzando zonas rápido
                          → peak 15m = posible agotamiento real → PEAK1 ok

rsi1h_delta_3c 8-15pts   → subida moderada → zona ambigua
                          → PEAK2 preferible

rsi1h_delta_3c < 8pts    → grind lento = recovery sin impulso
                          → PEAK2 requerido, PEAK1 insuficiente
```

**Lo que no tenemos:** esta métrica no existe en el sistema. El RSI 1h se calcula
solo para el gate (valor puntual en 40-60). No guardamos el histórico de valores 1h
para calcular el delta.

**Próximo paso:** al logear el contexto (Paso 1 del plan), incluir `rsi1h_delta_3c`.
Los datos ya están disponibles en RsiService (serie completa del RSI 1h). Solo hay
que calcular la diferencia.

---

## Tabla de estado del régimen — decisión de entrada

Con todos los factores, la lógica de calidad de señal quedaría:

```
┌─────────────────────────────────────┬──────────────────────────────────────┐
│ CONDICIÓN                           │ IMPACTO EN SEÑAL SHORT               │
├─────────────────────────────────────┼──────────────────────────────────────┤
│ oversoldPlateau.detected = true     │ PEAK2 requerido (no PEAK1)           │
│ chochRecent1h = BULLISH             │ score -1 (ya implementado en ctx)    │
│ CHoCH alcista reciente en 4h        │ score -2 (autoridad macro)           │
│ vol_entry < 1.5x en el peak         │ PEAK2 preferible (PEAK1 = ambiguo)   │
│ vol_entry < 1.0x                    │ señal débil — loguear como riesgo    │
│ ATR 1h expanding (>1.2× promedio)   │ SHORT requiere PEAK2                 │
│ precio < VWAP (anclado al dump)     │ señal de baja calidad estructural    │
│ funding < 0.005% (recovery mode)    │ alerta — mercado no está en greed    │
│ rsi1h_delta_3c > +10pts subiendo    │ RSI 1h en impulso alcista → peligro  │
│ nearestBullishObDist < dist_al_TP   │ TP en riesgo — ajustar TP            │
├─────────────────────────────────────┼──────────────────────────────────────┤
│ vol_entry > 1.5x en el peak         │ PEAK1 suficiente                     │
│ chochRecent1h = BEARISH             │ score +1 (contexto confirma)         │
│ precio > VWAP                       │ SHORT tiene argumento estructural     │
│ ATR contracting                     │ régimen de mean-reversion estable    │
│ funding > 0.01% y subiendo          │ mercado con greed — SHORT confirmado │
└─────────────────────────────────────┴──────────────────────────────────────┘
```

---

## Caso 2026-05-28 evaluado con este marco

```
oversoldPlateau:    PROBABLE (RSI 1h estuvo en ~30-40 durante 8h post-dump)
chochRecent1h:      BULLISH (rebote generó CHoCH alcista en 1h) ← más crítico
vol_entry:          0.86x / 0.69x ← ambos muy por debajo de 1.5x y hasta de 1.0x
ATR 1h:             EXPANDING (el dump aumentó la volatilidad 1h)
precio vs VWAP:     DESCONOCIDO (no logueado)
funding trajectory: RECOVERY (0.0029 = muy bajo, venía del dump)
rsi1h_delta_3c:     DESCONOCIDO (no calculado)
nearestBullishObDist: ~-0.8% (OB alcista $81 con precio en $82.44)

Resultado con el marco:
→ 6 señales de cautela, 0 señales confirmatorias de SHORT
→ Ni PEAK1 ni PEAK2 hubiera sido la entrada correcta con este contexto
→ La operación correcta era: NO ENTRAR o esperar segunda prueba del rango
```

---

## Plan de implementación por prioridad

### Inmediato — solo logging (sin tocar filtros)

Agregar al trade log al conectar SignalContext:
```
oversold_plateau_detected, oversold_plateau_candles
choch_recent_1h_direction
nearest_bullish_ob_dist (%)
context_score_short, context_label_short
rsi1h_delta_3c  (= series[-1] - series[-4] de RSI 1h)
vol_entry (ya existe)
funding_entry (ya existe)
```

### Corto plazo — gates basados en datos acumulados

Una vez con 20-30 trades logueados, validar:
1. ¿vol_entry < 1.5x correlaciona con outcome negativo?
2. ¿oversoldPlateau + SHORT correlaciona con SL_HIT?
3. ¿chochRecent1h BULLISH + SHORT tiene win rate < 50%?

Si las correlaciones son claras → implementar como gates.

### Mediano plazo — métricas nuevas a agregar

Por orden de impacto estimado:
1. **ATR 1h ratio** (atrCurrent1h / atrAvg14 → "expanding" / "contracting")
2. **Funding trajectory** (funding_3h_ago vs funding_now → "rising" / "falling")
3. **VWAP anclado al dump** (VWAP calculado desde el Selling Climax más reciente)

---

## Conexión con documentos existentes

- [rsi-failure-swing.md](rsi/rsi-failure-swing.md) — patrón base, parámetros actuales
- [rsi-context-engine.md](rsi/rsi-context-engine.md) — DCB detection, slope, presets
- [rsi-1h-gate.md](rsi/rsi-1h-gate.md) — gate de contexto HTF actual
- [filtros-tendencia-mtf.md](smc/filtros-tendencia-mtf.md) — CHoCH, walking band, FVG
- [signal-context.service.ts](../../scripts/motor/src/signal-context/signal-context.service.ts) — servicio construido, pendiente de conectar

---

## Fuentes de investigación

- [Wyckoff Secondary Test - TradingWyckoff](https://tradingwyckoff.com/en/test/)
- [Wyckoff Redistribution - ChartGuys](https://www.chartguys.com/chart-patterns/wyckoff-re-distribution)
- [Dead Cat Bounce criteria - Investing.com](https://www.investing.com/academy/analysis/dead-cat-bounce/)
- [Relative Volume (RVOL) thresholds - StockCharts](https://chartschool.stockcharts.com/table-of-contents/technical-indicators-and-overlays/technical-indicators/relative-volume-rvol)
- [RVOL for reversals - PowerTrading Group](https://www.powertrading.group/options-trading-blog/what-is-rvol-in-trading-how-to-use-relative-volume-to-filter-high-probability-setups)
- [VWAP short entry quality - TradingSim](https://www.tradingsim.com/blog/vwap-indicator)
- [ATR regime and signal quality - VT Markets](https://www.vtmarkets.com/discover/average-true-range-atr-indicator-guide-master-volatility-trading)
- [Post-liquidation dynamics - CoinGlass](https://www.coinglass.com/)
- [SMC multi-timeframe dominance - TradingStrategyGuides](https://tradingstrategyguides.com/lecture-6-timeframes-for-smc-traders-multi-timeframe-analysis-and-the-top-down-approach/)
- [RSI slope as momentum metric - Charles Schwab](https://www.schwab.com/learn/story/identifying-trend-reversals-with-rsi)
