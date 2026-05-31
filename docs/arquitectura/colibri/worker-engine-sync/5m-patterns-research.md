# Worker 5m — Patrones multi-vela: ¿promediar o secuenciar?

> Investigado: 2026-05-31
> Pregunta: ¿es mejor promediar 2-3 velas 5m (como promediamos 3 velas 15m en LPSY)
> o usar la última vela 5m cerrada individualmente?

---

## La asimetría fundamental — State vs Moment

El worker y el engine tienen **tareas distintas**, y esa distinción determina todo:

| Capa | Tarea | Input óptimo |
|---|---|---|
| Engine (15m LPSY) | Detectar un **estado**: ¿esta zona es supply? | Smoothed — promedio 3 velas 15m elimina ruido del estado |
| Worker (5m) | Detectar un **momento**: ¿la presión está activa AHORA? | Fresco — última vela cerrada, sin lag |

**El promedio ayuda cuando buscas un estado estable.**
**El promedio perjudica cuando buscas el instante de activación.**

---

## Hallazgo 1 — VSA en 5m usa patrones de vela única, no promedios

La fuente primaria de VSA (ATAS documentation, TradeTheVolumeWaves) define los patrones
de ejecución como eventos de **vela única** comparados contra un lookback:

**No Supply bar (SHORT):** vela bajista individual, con volumen *menor que las 2 barras previas*,
cierre cerca del mínimo. El rol de las 2 barras previas es de **baseline de comparación**,
no de promedio a mezclar en la señal.

**No Demand bar (LONG):** simétrico.

**Implicación directa:** el CLV del worker debe venir de la última vela 5m cerrada como unidad
individual. Promediar CLV de 3 velas 5m no corresponde a ningún patrón VSA documentado — sería
más cercano a un "Accumulation/Distribution mini-line", una señal de menor especificidad.

---

## Hallazgo 2 — El patrón documentado de exhaustión es secuencial, no promediado

Existen patrones de multi-vela 5m en la literatura — pero se leen como **secuencias direccionales**,
no como promedios:

**Volume Dry-Up (exhaustión documentada, ATAS + Wyckoff):**
```
Vela 5m t-2: volumen ALTO
Vela 5m t-1: volumen MEDIO
Vela 5m t-0 (última cerrada): volumen BAJO
→ Tres velas consecutivas con volumen DESCENDENTE = agotamiento de la presión dominante
```

Este patrón **requiere leer la dirección** (¿está bajando?), no el promedio.
Si promediaras, `(alto + medio + bajo) / 3 = medio` — perderías exactamente la información
que hace valioso al patrón.

**CVD Divergence (documentado, Bookmap + ATAS):**
Precio hace closes más altos en 3 velas 5m consecutivas, pero CVD/taker-sell hace mínimos más
bajos → señal de distribución activa. Igual: es una comparación secuencial, no un promedio.

---

## Hallazgo 3 — El lag de promediar 3 velas 5m es incompatible con el worker

El worker opera en el minuto 5-12 de una vela 15m. Si promediamos 3 velas 5m:

| Momento de entrada | Velas 5m cerradas | La tercera barra viene de... | Lag |
|---|---|---|---|
| Minuto 5 | Solo 1 (del 15m actual) | Vela 5m del 15m anterior | 10-15 min |
| Minuto 10 | 2 del 15m actual | Vela 5m del 15m anterior | 10-15 min |
| Minuto 12 | 2 del 15m actual | Ídem | 10-15 min |

En ningún momento del worker hay 3 velas 5m del 15m actual disponibles.
La tercera barra siempre sería del contexto previo, que el engine de 15m ya procesó.

**La literatura de scalping confirma:** para ventanas de 30-90 segundos, datos de 15+ minutos
de antigüedad están fuera del rango útil de confirmación de ejecución.

---

## Decisión arquitectónica — No promediar. Usar secuencia.

### CLV → última vela 5m cerrada (sin promedio)

```typescript
const klines5m = await getKlines({ interval: '5m', limit: 3 });
const c5m = klines5m[klines5m.length - 2];  // [-2] = última CERRADA
const midClv5m = (c5m.close - c5m.low) / (c5m.high - c5m.low) * 2 - 1;
```

Threshold: `midClv5m < -0.1` (SHORT) / `> +0.1` (LONG) — mismo que ahora pero con dato limpio.

### VolRate → última vela 5m cerrada + baseline /3

```typescript
const vol5m_baseline = vol20avg / 3;
const volRate5m = c5m.volume / vol5m_baseline;
// Threshold base: volRate5m > 0.7 (volumen presente)
```

### Bonus de score — patrón Volume Dry-Up (secuencial, documentado)

```typescript
// Leer las 2 velas 5m previas además de la última cerrada
const prev1 = klines5m[klines5m.length - 3];  // [-3] cerrada anterior
// El patrón: ¿el volumen está disminuyendo (agotamiento)?
const volumeDecline = prev1 !== undefined && c5m.volume < prev1.volume;
// Score +1 adicional si se confirma dry-up secuencial
```

Al tener más datos (20-30 trades), extender a 3 velas para el patrón completo.

---

## Arquitectura del score en el worker post-5m

| Eje | Dato | Fuente | Tipo |
|---|---|---|---|
| OB ratio | obRatio < 0.6 (SHORT) | depth live | snapshot fresco |
| CLV | midClv5m < -0.1 (SHORT) | última 5m cerrada | **CAMBIADO** |
| VolRate | volRate5m > 0.7 | última 5m cerrada + baseline | **CAMBIADO** |
| bodyBias | close 15m < open 15m | vela 15m formándose | conservado (contexto macro) |
| **[Nuevo]** volDecline | c5m.vol < prev.vol | secuencia 5m | bonus de confirmación |

El score base sigue siendo 0-4 (mismos ejes). `volDecline` puede agregarse como factor
opcional (score 0-5 o threshold más laxo cuando se cumple).

---

## Sobre bodyBias: conservar del 15m

El `bodyBias` de la vela 15m formándose tiene un rol diferente al del CLV 5m:
responde a "¿en el contexto de esta vela 15m, el precio está yendo en la dirección correcta
desde el open?". Es una pregunta de **contexto macro de la vela**, no de presión de ejecución.

El CLV 5m responde a "¿la última acción de precio real (5m completo) confirma la presión?".

Son complementarios. Conservar ambos.

---

## Por qué nuestra analogía con 3 velas 15m NO aplica acá

En LPSY de 15m promediamos 3 velas para obtener el estado sostenido de la zona:
- "¿Es esta zona consistentemente supply durante las últimas 3 velas 15m?"
- El promedio elimina el ruido de una vela atípica que "rompe" el patrón de zona
- Estamos detectando una **condición estructural duradera**

En el worker de 5m estamos detectando:
- "¿La presión de venta está ACTIVA EN ESTE MOMENTO?"
- El promedio destruye exactamente la información que necesitamos: la dirección temporal
- La vela 5m más reciente es el mejor predictor del instante siguiente

El principio general se mantiene: **smoothing para estado, raw para momento**.

---

## Tabla de implementación — prioridad

| Cambio | Descripción | Prioridad | Estado |
|---|---|---|---|
| midClv5m | CLV de última 5m cerrada en lugar de 15m parcial | **ALTA** | pendiente |
| volRate5m | VolRate de última 5m cerrada, baseline = vol20avg/3 | **ALTA** | pendiente |
| volDecline | Bonus: comparar volumen c5m vs c5m_prev (secuencia) | Media | pendiente |
| bodyBias | Conservar del 15m (contexto macro de vela) | — | sin cambios |
| RSI velocity | Conservar live 15m (único que cambia entre snaps 20s) | — | sin cambios |
| OB polling | Conservar 20s (adecuado para ventana de ejecución) | — | sin cambios |

---

*Fuentes:*
- *ATAS: "VSA and cluster analysis. No Demand and No Supply" + "Buying/Selling Exhaustion"*
- *TradeTheVolumeWaves: "No Demand No Supply" — single-bar pattern definition*
- *Trading Strategy Guides: "The 3-Candle Confirmation Entry"*
- *Bookmap: "Cumulative Volume Delta Trading Strategy" — CVD divergence patterns*
- *Wyckoff LPSY guides: state detection vs execution trigger distinction*
