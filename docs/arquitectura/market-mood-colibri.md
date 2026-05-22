# Market Mood — Arquitectura para Colibrí Consciente del Mercado

> Objetivo: que Colibrí sepa en qué tipo de mercado está operando y ajuste su comportamiento
> en consecuencia — sin intervención manual, en tiempo real, con lógica backtesteable.

---

## 1. El problema que resuelve

Colibrí es un sistema de mean-reversion en lateralización. Su edge existe cuando el precio
oscila dentro de un rango. Cuando el mercado entra en tendencia (alcista o bajista sostenida),
el sistema sigue generando señales pero opera contra la marea.

**El sistema no es defectuoso — le falta contexto.**

El día 2026-05-20 ilustra el problema:
- BTC sostuvo tendencia alcista por múltiples velas 1h consecutivas
- Colibrí generó 8 SHORTs (correctos técnicamente por BB)
- El mercado no revirtió → 8 pérdidas, ~$80
- **Ningún filtro técnico individual (OB ratio, RSI, streak) hubiera resuelto esto limpiamente**

Lo que faltó: una lectura de "mood" del mercado antes de que empezaran las entradas.

---

## 2. Dimensiones del Market Mood

El mood de mercado en crypto tiene 3 capas:

```
┌─────────────────────────────────────────────────────────────────┐
│  CAPA MACRO (días / semanas)                                    │
│  ¿En qué fase estructural del mercado estamos?                  │
│  → Determina si el sistema debería estar activo o pausado       │
├─────────────────────────────────────────────────────────────────┤
│  CAPA INTRADIARIA (horas)                                       │
│  ¿BTC está en tendencia o lateralizando hoy?                    │
│  → Determina el sesgo de dirección (más LONGs, más SHORTs, dual)│
├─────────────────────────────────────────────────────────────────┤
│  CAPA MICRO (minutos)                                           │
│  ¿El momentum actual acompaña o va contra la señal?             │
│  → Determina el score final de cada entrada (ya existe parcial) │
└─────────────────────────────────────────────────────────────────┘
```

Los filtros actuales (BTC RSI 1h, OB ratio, streak) operan en la capa micro.
**El hueco es la capa intradiaria y macro — ahí vive el Market Mood.**

---

## 3. Fuentes de datos — Análisis de viabilidad

### 3.1 Fear & Greed Index (alternative.me)

**Qué mide:** sentimiento agregado de crypto — RSI, volumen, momentum, redes sociales, dominancia BTC, tendencias de Google.

**Rango:** 0 (Extreme Fear) → 100 (Extreme Greed)

**API:**
```
GET https://api.alternative.me/fng/?limit=30&format=json
```
- Gratuita, sin auth
- Retorna histórico diario desde 2018
- **Backtesteable: SÍ** — hay datos hasta 2018

**Limitación:** resolución diaria, no intradiaria. No detecta el mood de la tarde si la mañana era diferente.

**Interpretación para Colibrí:**

| Rango F&G | Mood | Sesgo Colibrí |
|---|---|---|
| 0-25 | Extreme Fear | Favorecer LONGs, reducir SHORTs |
| 25-45 | Fear | Modo normal con sesgo LONG leve |
| 45-55 | Neutral | Modo dual — el sistema brilla aquí |
| 55-75 | Greed | Modo normal con sesgo SHORT leve |
| 75-100 | Extreme Greed | Favorecer SHORTs, reducir LONGs o pausar |

**El día 2026-05-20:** F&G probablemente en zona Greed 65-75 → hubiera sugerido reducir SHORTs.

---

### 3.2 BTC Tendencia Intradiaria (4h / 1h)

**Qué mide:** si BTC está en tendencia o lateral en las últimas horas.

**Datos:** Binance klines — ya los tenemos, no hay costo extra.

**Cálculo propuesto — Trend Score 4h:**
```
1. Tomar las últimas 8 velas 4h de BTC
2. Calcular:
   - EMA 8 slope: (ema_actual - ema_hace_4_velas) / ema_hace_4_velas
   - Candle direction streak: velas consecutivas en la misma dirección
   - RSI 4h: ya lo calculamos

3. Trend Score = combinación de los 3:
   - slope > +0.5% → +1 (tendencia alcista)
   - streak ≥ 3 verdes → +1
   - RSI 4h > 60 → +1
   → Score +2/+3 = mercado trending alcista
   → Score -2/-3 = mercado trending bajista
   → Score -1/0/+1 = lateral → Colibrí modo normal
```

**Backtesteable: SÍ** — klines históricas disponibles.

---

### 3.3 TradingView Technical Analysis (via scraping / TAAPI.io)

**Qué mide:** el resumen técnico de TradingView (Buy/Sell/Neutral) sobre múltiples indicadores.

**Opciones de acceso:**
- **TAAPI.io** — API de indicadores técnicos, plan gratuito limitado, pago para uso intensivo
- **TradingView embed** — el widget `/tv-widget-summary` es scrappeable pero frágil y viola ToS
- **Cálculo propio** — replicar la lógica de TradingView (RSI, MACD, EMA, Stoch, etc.) con klines de Binance

**Recomendación: calcular propio.** Ya tenemos las klines. El "TradingView Technical Summary" es en esencia:
- RSI: Buy si <30, Sell si >70
- MACD: Buy/Sell según cruce
- EMA 20/50/100/200: Buy si precio encima, Sell si abajo
- Stochastic: sobrecomprado/sobrevendido

Esto lo podemos implementar sin dependencia externa.

**Backtesteable: SÍ**

---

### 3.4 Funding Rate Agregado (multi-exchange)

**Qué mide:** si el mercado en general está long (funding positivo) o short (funding negativo).

**Ya tenemos:** `BinanceCustomMultiExchangeFunding` para símbolos individuales.

**Extensión para Mood:** funding promedio de los 10 top alts (SOL, AVAX, LINK, DOT, NEAR, ADA, BNB, etc.)

**Señal:**
- Funding promedio > 0.05%: mercado mayoritariamente long → SHORTs más riesgosos
- Funding promedio < -0.03%: mercado mayoritariamente short → LONGs más riesgosos
- Funding cercano a 0: neutral → mejor contexto para Colibrí

**Backtesteable: PARCIALMENTE** — histórico de funding disponible en Binance via
`/fapi/v1/fundingRate?symbol=X&limit=500` pero hay que calcular el agregado manualmente.

---

### 3.5 BTC Dominance + Altcoin Season Index

**Qué mide:** si el dinero fluye hacia BTC (risk-off) o hacia alts (risk-on).

**API:** CoinGecko `/global` → `btc_dominance`

**Señal:**
- BTC dominance subiendo + precio BTC subiendo → rotación a BTC, alts sufren → SHORTs en alts más fáciles
- BTC dominance bajando + precio BTC subiendo → alt season → LONGs en alts más fáciles
- BTC dominance estable → mercado lateral en alts → Colibrí brilla

**Backtesteable: SÍ** — CoinGecko tiene histórico diario desde 2013.

---

### 3.6 On-chain: Liquidaciones Grandes (Coinglass)

**Qué mide:** si hubo una ola de liquidaciones reciente que "limpió" el mercado.

**Señal:** Post-liquidación masiva el precio tiende a estabilizarse → mejor contexto para mean-reversion.

**Acceso:** Coinglass API (requiere key, plan gratuito limitado).

**Backtesteable: PARCIALMENTE** — histórico disponible pero con limitaciones de plan gratuito.

**Prioridad: BAJA** — es información de confirmación, no predictiva.

---

## 4. Selección de fuentes para MVP

Criterio de selección:
1. Backtesteable con datos históricos
2. Sin dependencia de API de pago
3. Resolución adecuada (intradiaria o diaria)
4. Señal interpretable directamente

| Fuente | Resolución | Backtesteable | Costo | Prioridad |
|---|---|---|---|---|
| **BTC Trend Score 4h** (klines propias) | 4h | ✅ Total | $0 | **🔴 Alta** |
| **Fear & Greed Index** | Diaria | ✅ Desde 2018 | $0 | **🔴 Alta** |
| **Funding Agregado** | 8h | ✅ Parcial | $0 | **🟡 Media** |
| BTC Dominance | Diaria | ✅ | $0 | 🟢 Baja |
| TAAPI.io / TradingView | 15m-1h | Limitado | Pago | ❌ Descartar |
| Coinglass Liquidaciones | 1h | Parcial | Freemium | 🟢 Baja |

---

## 5. Cómo se usa el Mood en Colibrí — Lógica propuesta

### 5.1 Mood Score diario (se calcula al inicio del día)

```
Mood Score = Fear_Greed_component + BTC_Dominance_component

Fear_Greed_component:
  F&G 0-25  → -2  (mercado con miedo → penalizar SHORTs)
  F&G 25-45 → -1
  F&G 45-55 →  0  (neutral)
  F&G 55-75 → +1
  F&G 75-100 → +2  (euforia → penalizar LONGs)

BTC_Dominance_component:
  Dom subiendo >1% últimas 24h → +0.5 (rotación a BTC, alts bajistas)
  Dom bajando >1%             → -0.5 (alt season, alts alcistas)
  Dom estable                 →  0

Rango total: -2.5 a +2.5
```

### 5.2 BTC Trend Score intradiario (se actualiza cada hora)

```
BTC_4h_slope = (close_actual - close_hace_4_velas_4h) / close_hace_4_velas_4h * 100

Trend Score:
  slope > +1.5%  → TRENDING_UP    → +2
  slope > +0.5%  → BIAS_UP        → +1
  slope -0.5% a +0.5% → LATERAL  →  0
  slope < -0.5%  → BIAS_DOWN      → -1
  slope < -1.5%  → TRENDING_DOWN  → -2

Además: streak 4h ≥ 3 en misma dirección → ±1 adicional
```

### 5.3 Aplicación al sistema

```
Mood Total = Mood_Diario + BTC_Trend_Score_intradiario
Rango: -4.5 a +4.5

Umbral SHORT:
  Mood Total > +2  → threshold_score_short += 1  (exigir más para SHORT)
  Mood Total > +3  → PAUSAR SHORTs

Umbral LONG:
  Mood Total < -2  → threshold_score_long += 1
  Mood Total < -3  → PAUSAR LONGs

Zona neutral (-2 a +2) → Colibrí modo normal, ambas direcciones
```

**El día 2026-05-20 con este sistema:**
- F&G ~70 → Mood_Diario = +1
- BTC slope 4h > +1.5% sostenido → Trend Score = +2 a +3
- Mood Total ≈ +3 a +4 → **SHORTs PAUSADOS automáticamente**

---

## 6. Roadmap de implementación

### Fase 1 — Validación offline (1-2 semanas)
**Objetivo:** confirmar que el Mood Score tiene valor predictivo histórico antes de tocar producción.

```
[ ] 1.1 Script backtest-mood-score.cjs
    - Descargar Fear & Greed histórico (API alternative.me, 2+ años)
    - Para cada día del pressure-data: calcular BTC Trend Score 4h al timestamp de entrada
    - Cruzar: días con Mood Total > +2 vs WR de SHORTs
    - Días con Mood Total < -2 vs WR de LONGs
    - Verificar: ¿el Mood predice dirección de error?

[ ] 1.2 Backtest Fear & Greed solo
    - ¿Los días F&G > 70 tienen peor WR en SHORTs?
    - ¿Hay correlación estadística?

[ ] 1.3 Backtest BTC Trend Score 4h solo
    - ¿TRENDING_UP días → peor WR en SHORTs?
    - ¿Cuántos trades hubieran sido bloqueados históricamente?
    - ¿Cuál es el Δ PnL si los bloqueamos?
```

### Fase 2 — MoodService en motor NestJS (1 semana)
**Solo si Fase 1 confirma valor estadístico.**

```
[ ] 2.1 Crear MoodService (scripts/motor/src/colibri/mood/mood.service.ts)
    - Consume Fear & Greed API (1x/día al arrancar)
    - Calcula BTC Trend Score 4h (cada hora, misma cache que BtcMomentumFilter)
    - Expone: getMoodScore() → { daily: number, intraday: number, total: number, bias: 'BEAR'|'BULL'|'NEUTRAL' }

[ ] 2.2 Integrar en entry filters
    - MoodFilter implements IEntryFilter
    - Si bias='BULL' y direction='SHORT' → score_threshold += 1
    - Si bias='BULL' con intensidad +3 o más → ABORT SHORT
    - Loguear mood al abrir posición (para seguimiento)

[ ] 2.3 Exponer mood en estado del motor
    - GET http://localhost:7331/mood → estado actual
    - Log al inicio del día con el mood score
```

### Fase 3 — Dashboard y alertas (opcional)
```
[ ] 3.1 Comando /mood en sesión → Claude reporta estado actual del mercado
    - F&G actual + histórico 7 días
    - BTC Trend Score 4h actual
    - Recomendación: Colibrí dual / sesgo SHORT / sesgo LONG / pausar SHORTs / pausar todo

[ ] 3.2 Alerta proactiva al inicio del día
    - Si Mood Total > +2 o < -2 → Claude avisa antes del primer trade
    - "Hoy el mood es BULL fuerte (F&G=72, BTC slope=+2.1%) — SHORTs con score mínimo +1 extra"
```

### Fase 4 — Backtesting extendido con datos reales (post 30 días producción)
```
[ ] 4.1 Cruzar ob_ratio_entry real + mood_score del día → análisis combinado
[ ] 4.2 Validar sizing dinámico: reducir margen en días de mood adverso
[ ] 4.3 Evaluar pausa total en días de Extreme Greed (F&G > 80)
```

---

## 7. Preguntas que responde el backtest de Fase 1

Antes de implementar nada, necesitamos saber:

1. **¿El F&G tiene correlación con el WR de SHORTs en Colibrí?**
   Si F&G > 70 → WR SHORT < 65% → vale la pena como filtro
   Si no hay correlación → descartarlo

2. **¿El BTC Trend Score 4h predice pérdidas mejor que el RSI 1h ya implementado?**
   Son señales distintas (macro vs micro) — pueden ser complementarias

3. **¿Cuántos días del pressure-data habrían sido "pausados"?**
   Si el filtro hubiera pausado el 30% de los días de trading → muy restrictivo
   Si hubiera pausado el 10% pero esos 10% son los peores → perfecto

4. **¿El Mood Score combinado (F&G + BTC 4h) supera a cada componente por separado?**

---

## 8. Limitación importante — el proxy de timestamp

Los trades del pressure-data usan `YYYY-MM-DDT12:00:00.000Z` como proxy.
El BTC Trend Score a las 12:00 UTC puede no reflejar el mood real de la entrada.

**Impacto:** el backtest de Fase 1 tendrá ruido estadístico.
**Mitigación:** usar el mood diario (F&G) que es menos sensible a la hora exacta, y el BTC slope 4h calculado sobre el cierre de las 12:00 UTC como aproximación.

Una vez que tengamos `ob_ratio_entry` con timestamps reales (en ~30 trades), el backtest de Fase 4 será mucho más preciso.

---

## 9. Nota sobre Market Makers y automatización

> "Tanto bot tradeando que los precios no suben de golpe, van con tendencia tranquila"

Esta observación es correcta y tiene implicaciones:

- Los HFT y market makers **amortiguan** los movimientos bruscos → menos spikes
- Los movimientos son más **lentos pero persistentes** → tendencias suaves que duran más
- El BB en este contexto se desplaza gradualmente → el "techo" sigue subiendo mientras Colibrí espera el rebote

**Consecuencia para el sistema:** en mercados dominados por algos, el mean-reversion funciona
en escalas de tiempo más cortas (15m-30m) pero falla en escalas más largas (horas) cuando hay tendencia.

El Mood Score captura exactamente esto: si el mercado está tendiendo suavemente hacia arriba
(baja volatilidad, slope positivo persistente), el filtro lo detecta y bloquea los SHORTs
**antes** de que entren, no después.

---

## Referencias y archivos relacionados

- `scripts/motor/src/colibri/entry-filters/btc-momentum.filter.ts` — filtro BTC RSI 1h ya activo
- `scripts/motor/src/colibri/entry-filters/entry-filter.interface.ts` — interfaz a implementar
- `scripts/backtesting/pilar2-direccional/colibri/validate-btc-trend.cjs` — backtest streak/RSI
- `scripts/backtesting/pilar2-direccional/colibri/validate-btc-rsi-threshold.cjs` — backtest threshold
- `docs/modelos/pilar2-smc-bb.md` — documentación del modelo SMC+BB

---

*Documento creado: 2026-05-21*
*Estado: ANÁLISIS — pendiente validación estadística (Fase 1)*
