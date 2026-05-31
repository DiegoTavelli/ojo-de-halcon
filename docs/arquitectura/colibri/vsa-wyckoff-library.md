# Librería VSA / Wyckoff / RSI — Fuentes y Conceptos Clave

Propósito: referencia de lectura independiente. Cada sección indica qué buscar y qué aprender.
Los documentos técnicos del sistema viven en `candle-patterns/`.

---

## 1. VSA — Volume Spread Analysis

### Fuentes esenciales
| Autor / Fuente | Qué buscar | Disponible en |
|---|---|---|
| **Tom Williams** | *Master the Markets* — el libro original de VSA. Capítulos 3-5 sobre No Demand/No Supply | PDF libre en foros de trading |
| **Anna Coulling** | *A Complete Guide to Volume Price Analysis* — versión más accesible de VSA moderno | Amazon / Kindle |
| **ATAS Blog** | Artículos sobre VSA + cluster analysis, No Demand/No Supply en crypto | atas.net/volume-analysis |
| **PyQuantLab** | Implementación algorítmica de VSA — código Python con backtests | Buscar "PyQuantLab VSA" en Medium/GitHub |

### Conceptos clave a leer
- **No Demand bar**: up-bar + vol < 50% de las 2 velas anteriores + spread estrecho. Señal de distribución silenciosa. Necesita contexto — sola no es entrada.
- **No Supply bar**: down-bar + vol bajo + spread estrecho. Equivalente alcista — sin vendedores, precio sube.
- **Effort vs Result (EvR)**: vol alto con poco movimiento = absorción. Vol bajo con mucho movimiento = momentum real. Fórmula: `spreadRatio / |NTI|`
- **Stopping Volume**: vela de alto vol que frena un movimiento. Puede ser SC o SOW según el contexto.
- **Test**: vela que "testea" si quedan vendedores/compradores. Vol bajo + precio no cae = no hay vendedores = alcista.

### Por qué lo aplicamos
VSA da el triplete completo: **Volumen (esfuerzo) + Spread (resultado) + Cierre (dirección)**. Cualquier señal que solo tiene 1 de 3 tiene baja confianza. El objetivo del sistema es detectar patrones donde los 3 ejes coinciden.

---

## 2. Wyckoff — Distribución y LPSY

### Fuentes esenciales
| Autor / Fuente | Qué buscar | Disponible en |
|---|---|---|
| **Richard D. Wyckoff** | *The Richard D. Wyckoff Course in Stock Market Science* — el original. Denso pero completo. | Wyckoff Stock Market Institute (wyckoffsmicourse.com) |
| **Hank Pruden** | *The Three Skills of Top Trading* — Wyckoff moderno con psicología | Amazon |
| **TrendSpider Academy** | "Wyckoff Distribution Pattern" — explicación visual moderna | trendspider.com/learning-center |
| **Aron Groups** | "Last Point of Supply (LPSY): Wyckoff Entry Guide" — el concepto que implementamos | arongroups.co/forex-articles |
| **Gavin Holmes** | *Trading in the Shadow of the Smart Money* — Wyckoff en mercados modernos | Amazon |

### Las 5 fases de distribución (resumen operativo)
```
Fase A: Preliminary Supply (PSY) + Buying Climax (BC) + Automatic Reaction (ARR)
        → mercado empieza a recibir oferta institucional
Fase B: Secondary Test (ST) + UTAD preliminar
        → construcción del rango, múltiples tests
Fase C: UTAD — Upthrust After Distribution
        → trampa para retail: precio rompe el rango hacia arriba, no puede mantenerlo
        → equivale a nuestro peak2 / RSI failure swing
Fase D: Sign of Weakness (SOW) + LPSY — Last Point of Supply
        → precio intenta rebotar con vol bajo: no hay compradores
        → equivale a nuestro Mecanismo 3 (LPSY entry)
Fase E: Markdown
        → caída libre sin soporte
```

### LPSY — el concepto clave del Mecanismo 3
**Last Point of Supply**: rally fallido después del SOW. Se reconoce por:
- Precio sube pero **no llega al high previo** (lower high)
- Vol del rally es **bajo** (< 70% del baseline) = sin compradores
- Spread estrecho durante el rally = sin convicción
- Cierra débil (CLV negativo)

**Por qué es válido como entrada sin peak2 RSI formal**: Wyckoff es explícito — LPSY es price/volume puro, el RSI es solo confirmación secundaria. Si el patrón de precio/vol está ahí, la entrada es válida.

**Fuente directa**: "LPSY is confirmed after Sign of Weakness... a rally fails on decreasing volume and narrowing spread, falling short of prior highs." — Aron Groups, Wyckoff Entry Guide.

---

## 3. RSI Failure Swing

### Fuentes esenciales
| Autor / Fuente | Qué buscar | Disponible en |
|---|---|---|
| **J. Welles Wilder** | *New Concepts in Technical Trading Systems* — inventó el RSI en 1978. Capítulo sobre Failure Swings | Amazon / PDF |
| **eLearnMarkets** | "RSI Failure Swings" — explicación clara con ejemplos | blog.elearnmarkets.com |
| **StockGro** | "Swing Failure Patterns and RSI connections" | stockgro.club/blogs |
| **ePlanet Brokers** | "Best RSI Settings for 15m Chart" — ruido, thresholds, ajustes | eplanetbrokers.com |

### Failure Swing — el mecanismo
```
SHORT (Bearish Failure Swing):
  peak1: RSI ≥ 65 (zona overbought)
  pullback: RSI baja ≥ 7pts → PULLBACK_FOUND
  peak2: RSI sube sin superar peak1 → PEAK2_FOUND (lower high de RSI)
  confirm: RSI rompe el pivot (mínimo del pullback) → CONFIRMED
  → señal: momentum vendedor confirmado, entrada válida

LONG (Bullish Failure Swing): espejo exacto hacia abajo
```

### Threshold — por qué 7pts y cuándo 5pts
- **Ruido RSI en 15m crypto**: ~2-3pts (ATR del RSI)
- **7pts**: 2.3× el ruido — threshold conservador, buena S/N ratio
- **5pts con 3 ejes VSA**: justificado por multi-factor theory
  - Cada factor independiente reduce el falso positivo
  - Vol + CLV + OB + NTI son estructuralmente independientes del RSI
  - Probabilidad de coincidencia aleatoria de los 4 es muy baja
  - "Multi-factor confirmation allows lowering individual thresholds" — FMZQuant/Medium

**Fuente**: "Literature defaults to 5-point minimum as the noise floor for RSI swings. Your 7pt threshold is conservative — reducing to 5pt with 3 independent VSA factors is theoretically justified." — Research 2026-05-30.

---

## 4. Indicadores VSA que usamos — glosario rápido

| Indicador | Fórmula | Qué mide | Eje VSA |
|---|---|---|---|
| **vol_ratio** | `vol / vol_avg20` | Cantidad de actividad | Volumen |
| **NTI** | `(takerBuy - takerSell) / vol` | Dirección del volumen (CVD por vela) | Volumen |
| **CLV** | `(close - low) / (high - low) × 2 - 1` | Dónde cerró la vela — quién ganó | Cierre |
| **spreadRatio** | `(high - low) / spread_avg20` | Tamaño del resultado del movimiento | Spread |
| **EvR** | `spreadRatio / |NTI|` | Esfuerzo vs resultado — detecta absorción | Spread/Volumen |
| **OB ratio** | `bid_vol / ask_vol` (depth 20) | Presión de mercado inmediata (externo a la vela) | Contexto |

Los primeros 5 son intrínsecos a la vela. El OB ratio es externo — mide el libro de órdenes actual, no el pasado.

---

## 5. Multi-factor confirmation — base teórica

**Principio**: cuando N señales independientes coinciden, la confianza aumenta superlinealmente.

| Señales simultáneas | Win Rate aproximado (literatura) |
|---|---|
| 1 indicador solo | 40–55% |
| 2 confirmaciones | 60–70% |
| 3+ confirmaciones independientes | 70–77% |

**Condición clave**: los factores deben ser estructuralmente independientes (no correlacionados). En nuestro caso:
- Vol bajo (cantidad) ≠ CLV negativo (dirección precio) ≠ OB bearish (libro) ≠ NTI negativo (flujo taker)
- Cada uno viene de una fuente de datos diferente → independencia estructural

**Fuente**: "Multi-Indicator Trend Confirmation and Reversal Quantitative Trading Strategy" — FMZQuant, Medium.

---

## 6. Lectura recomendada — orden de estudio

Para entender el sistema desde cero, leer en este orden:
1. Wilder — RSI original (conceptos base)
2. Williams (Tom) — VSA Master the Markets (los 3 ejes)
3. TrendSpider — Wyckoff Distribution (visual, fácil)
4. Aron Groups — LPSY Entry Guide (el mecanismo que implementamos)
5. PyQuantLab — implementación algorítmica (ver código Python)
6. FMZQuant/Medium — multi-factor quantitative strategies

---

*Última actualización: 2026-05-30 — sesión de investigación VSA/LPSY/RSI multi-factor*
*Ver también: `candle-patterns/vsa-framework.md`, `candle-patterns/wyckoff-distribution.md`*
