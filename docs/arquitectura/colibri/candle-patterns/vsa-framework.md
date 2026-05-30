# VSA — Volume Spread Analysis: Framework Algorítmico

**Fuente principal**: PyQuantLab (Algorithmic Exploration of VSA), MarketCalls, ATAS, AlgoStorm
**Relevancia**: Todos nuestros patrones visuales tienen nombre y fórmula en VSA.

---

## Los 3 Ejes del VSA

Todo bar en VSA se clasifica según tres dimensiones independientes:

### 1. Volumen (effort)
```
volume_ratio = vol_actual / vol_promedio_N   (N=20 recomendado)

Climax  → volume_ratio ≥ 2.0   (2x el promedio)
High    → volume_ratio ≥ 1.2
Normal  → 0.8 – 1.2
Low     → volume_ratio ≤ 0.5   (50% o menos del promedio)
```

### 2. Spread / Rango (result)
```
spread_ratio = (high - low) / spread_promedio_N

Wide    → spread_ratio ≥ 1.2
Normal  → 0.83 – 1.2
Narrow  → spread_ratio ≤ 0.83   (1/1.2)
```

### 3. Close Position (dirección del resultado)
```
close_position = (close - low) / (high - low)   → rango [0, 1]

High   → close_position ≥ 0.70   (cierra en el 30% superior)
Middle → 0.30 < close_position < 0.70
Low    → close_position ≤ 0.30   (cierra en el 30% inferior)
```

> **Nota**: `close_position` es equivalente a nuestro CLV normalizado a [0,1].
> Nuestra fórmula CLV = (close-low)/(high-low)×2-1 → rango [-1,+1]
> Conversión: CLV = close_position×2 - 1
> Entonces: close_position ≥ 0.70 ↔ CLV ≥ +0.40
>           close_position ≤ 0.30 ↔ CLV ≤ -0.40

---

## Patrones Bearish Principales

### Buying Climax (BC) — Fuerza: 4/4
**Señal más fuerte de distribución.**

**⚠️ CONTRADICCIÓN EN LA LITERATURA — RESOLUCIÓN IMPORTANTE:**

| Fuente | Close en BC |
|---|---|
| MarketCalls (clásica) | close > 70% del rango (cierra arriba) |
| ATAS / Wyckoff | close en el MEDIO del rango |

**La correcta para detección de techo es la ATAS/Wyckoff:**
- Los profesionales VENDEN en el climax, por eso el precio cierra a la mitad a pesar del vol enorme
- Si cierra arriba (high close) con vol climax = "Stopping Volume" = compradores ganaron ESA vela (puede continuar)
- Si cierra al medio con vol climax = distribución real = los profesionales absorbieron toda la demanda

**Criterios algoritmos para BC (interpretación ATAS):**
```
volume_ratio  ≥ 2.0          (climax vol)
spread_ratio  ≥ 1.2          (wide spread — hubo movimiento)
close_position 0.30–0.70     (cierra en el medio — distribución activa)
contexto:     new high o near high
```

**Criterios para "Stopping Volume" (falso BC — no entrar SHORT):**
```
volume_ratio  ≥ 2.0
spread_ratio  ≥ 1.2
close_position ≥ 0.70        (cierra arriba — compradores ganaron)
→ NO es señal bearish, puede continuar arriba
```

**Mapeo con nuestro sistema**: Patrón E (absorción CLV engañoso) + Patrón F (spike).
Nuestro `vol-ob-aggressive` + `clv-peak-confirm` capturan esto parcialmente.

---

### Upthrust (UT) — Fuerza: 3-4/4
**Trampa de compradores — equivalente al "Shooting Star" japonés con contexto.**

```
spread_ratio  ≥ 1.2          (wide spread — mecha larga hacia arriba)
close_position ≤ 0.30        (cierra en el 30% inferior = CLV ≤ -0.40)
volume_ratio  ≥ 1.2          (high o climax)
contexto:     precio en zona de resistencia previa o BB superior
```

**Variante débil (Upthrust en zona media):**
```
close_position ≤ 0.40        (CLV ≤ -0.20)
wide wick hacia arriba visible
```

**Mapeo con nuestro sistema**: Patrón B (Wick Rejection + BB).
Nuestro `clv-peak-confirm` con CLV < -0.20 captura la versión débil.
La versión fuerte (CLV ≤ -0.40) podría tener score diferenciado.

---

### No Demand (ND) — Fuerza: 3/4
**Señal más común y frecuente de debilidad.**

```
volume_ratio  ≤ 0.5          (low vol — nadie compra en el intento de subida)
spread_ratio  ≤ 0.83         (narrow spread — movimiento pequeño)
close_position cualquiera    (aunque cierre arriba, si vol es bajo = no demand)
contexto:     después de un techo, en rebote hacia peak2
```

**Insight clave**: No Demand en peak2 es la señal más limpia de failure swing.
El mercado intentó volver al peak1 pero sin compradores = distribución confirmada.

**Mapeo con nuestro sistema**: `no-demand.condition.ts` en peak2-quality (ya implementado ✅).
También aplica a Patrón A (la vela proporcional de bajo volumen = No Supply/No Demand).

---

### No Supply (NS) — Fuerza: 3/4 (bullish equivalent — en reversal tops: señal tardía)

```
volume_ratio  ≤ 0.5          (low vol)
spread_ratio  ≤ 0.83         (narrow spread)
close_position ≥ 0.50        (cierra en la mitad superior)
contexto:     en downmove — indica que los vendedores se retiran
```

En contexto de techo: No Supply después del BC indica que la distribución terminó y la caída va a continuar.

---

### Weakness (WK) — Fuerza: 2/4
**Señal de debilidad moderada — confirma contexto bearish.**

```
volume_ratio  ≥ 1.2
spread_ratio  ≥ 1.2
close_position ≤ 0.30        (cierra en el 30% inferior)
direccion:    up bar que cierra bajo (falló en subir) o down bar con vol
```

---

### Effort vs Result (EvR) — Señal compuesta

No es un patrón único sino la **ley de VSA más importante:**

```
Effort = volumen (alto vol = esfuerzo grande)
Result = spread + close_position (cuánto se movió el precio)

Esfuerzo ALTO + Resultado BAJO = divergencia = profesionales oponiéndose al movimiento
→ si es upbar: profesionales vendiendo contra la subida → bearish
→ si es downbar: profesionales comprando contra la caída → bullish

Esfuerzo BAJO + Resultado ALTO = momentum verdadero = dirección confirmada
```

**Algoritmo:**
```
effort_result_ratio = spread_ratio / volume_ratio
→ si < 0.5: mucho vol, poco movimiento = profesionales absorbiendo (bearish en upbar)
→ si > 2.0: poco vol, gran movimiento = momentum = confirmación de dirección
```

---

## Sistema de Score VSA (PyQuantLab)

Para cada bar, sumar:

| Patrón detectado | Score bearish |
|---|---|
| Buying Climax (vol≥2x + spread≥1.2x + close mid) | +4 |
| No Demand (vol≤0.5x + narrow spread en upbar) | +3 |
| Upthrust (wide spread + close≤0.30) | +3 |
| Weakness (vol≥1.2x + close≤0.30) | +2 |
| Effort vs Result divergencia | +1 |

**Threshold mínimo para señal**: ≥ 3 puntos
**Threshold preferido para entrada**: ≥ 4 puntos

---

## Limitaciones de VSA en Crypto

1. **Volumen de futuros vs spot**: En futuros perpetuos el volumen incluye liquidaciones forzadas que inflan artificialmente. Vol climax puede ser pánico, no distribución.

2. **Tick volume**: En algunos exchanges el "volumen" es número de trades, no tamaño. Menos confiable para VSA puro.

3. **Context-dependence**: VSA es inherentemente contextual — una vela de Climax en el medio de un trend no significa lo mismo que en un nuevo ATH.

4. **Timeframe compression**: En 15m, los patrones Wyckoff de distribución que toman 1-2 semanas en daily se comprimen a 1-3 horas. Los ratios y thresholds pueden necesitar ajuste por par.

---

## Fuentes

- [PyQuantLab — Algorithmic VSA Exploration](https://pyquantlab.medium.com/an-algorithmic-exploration-of-volume-spread-analysis-vsa-2c92a8ae7d3c)
- [PyQuantLab — VSA Strategy Backtesting](https://pyquantlab.com/article.php?file=Volume+Spread+Analysis+(VSA)+Strategy+Quantifying+Market+Action+for+Trading+Signals+with+Rolling+Backtesting.html)
- [MarketCalls — Buying Climax Definition](https://www.marketcalls.in/volume-spread-analysis/understanding-and-trading-the-buying-climax-in-volume-spread-analysis-vsa.html)
- [ATAS — Buying and Selling Climax](https://atas.net/volume-analysis/basics-of-volume-analysis/vsa-and-cluster-analysis-buying-and-selling-climax-patterns/)
- [AlgoStorm — VSA Smart Money](https://algostorm.com/volume-spread-analysis/)
