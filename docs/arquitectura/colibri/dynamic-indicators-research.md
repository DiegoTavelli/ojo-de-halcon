# Indicadores Dinámicos — Snapshot vs Historia

> Investigación: 2026-05-31
> Motivación: el sistema usa snapshots estáticos para OB y funding.
> ¿Vale la pena suavizar/historizar estos indicadores como hacemos con VSA?
> Pregunta central: ¿a qué escala temporal OB deja de ser ruido y se vuelve señal?

---

## El problema que motivó la investigación

En el caso AVAXUSDT 2026-05-31, el LPSY evaluó OB=0.29 (sellers 3.4× compradores).
Era un snapshot único. La pregunta surgió: ¿ese 0.29 era presión institucional sostenida
o un tick momentáneo que se revertía al segundo siguiente?

No lo sabíamos. El sistema tomó la decisión basado en un dato de 1 segundo.

---

## Hallazgos por instrumento

### Order Book (OB ratio)

**Fuente principal:** arxiv.org/abs/2211.13777, algotradinglib.com, Dean Markwick (dm13450.github.io)

**Hallazgo crítico — ventana de predictividad:**
```
< 30 segundos:   señal muy fuerte (HFT territory)
1-5 minutos:     señal moderada-fuerte
5-30 minutos:    decae progresivamente
> 30 minutos:    predictividad esencialmente nula
```

> *"Imbalance can tilt the odds for 5 to 30 seconds, and in some conditions
>  for close to a minute. Predictability appears strong for the first five
>  minutes and perishing within thirty minutes."*

**Implicación para nuestro sistema:**
- OB snapshot EN EL MOMENTO de entrada (LPSY, worker, M1): VÁLIDO — te dice qué pasa ahora mismo
- OB historial de 5-8 minutos: VÁLIDO para "entro ya vs espero 2 minutos"
- `obDelta` (peak1.ob vs peak2.ob, a veces 30+ min de diferencia): MODERADO — pierde valor con el tiempo

**El problema del LOB en 15m:**
> *"The limit order book reflects genuine limit order submission, quote replenishment,
>  liquidity sampling, and high-frequency cancellation. These reshape the LOB without
>  necessarily conveying directional intent."*

Un OB=0.29 puede ser:
1. Presión de sellers institucionales sostenida (señal real) ✓
2. Un market maker rebalanceando su inventario (ruido) ✗
3. Un HFT haciendo spoofing que se cancelará en milisegundos (ruido) ✗

La diferencia la da la **persistencia**: si OB=0.29 y lleva 5 minutos debajo de 0.5,
la probabilidad de ser señal real es mucho mayor que si bajó a 0.29 en el último tick.

**El suavizado correcto para OB:**
Smooth rolling average NO es suficiente solo. Lo más valioso es:
1. `obSustained`: cuántos ticks consecutivos el OB estuvo por debajo del threshold
2. `obAvg8`: promedio de últimas 8 muestras (suaviza spikes momentáneos)
3. `obSlope`: ¿el OB está declinando (sellers aumentando) o rebotando?

La literatura confirma: *"Using an exponential moving average on imbalance yields
signals for scalping. A 5-minute rolling average provides temporal context."*

**Qué NO hacer:**
No usar OB histórico para predecir dirección de precio en 15m. La literatura es
clara: el poder predictivo decae rápidamente. OB en nuestro sistema es un
**confirmador de contexto en el momento de entrada**, no un predictor de tendencia.

---

### Funding Rate

**Fuentes:** phemex.com, gate.com/crypto-wiki, coinbase perpetual futures guide

**Hallazgo principal — dirección importa más que nivel:**
```
Funding estable positivo:  longs pagando, pero equilibrio
Funding subiendo:          longs acumulándose = posible climax = SHORT approaching
Funding bajando:           longs cerrando posiciones = aceleración bajista confirmada
Funding extremo sostenido: señal de AGOTAMIENTO, no de continuación
```

> *"Persistent changes in funding rate are usually driven by a high concentration
>  of leveraged capital moving in the same direction. Extreme values signal
>  exhaustion, not continuation."*

> *"Bitcoin perpetual futures funding rates have been negative since early 2026,
>  the longest sustained negative streak since the bear market bottom in late 2022.
>  Every time funding has reached this level of sustained negativity, a significant
>  relief rally followed within months."*

**Implicación para nuestro sistema:**
Hoy usamos funding como gate binario: positivo = no shortear (longs pagando premium).
Lo que nos falta es capturar la DIRECCIÓN:

- Funding estable positivo + SHORT signal → gate activo, pero señal ambigua
- Funding SUBIENDO + SHORT signal → más cerca del climax, SHORT más justificado
- Funding BAJANDO + SHORT signal → longs ya cerrando, SHORT bien cronometrado

El paralelo es exacto: un funding que viene de +0.01% → +0.03% → +0.05% dice algo
diferente que un funding que lleva 3 períodos estable en +0.05%.

**Para nuestros SHORTs en particular:**
Funding positivo creciente = longs apalancados acumulándose = mercado en euforia.
Eso es exactamente el momento pre-distribución que buscamos con LPSY/M2.
Un trending funding add confirmaría la tesis estructural, no solo el nivel.

---

### VSA (vol, NTI, CLV) — ya implementado correctamente

**Fuentes:** AlgoStorm, AlphaExCapital, ThinkCapital VSA guides

**Validación de nuestro enfoque:**
> *"Never trade a VSA signal in isolation. Wait for the next one or two bars
>  to confirm the signal's intent."*

> *"Several nearby candles with hammer patterns increase the significance.
>  Context across multiple candles is fundamental to VSA methodology."*

> *"The default VSA setting uses 20-period smoothing for the baseline."*

Nuestro promedio de 3 velas cerradas en LPSY es exactamente la implementación
correcta según la literatura. No hay nada que cambiar aquí.

---

## El marco conceptual — Snapshot vs Historia

```
Instrumento    Naturaleza          Escala óptima        Estado actual
─────────────────────────────────────────────────────────────────────
RSI            Suavizado (EMA14)   14 períodos (nativo)  ✅ Ya correcto
VSA            Multi-vela          2-3 velas cerradas    ✅ Implementado
OB             Snapshot            5-8 minutos           ⚡ Pendiente
Funding        Snapshot            1-3 períodos          ⚡ Pendiente
Fresh candle   Snapshot            vela en formación     ⚠️ Limitado por diseño
```

**Principio extraído:**
La historia de un indicador vale más que su snapshot cuando:
1. El indicador es ruidoso a escala del tick (OB: sí)
2. El patrón relevante es de acumulación/distribución, no de impulso (funding: sí)
3. La decisión tiene un horizonte de minutos a horas (nuestro caso: sí)

El snapshot vale más cuando:
1. La señal es muy fresca y necesitás el estado AHORA (momento de entrada M1)
2. El indicador ya tiene suavizado nativo (RSI: sí)

---

## Respuesta a la pregunta central

**¿A qué escala OB deja de ser ruido?**

Entre 1 y 5 minutos. Específicamente:
- Un OB snapshot de 1 segundo: útil como confirmación de entrada puntual
- Un OB promedio de 5 minutos: distingue presión sostenida de spikes
- Un OB de > 30 minutos atrás: predictividad esencialmente perdida

**Para "entra ya vs espera":**
Si `obSustained >= 5 ticks` (5+ minutos con OB extremo): entrar. La señal es institucional.
Si `obSustained = 1 tick` (solo el último sample): esperar 2-3 ticks más de confirmación.

---

## Propuesta de implementación — OB histórico

**NO implementar todavía.** Requiere calibración con datos reales. Pendiente de diseño:

```
Métricas a calcular (buffer de 8-10 muestras, refresh 60s = 8-10 min):

obAvg:       promedio rolling → suaviza spikes momentáneos
obSlope:     tendencia → ¿están los sellers aumentando o retrocediendo?
obSustained: ticks consecutivos bajo threshold → distingue spike de presión real

Uso propuesto en LPSY:
  ob eje 3 actual + obSustained >= 3 → señal fuerte, reduce minAxes -1
  ob eje 3 actual + obSustained = 1  → señal débil, mantiene minAxes normal

Uso propuesto en FormingCandleWorker:
  obAvg < 0.65 (no solo el snapshot actual) → más robusto en contexto de entrada
```

**Para funding:**
```
Métricas: fundingSlope (entre los últimos 2 períodos)
  fundingSlope > 0 (subiendo) + SHORT signal → confirma tesis, reduce exigencia
  fundingSlope < 0 (bajando) + SHORT signal → aún mejor, longs ya saliendo
```

**Cuándo implementar:** después de 20-30 trades adicionales para tener baseline.
Los datos de OB en los logs actuales (ob= en cada LPSY JSONL) pueden servir
para validar la hipótesis antes de escribir código.

---

## Datos para validar antes de implementar

Al revisar los JSONL de LPSY (`live-operations/colibri/lpsy/`), extraer:
1. Distribución de `ob` en trades que resultaron SL_HIT vs TP
2. ¿Los OB bajos que resultaron en SL_HIT tenían OB que subía (spike) en el tick anterior?
3. ¿Los OB que resultaron en TP tenían OB sostenidamente bajo?

Si la respuesta a 2 y 3 es sí con suficiente frecuencia → implementar `obSustained`.

---

*Investigación: 2026-05-31*
*Fuentes:*
*- [Order Book Predictability (arxiv 2211.13777)](https://ar5iv.labs.arxiv.org/html/2211.13777)*
*- [Order Book Filtration at High Frequency (arxiv 2507.22712)](https://arxiv.org/html/2507.22712v1)*
*- [Order Flow Imbalance Signal (Dean Markwick)](https://dm13450.github.io/2022/02/02/Order-Flow-Imbalance.html)*
*- [Order Book Imbalances (AlgoTradingLib)](https://algotradinglib.com/en/pedia/o/order_book_imbalances.html)*
*- [Funding Rate Prediction (Gate.io crypto wiki)](https://web3.gate.com/en/crypto-wiki/article/how-do-futures-open-interest-funding-rates-and-liquidation-data-predict-crypto-price-movements-20251226)*
*- [VSA Context Multi-Candle (AlgoStorm)](https://algostorm.com/volume-spread-analysis/)*
