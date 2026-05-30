# Patrones Japoneses — Win Rates y Validación en Crypto

**Relevancia**: Los patrones de velas japonesas son la nomenclatura más difundida para los mismos fenómenos que VSA/Wyckoff describe con volumen. Aquí documentamos solo los relevantes para detección de techos (bearish reversal).

---

## Patrones de 1 Vela — Bearish Reversal

### Shooting Star
**Equivalente VSA**: Upthrust / Weak Buying Climax

```
Estructura:
  - Cuerpo pequeño en la parte INFERIOR de la vela
  - Mecha superior larga (≥ 2x el cuerpo)
  - Mecha inferior pequeña o inexistente
  - Contexto: en uptrend, cerca de resistencia

Criterios algorítmicos:
  upper_wick  = high - max(open, close)
  lower_wick  = min(open, close) - low
  body        = |close - open|

  shooting_star =
    upper_wick ≥ 2 × body    (mecha ≥ 2x el cuerpo)
    AND lower_wick ≤ body × 0.5
    AND close_position ≤ 0.40   (cierra en el tercio inferior)
```

**Win rate documentado**: ~65% en uptrend confirmado (con contexto)

---

### Hanging Man
**Equivalente VSA**: No Demand en resistencia

```
Estructura: igual a Hammer (cuerpo pequeño arriba, mecha abajo larga)
Pero en UPTREND = señal bearish (mismo patrón, contexto opuesto)

Criterios:
  lower_wick  ≥ 2 × body
  upper_wick  ≤ body × 0.5
  close_position ≥ 0.60    (cierra arriba)
  contexto:   en resistencia o techo previo
```

**Win rate**: ~55-60% (menos confiable sin confirmación de volumen)

**Nota académica**: La investigación sobre 400 criptos (2018-2022, ScienceDirect) identificó el **Hanging Man** entre los patrones bearish con retornos estadísticamente significativos negativos.

---

## Patrones de 2 Velas — Bearish Reversal

### Bearish Engulfing
**Equivalente VSA**: Weakness / Effort vs Result (la roja cubre todo el esfuerzo de la verde)

```
Estructura:
  - Vela 1: verde (pequeña)
  - Vela 2: roja que cubre COMPLETAMENTE el cuerpo de la vela 1

Criterios algorítmicos:
  v1_body = |v1.close - v1.open|
  v2_body = |v2.close - v2.open|

  bearish_engulfing =
    v1.close > v1.open              (v1 verde)
    AND v2.close < v2.open          (v2 roja)
    AND v2.open  ≥ v1.close         (v2 abre por encima del cierre de v1)
    AND v2.close ≤ v1.open          (v2 cierra por debajo de la apertura de v1)
    AND v2_body  ≥ v1_body × 1.0    (cubre al menos el cuerpo completo)

  Versión fuerte (Bearish Engulfing PLUS):
    v2_body ≥ v1_body × 1.5        (cubre 150%+ del cuerpo anterior)
```

**Win rates documentados**:
- Condiciones favorables (uptrend + resistencia + vol confirmación): **65-75%**
- Backtests generales: **72%**
- Three Outside Down (engulfing + vela confirmatoria): **60-65%**

---

### Dark Cloud Cover
**Equivalente VSA**: Distribución parcial — distribución que no llega a ser engulfing completo

```
Estructura:
  - Vela 1: verde grande
  - Vela 2: roja que abre POR ENCIMA del high de v1 y cierra en la MITAD INFERIOR

Criterios:
  v2.open > v1.high                 (gap arriba — spike momentáneo)
  v2.close < (v1.open + v1.close)/2 (cierra debajo de la mitad de v1)
  v2.close > v1.open                (no llega a engulfing completo)
```

**Win rate**: ~60-65%

**Relación con nuestros patrones**: Patrón B (Wick Rejection) es esencialmente un Dark Cloud Cover donde el "gap arriba" es la mecha y el cierre bajo queda dentro del cuerpo anterior.

---

## Patrones de 3 Velas — Bearish Reversal

### Evening Star
**Equivalente VSA**: BC + No Demand + Weakness

```
Estructura:
  - Vela 1: verde grande (uptrend confirmado)
  - Vela 2: vela pequeña (Doji o spinning top) — "estrella" — indecisión en el techo
  - Vela 3: roja grande que cierra en la mitad o más del cuerpo de v1

Criterios:
  v1: verde con body ≥ promedio_body × 1.2
  v2: body pequeño — |body2| ≤ |body1| × 0.3
  v3: roja, cierra ≤ punto_medio(v1.open, v1.close)

  Versión strong (Evening Doji Star):
    v2 es un Doji exacto (body < 5% del rango total de v2)
```

**Win rate documentado**:
- Evening Star: **72%** (uno de los más altos documentados para tops)
- Evening Doji Star: ~75%

**Conexión con Patrón D** (vela de lucha): la vela 2 del Evening Star ES nuestra "vela de lucha" (cuerpo pequeño, indecisión). La señal completa requiere la vela 3 confirmatoria.

---

### Three Black Crows
**Equivalente VSA**: Tres velas de Weakness consecutivas — distribución agresiva

```
Estructura:
  - Tres velas rojas consecutivas
  - Cada una abre dentro del cuerpo de la anterior
  - Cada una cierra más baja que la anterior
  - Idealmente con volumen creciente o sostenido
```

**Win rate**: ~65-70%

**Conexión con Patrón D, Imagen 7**: Las cuatro velas rojas de AVAX después del spike son una versión extendida de este patrón.

---

## Tabla de Win Rates Comparada

| Patrón | Win Rate | Condición | Velas |
|---|---|---|---|
| Evening Star | 72% | Uptrend + resistencia | 3 |
| Bearish Engulfing | 65-75% | Uptrend + vol confirmación | 2 |
| Shooting Star | ~65% | Uptrend + resistencia | 1 |
| Three Black Crows | 65-70% | Post-techo | 3 |
| Dark Cloud Cover | 60-65% | Uptrend | 2 |
| Hanging Man | 55-60% | Con vol alto | 1 |
| Three Outside Down | 60-65% | General | 3 |

---

## Hallazgo Académico Clave

Un estudio cuantitativo sobre ~400 criptomonedas, 2000 pares de trading, 36 exchanges (datos horarios 2018-2022), publicado en ScienceDirect (2026):

- **Bearish Harami** y **Hanging Man** preceden retornos negativos estadísticamente significativos
- Los patrones bullish (Bullish Harami, Hikkake) también tienen evidencia de predictibilidad positiva
- La confiabilidad aumenta con timeframe superior y confirmación de volumen

**Limitación**: El estudio usó datos horarios (1h), no 15m. En 15m hay más ruido.

---

## Principio de Combinación

La literatura es consistente en un punto: **ningún patrón japonés solo es suficientemente confiable**. La confiabilidad aumenta cuando se combina:

```
Señal fuerte = patrón japonés (forma)
             + VSA (volumen confirma)
             + RSI failure swing (momentum confirma)
             + contexto (BB, soporte/resistencia, timeframe superior)
```

Nuestro sistema YA hace exactamente esto para el RSI.
El candle pattern sería la capa de "forma" que falta.

---

## Fuentes

- [Altrady — Evening Star](https://www.altrady.com/blog/crypto-trading-strategies/evening-star-candlestick-pattern)
- [Altrady — Bearish Engulfing](https://www.altrady.com/blog/crypto-trading-strategies/bearish-engulfing-pattern)
- [Morpher — Candlestick Patterns 2025](https://www.morpher.com/blog/candlestick-patterns)
- [PipTrend — Reversal Patterns](https://piptrend.com/reversal-candlestick-patterns/)
- [ScienceDirect — Intraday Crypto Candlestick Patterns (2026)](https://www.sciencedirect.com/science/article/pii/S1059056026002716)
- [Dukascopy — Engulfing Patterns](https://www.dukascopy.com/swiss/english/marketwatch/articles/engulfing-candlestick-patterns/)
