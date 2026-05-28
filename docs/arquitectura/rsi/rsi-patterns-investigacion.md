# RSI — Investigación de patrones (Mayo 2026)

## Fuentes consultadas

Wilder (1978 original), Constance Brown (1999), research crypto 2022-2026,
backtests independientes, guías crypto-específicas 2025-2026.
Ver lista completa al final del documento.

---

## Lo que la investigación validó del sistema actual

### Failure Swing 15m — validado ⭐⭐⭐⭐⭐

- `minPivotDrop=7` correcto para crypto (alta volatilidad justifica umbral estricto)
- `CONFIRM_GAP=2.0` reduce falsos positivos por velas de ruido (ATR RSI 15m = 1.5-3.5pts)
- `lookback=12` validado para crypto (reduce patrones stale)
- Win rate con calidad alta (score 70-89%): 70-85% de éxito reportado
- Los floors `TROUGH1_FLOOR_LONG=20` y `PEAK1_CEIL_SHORT=85` son la forma correcta
  de manejar extremos — mejor que hard gates en 70/30

### Gate 40-60 1h — validado ⭐⭐⭐⭐

Wilder + Constance Brown (1999):
```
Bull market: RSI opera en zona 40-90, piso dinámico en 40-50
Bear market: RSI opera en zona 10-60, resistencia dinámica en 50-60
Ranging:     RSI oscila 40-60, rebota en 40 y resiste en 60
```

Gate simétrico 40-60 es correcto para un sistema de mean-reversion:
la condición de entrada asume mercado lateral → dentro del gate = condición cumplida.

Limitación conocida confirmada por investigación:
→ RSI 47 subiendo ≠ RSI 47 bajando (dirección importa, no solo valor)
→ Capa 1B (pendiente) aborda exactamente esto

### Dead Cat Bounce — validado para crypto ⭐⭐⭐

Mecánica confirmada:
- En crypto: momentum algorithms disparan en RSI oversold → bounce mecánico
- Sin estructura de precio que soporte → segunda caída inevitable
- Retrace típico: 20-40% del decline previo
- RSI signature: spike 65-75 → bounce 48-55 → falla bajo 60 → capitulación

Caso AVAX (2026-05-26) — textbook DCB:
```
Spike a 9.5, RSI → 62-65
Bounce a 50, aplanchado 2h (no puede superar 55)
Caída a 9.10-9.20
TP 2.5% (DCB preset) vs TP 1% (default): +130% de ganancia en el mismo trade
```

---

## Patrones nuevos identificados en investigación

### Divergencia Regular ⭐⭐⭐⭐ — ESTRICTO

**Definición:**
```
Bearish: precio hace Higher High, RSI hace Lower High
         → momentum no confirma el nuevo máximo → reversión probable

Bullish: precio hace Lower Low, RSI hace Higher Low
         → agotamiento vendedor → reversión probable
```

**Evidencia:** 50-65% win rate con confirmación. 30-40% son falsos sin confirmar.
Bitcoin Oct 2025 ATH ($126k): divergencia bajista en mensual → corrección 43%.

**Strictness:** ESTRICTO — reglas claras:
1. Precio hace nuevo extremo (HH o LL)
2. RSI no confirma (hace LH o HL en el mismo período)
3. Confirmación: RSI cruza nivel intermedio o precio rompe estructura

**Crypto-específico:** trading 24/7 = sin gaps de apertura = divergencias persisten
más tiempo antes de resolverse (más confiables que en acciones).

**Para Colibrí:**
- **15m**: divergencia bearish/bullish como confirmación adicional al Failure Swing
  → si BB touch coincide con divergencia, setup de mayor calidad
- **1h**: Divergencia bearish 1h + DCB = SHORT de máxima convicción
  → no implementado actualmente, candidato Fase 3

---

### Divergencia Oculta (Hidden Divergence) ⭐⭐⭐ — FLEXIBLE

**Definición:**
```
Hidden Bullish: precio (uptrend) hace Lower Low, RSI hace Higher Low
                → tendencia alcista intacta, continuar comprando dips

Hidden Bearish: precio (downtrend) hace Higher High, RSI hace Lower High
                → tendencia bajista intacta, continuar vendiendo rebotes
```

**Diferencia clave con Regular:** señala CONTINUACIÓN, no reversión.

**Para Colibrí:**
- Sistema es mean-reversion → divergencia oculta es señal CONTRARIA a lo que queremos
- Uso correcto: como **filtro de veto negativo**
  → Si hay hidden bearish div 1h → SHORT riskier (tendencia bajista intacta, el rebote puede ser la señal falsa)
  → Si hay hidden bullish div 1h → LONG riskier (tendencia alcista intacta)
- En crypto puede sostenerse 50+ velas sin resolverse → no usarlo como señal primaria

---

### RSI Midline 50 — Dirección ⭐⭐⭐⭐ — ESTRICTO

**Definición:**
```
RSI > 50 → compradores en control (ganancias > pérdidas en período reciente)
RSI < 50 → vendedores en control (pérdidas > ganancias)
RSI = 50 → equilibrio exacto (raro, usualmente transición rápida)
```

**Validado por Wilder original y confirmado en crypto 2026:**
- BTC Jan 2026 ($92k-$98k consolidation): RSI diario 45-55 → cuando cruzó >55 con convicción → próxima pierna alcista
- La dirección del cruce del midline = cambio de control compradores/vendedores

**Para Colibrí:** Es exactamente la Capa 1B ya diseñada.
La investigación confirma que implementarla post-30 trades es el camino correcto.

---

### RSI Range Shift (Cambio de Régimen) ⭐⭐⭐ — FLEXIBLE

**Definición:**
El rango operativo del RSI de un activo cambia → señal de cambio de régimen.

```
Ranging (lateral): RSI oscila 40-60
Bull regime:       RSI piso sube a 50-55, techo puede llegar a 90
Bear regime:       RSI techo baja a 50-55, piso puede caer a 10
```

**En crypto:** los cambios de régimen ocurren en 2-3 semanas (más rápido que acciones).
Ejemplo ETH 2024 post-ETF: rango 35-65 → 50-85 en 2 semanas tras aprobación.

**Para Colibrí:**
- Análisis post-trade: si algún símbolo acumula pérdidas en una dirección, verificar
  si hay range shift en curso (el gate 40-60 puede estar siendo demasiado permisivo)
- Herramienta de diagnóstico, no de trading activo
- Criterio: si >3 trades perdedores consecutivos en un símbolo → revisar RSI de las últimas 50 velas 1h

---

### RSI-SMA Crossover ⭐⭐⭐ — FLEXIBLE

**Definición:**
```
RSI > SMA(RSI, 14) → momentum bullish
RSI < SMA(RSI, 14) → momentum bearish
Crossover → cambio de momentum
```

**Para Colibrí:**
- **Ya en Capa 2**: "RSI < SMA(RSI) AND both < 55" está en la detección de DCB
- Potencial mejora sin costo de API: agregar como confirmación en el score
  → RSI 1h > SMA(14) + failure swing LONG = +1 punto convicción
  → RSI 1h < SMA(14) + failure swing SHORT = +1 punto convicción

---

### Detector de Régimen (Overbought/Oversold Context) ⭐⭐⭐⭐ — ESTRICTO

**Investigación sobre crypto específicamente:**
```
Crypto bull run:  RSI puede sostenerse >70 durante semanas
Crypto bear run:  RSI puede sostenerse <30 durante semanas
→ Umbrales tradicionales 70/30 son insuficientes para crypto
→ Umbrales recomendados para crypto: 80/20 (moderado) o 85/15 (estricto)
```

**Propuesta — Trend Regime Detector:**
```
Si RSI 1h > 70 durante 3+ velas consecutivas → mercado en uptrend activo
  → Bloquear LONGs adicionales (no comprar cima de tendencia)
  → SHORTs permitidos solo con score muy alto (>8)

Si RSI 1h < 30 durante 3+ velas consecutivas → mercado en downtrend activo
  → Bloquear SHORTs adicionales (no shortear el piso)
  → LONGs permitidos solo con score muy alto (>8) + divergencia bullish

Si RSI 1h en 40-60 durante 3+ velas → mercado lateral confirmado
  → Permiso completo, sistema funciona en condición óptima
```

**Implementación:** usa RSI 1h ya calculado, solo requiere lookback de 3 velas.
Sin costo extra de API.

---

### Plateau / Consolidación en niveles clave ⭐⭐⭐ — FLEXIBLE

**Validado para crypto (BTC Jan 2026 case):**
```
Plateau en 47-52: máxima indecisión → la dirección del breakout = próximo movimiento fuerte
Plateau en 40-44: agotamiento bajista → breakout hacia arriba probable
Plateau en 56-60: agotamiento alcista → breakout hacia abajo probable
```

**Diferencia importante:** el plateau en sí no es señal de trading.
**El breakout del plateau ES la señal** (cuando RSI sale del rango aplanchado con convicción).

**Para Colibrí:**
- Ya en Capa 2 design: correcto
- Timing: plateau + breakout del rango aplanchado + BB touch = combinación de alta calidad

---

### Embedded Condition — NO IMPLEMENTAR ⭐⭐

RSI "atrapado" en banda muy estrecha (48-52) sin salir, precio moviendo mucho.
Evidencia insuficiente, definición ambigua, solo en foros trader.
**Acción: descartar.**

---

## Diferencias crypto vs mercados tradicionales

| Aspecto | Crypto | Acciones/Forex |
|---|---|---|
| RSI extremo persistencia | 70+ puede durar semanas en bull run | Revierte en 1-3 días (acciones) |
| Gaps de apertura | Ninguno (24/7) | Daily resets en apertura |
| Umbrales efectivos | 80/20 o 85/15 para extremos | 70/30 funciona bien |
| Divergencia duración | 50+ velas en diario | 5-15 velas típico |
| Mean-reversion timing | Horas a días | Días a semanas |
| Range shift velocidad | 2-3 semanas | Meses |

**Implicación para el gate 40-60:**
El sistema asume mercado lateral → correcto para mean-reversion.
El riesgo real: en crypto, el "lateral" puede terminar muy abruptamente.
El regime detector (arriba) complementa esta debilidad.

---

## Tabla de evidencia y prioridad de implementación

| Patrón | Evidencia | Strictness | Estado actual | Prioridad |
|---|---|---|---|---|
| Failure Swing 15m | ⭐⭐⭐⭐⭐ | Estricto | ✅ Implementado | — |
| Gate 40-60 1h | ⭐⭐⭐⭐ | Estricto | ✅ Implementado | — |
| Midline 50 dirección | ⭐⭐⭐⭐ | Estricto | Pendiente Capa 1B | Post-30 trades |
| Dead Cat Bounce | ⭐⭐⭐ | Flexible | Pendiente Capa 2 | Post-5 casos |
| Divergencia Regular | ⭐⭐⭐⭐ | Estricto | No implementado | Fase 3 (post-100 trades) |
| Regime Detector | ⭐⭐⭐⭐ | Estricto | No implementado | Fase 2 (post-50 trades) |
| RSI-SMA Crossover | ⭐⭐⭐ | Flexible | Parcial (en DCB) | Agregar como bonus score |
| Plateau breakout | ⭐⭐⭐ | Flexible | Pendiente Capa 2 | Junto con DCB |
| Divergencia Oculta | ⭐⭐⭐ | Flexible | No implementado | Como veto, post-análisis |
| Range Shift | ⭐⭐⭐ | Flexible | No implementado | Diagnóstico post-trade |
| Embedded Condition | ⭐⭐ | Muy flexible | Descartado | — |

---

## Roadmap de implementación basado en investigación

### Fase 1 — Estable (actual)
- ✅ RSI 15m Failure Swing
- ✅ RSI 1h Gate 40-60

### Fase 2 — Post-30 trades
1. **Capa 1B — Midline 50 direction filter**
   - Sin costo de API extra (usa datos RSI ya calculados)
   - Activar si algún band (40-44 o 55-60 LONG) muestra win rate < 45%

2. **Capa 2 — DCB + Plateau preset selector**
   - Activar si 5 casos manuales verificados confirman TP 2.5% > TP 1%
   - Usar RSI-SMA crossover como confirmación interna del DCB

### Fase 3 — Post-50 trades
3. **Regime Detector**
   - RSI 1h > 70 durante 3+ velas → bloquear LONGs
   - RSI 1h < 30 durante 3+ velas → bloquear SHORTs
   - Costo: bajo (mismo lookup RSI 1h)

4. **Range Shift Detector** (diagnóstico)
   - Post-análisis por símbolo si hay pérdidas concentradas

### Fase 4 — Post-100 trades
5. **Divergencia Regular como bonus de score**
   - Divergencia bearish 1h + Failure Swing SHORT 15m = máxima convicción
   - Requiere tracking de peaks/troughs (2-3 API calls extra)

---

## Fuentes

- Wilder, J.W. (1978). New Concepts in Technical Trading Systems
- Brown, Constance (1999). Technical Analysis for the Trading Professional
- StockCharts ChartSchool — RSI reference
- Bulkowski's review of Wilder's RSI
- Plisio.net — RSI Divergence Crypto Guide 2026
- Kraken.com — RSI Divergences
- DexTools — What Is RSI in Crypto Trading 2026
- XS.com — Dead Cat Bounce Trading
- FXOpen — Dead Cat Bounce Analysis
- NCBI — Effectiveness of RSI Signals in Cryptocurrency Market (peer-reviewed)
- RSI Failure Swing Strategy (fx-list.com)
- Mean Reversion RSI Scalping Strategy (atozmarkets.com)
- BB + RSI + Stochastic Scalping Backtested Guide (forextester.com)
