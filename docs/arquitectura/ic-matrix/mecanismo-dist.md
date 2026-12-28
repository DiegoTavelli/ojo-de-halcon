# Mecanismo DIST — Distribución Activa

> Estado: INVESTIGACIÓN / DISEÑO — pendiente de backtest formal.
> Reemplaza: `mecanismo-lpsy.md` (nombre interno LPSY descartado).
> Autores: Diego Tavelli + Claude. Sesión: 2026-06-21.
>
> **Nombre del servicio (TBD):** DIST es el nombre de trabajo.
> Alternativas evaluadas: LPSY (literatura Wyckoff, descartado), TECHO, MAREA, ECLIPSE, SOMBRA.
> Preferencia del trader: consultar antes de implementar el servicio.

---

## El problema que resuelve

M1A y CIMA capturan el pico de un rally. DIST captura algo diferente:
**el mercado ya hizo el pico, ya cayó, y ahora tiene un rally débil que va a fallar.**

```
Secuencia típica:
  Precio sube → RSI llega a 65+ (M1A lo captura si entra)
  Precio cae fuerte → RSI cae a 25-35
  Precio intenta recuperar → RSI rebota a 40-50 con bajo volumen
  ↑ DIST activa aquí ↑
  Precio falla y continúa bajando
```

### Casos reales documentados (2026-06-21)

**RENDERUSDT:**
- RSI hizo pico ~70 (extremo, M1A pudo haber entrado)
- Cayó a 27 en 15m
- Rebota débilmente — en 1h RSI en 30-41, OBs 1.70-1.80 arriba
- En 4h: distribución desde $2.5 hasta $1.65, CHoCH a cada nivel
- Resultado: continuó bajando, sin recuperación real

**ETHUSDT:**
- RSI 4h llegó a 70+ en May 2026
- Bajó a ~30 en el mínimo
- Rebota a RSI 45-50 en 4h pero con lower highs en precio
- OBs en 1750-1800, 1800-1850 arriba del precio actual
- RSI 1h: 4 picos declinantes: 65 → 58 → 52 → 47

---

## Concepto central: Score de Distribución Multi-Dimensional

DIST no es un solo indicador. Es un **score compuesto de evidencias independientes**.
La distribución real deja huellas en múltiples dimensiones simultáneamente.

```
Score DIST = f(RSI, ADX/DI, OBs, Volume, Multi-Peak)
Umbral mínimo para señal válida: TBD por backtest
```

---

## Las 5 dimensiones de evidencia

### Dimensión 1 — OB Cluster (ya validado en backtest inicial)

**Qué mide:** cuántas zonas de resistencia institucional quedan arriba del precio.

```typescript
// En 1h con calcSmc(bars1h, 50, 5):
const bearishOBsAbove = smcResult.internalOrderBlocks.filter(ob =>
  ob.bias === 'BEARISH' &&
  ob.distPct < 0 &&           // encima del precio (distPct negativo = arriba)
  Math.abs(ob.distPct) <= 8   // dentro del 8% del precio actual
).length;

// Score:
// 0 OBs: 0 pts
// 1 OB:  1 pt
// ≥2 OBs: 2 pts
// ≥3 OBs: 3 pts
```

**Resultado del backtest inicial (SOL + NEAR, 2024-06 → 2026-06):**
- 1h internal ≥2 @8% [35,50): WR 78.8%, N=52 — mejor balance
- 15m swing ≥2 @8% [35,50): WR 84.2%, N=19 — muestra chica
- Sin OB filter: WR ~70-73% — baseline de RSI solo

**Qué aporta:** Cada OB bearish adicional aumenta WR. La zona RSI [35,50) es más precisa que [40,55).

---

### Dimensión 2 — ADX + DI Direccional

**Qué mide:** si la tendencia bajista tiene "fuerza institucional" o es solo noise.

```typescript
// Calcular en 4h (señal más limpia) o 1h
const adx14  = calcAdx(bars4h, 14);   // ADX estándar
const diPlus  = calcDiPlus(bars4h, 14);
const diMinus = calcDiMinus(bars4h, 14);

// Señal de distribución con fuerza:
const adxBearish =
  adx14 > 20 &&                    // tendencia establecida (no chopping)
  adx14 < 45 &&                    // no sobreextendido (extremo puede rebotar)
  diMinus > diPlus &&              // presión vendedora dominante
  (diMinus - diPlus) > 8;          // diferencia significativa

// Score:
// adxBearish TRUE + ADX 25-35: 2 pts
// adxBearish TRUE + ADX 20-25: 1 pt
// adxBearish FALSE: 0 pts
```

**Por qué 20-45 y no >25:**
- ADX < 20: mercado sin dirección, puede ser acumulación también
- ADX 20-45: distribución activa ganando momentum
- ADX > 45 en crypto: sobreextensión, RSI ya en oversold extremo, no es zona DIST

**TF recomendado:** 4h para el ADX (en 15m hay demasiado ruido).

---

### Dimensión 3 — Multi-Peak RSI Declinante

**Qué mide:** la secuencia de picos RSI cada vez más bajos — la firma de distribución.

El patrón que Diego identificó en ETH: RSI hizo picos en 65 → 58 → 52 → 47.
Cada intento de recuperación llega menos lejos. El mercado se agota.

```typescript
function detectDecliningRsiPeaks(
  rsi: number[],
  lookback: number = 120,     // 30h en 15m = suficiente historia
  minSpacing: number = 8,     // mínimo 2h entre picos (8 velas 15m)
  maxSpacing: number = 60,    // máximo 15h entre picos
  minDrop: number = 4,        // cada pico debe caer ≥4pp respecto al anterior
): DecliningPeaksResult | null {

  const endIdx = rsi.length - 1;
  const startIdx = Math.max(0, endIdx - lookback);
  const peaks: { idx: number; rsi: number }[] = [];

  // Detectar picos locales (peak bilateral con spacing mínimo)
  for (let i = startIdx + 2; i < endIdx - 2; i++) {
    if (rsi[i] > rsi[i-1] && rsi[i] > rsi[i+1] &&
        rsi[i] > rsi[i-2] && rsi[i] > rsi[i+2]) {
      // Verificar spacing con el pico anterior
      const prev = peaks[peaks.length - 1];
      if (!prev || (i - prev.idx) >= minSpacing) {
        peaks.push({ idx: i, rsi: rsi[i] });
      }
    }
  }

  // Necesitamos ≥2 picos (para comparar) pero idealmente 3+
  if (peaks.length < 2) return null;

  // Verificar que los últimos N picos son declinantes
  let declineStreak = 1;
  for (let i = peaks.length - 1; i > 0; i--) {
    const drop = peaks[i-1].rsi - peaks[i].rsi;
    if (drop >= minDrop && (peaks[i].idx - peaks[i-1].idx) <= maxSpacing) {
      declineStreak++;
    } else {
      break;
    }
  }

  if (declineStreak < 2) return null;

  return {
    peakCount: declineStreak,
    firstPeak: peaks[peaks.length - declineStreak],
    lastPeak:  peaks[peaks.length - 1],
    totalDrop: peaks[peaks.length - declineStreak].rsi - peaks[peaks.length - 1].rsi,
  };
}

// Score:
// 2 picos declinantes: 1 pt
// 3 picos declinantes: 2 pts
// 4+ picos declinantes: 3 pts
```

**Parámetros a validar en backtest:**
- minDrop: 3pp vs 4pp vs 5pp
- lookback: 60 vs 90 vs 120 velas 15m
- minSpacing: 6 vs 8 vs 12 velas

**Timeframe:** 1h para los picos (menos ruido que 15m, más detalle que 4h).

---

### Dimensión 4 — Volume Pressure (rally débil)

**Qué mide:** si el rebote actual tiene volumen real o es un squeeze sin compradores.

```typescript
// Ratio: vol promedio de los últimos 3 rebotes vs vol promedio de las últimas 3 caídas
// "Rebote" = vela verde, "Caída" = vela roja

const last20Bars = bars15m.slice(-20);
const greenVols = last20Bars.filter(b => b.c > b.o).map(b => b.v);
const redVols   = last20Bars.filter(b => b.c < b.o).map(b => b.v);

const avgGreenVol = greenVols.length > 0
  ? greenVols.reduce((a,b) => a+b, 0) / greenVols.length : 0;
const avgRedVol = redVols.length > 0
  ? redVols.reduce((a,b) => a+b, 0) / redVols.length : 0;

// Distribución: las caídas tienen más volumen que los rebotes
const pressureRatio = avgRedVol > 0 ? avgGreenVol / avgRedVol : 1;

// Score:
// pressureRatio < 0.65: 2 pts (rebotes muy débiles)
// pressureRatio < 0.80: 1 pt
// pressureRatio >= 0.80: 0 pts
```

**Alternativa con Taker Buy Ratio (más precisa, requiere llamada API):**
```typescript
// Binance endpoint: GET /futures/data/takerBuySellVol
// takerBuyVol / (takerBuyVol + takerSellVol) < 0.42 = distribución activa
// Más preciso que volumen de velas pero requiere llamada extra
```

**En backtesting:** usar greenVol/redVol ratio (disponible en OHLCV).
**En producción:** agregar taker ratio como confirmación opcional.

---

### Dimensión 5 — CHoCH Structure Reciente

**Qué mide:** si la estructura SMC ya confirmó cambio de carácter bajista recientemente.

```typescript
// Ya lo tenemos de CHOCH_INVALIDATION gate — reutilizar la lógica
const smcResult = calcSmc(recentBars15m, 50, 5);
const recentChoch = smcResult.recentStructure.filter(ev =>
  ev.type === 'CHoCH' &&
  ev.bias === 'BEARISH' &&
  ev.time >= currentTs - (8 * 3600_000)   // último CHoCH bajista en las últimas 8h
);

// Score:
// ≥2 CHoCH bajistas recientes: 2 pts
// 1 CHoCH bajista reciente: 1 pt
// Sin CHoCH reciente: 0 pts
```

---

## Score DIST total y umbral

```
Máximo teórico: 3 (OB) + 2 (ADX) + 3 (peaks) + 2 (vol) + 2 (CHoCH) = 12

Categorías:
  ≥8: EXTREME — distribución clara, entrada de alta convicción
  5-7: HIGH    — entrada válida con gestión normal
  3-4: MEDIUM  — entrada posible, capital reducido
  <3:  LOW     — no entrar
```

---

## Relación con M1A y CIMA

```
M1A:  RSI llega a ≥60 AHORA → pico extremo fresco
CIMA: RSI en [48,62) con Cardwell AHORA
DIST: RSI fue ≥62 en el pasado → rebota débil a [35,52] AHORA
      + score de distribución ≥5 (multi-evidencia)
```

**No hay overlap:** DIST activa DESPUÉS de que M1A y CIMA ya procesaron (o no procesaron) el pico. Es la tercera capa temporal.

**En el motor:** cuando `RSI_ZONE_EXIT` consume una ventana M1A sin entrada Y había extremo previo ≥62 → el estado transiciona a `WATCHING_DIST` en lugar de invalidar. El scanner DIST corre cada 60s buscando el rebote débil.

---

## Próximos pasos de validación

### Fase 1 — Backtest Score (próxima sesión)
Agregar las 5 dimensiones al test `lpsy-matrix.ts` como variables adicionales:
- Medir el uplift de WR por cada dimensión
- Encontrar el threshold de score óptimo (ej: Score≥5 → WR≥82%)

### Fase 2 — Validación ADX
Agregar `calcAdx` al framework de backtesting (no existe aún).
Comprobar en 4h si ADX 20-45 + DI- > DI+ correlaciona con WR superior.

### Fase 3 — Multi-Peak
Implementar `detectDecliningRsiPeaks` en 1h y medir uplift.
Validar minDrop 3pp vs 4pp y lookback 90 vs 120 barras.

### Fase 4 — Si Fase 1-3 muestran Score≥5 → WR≥80%+
Implementar `DistributionService` en motor NestJS.
Estado nuevo: `WATCHING_DIST` en `SwingState['phase']`.
Score threshold en `dist-params.json`.

---

## Preguntas abiertas para el backtest

1. ¿El Multi-Peak en 1h aporta más que en 15m? (más picos = más señal)
2. ¿ADX en 4h es suficiente o necesitamos 1h también?
3. ¿La zona RSI [35,50) sigue siendo la mejor con el score DIST?
4. ¿El `pressureRatio` de volumen tiene signal independiente del OB cluster?
5. ¿Overlap con CIMA? (CIMA cubre [48,52] → si DIST activa en [38,52] hay superposición)

---

## Nomenclatura interna — decisión pendiente

| Opción | Significado | Pros | Contras |
|---|---|---|---|
| **DIST** | Distribution | Claro, técnico | Genérico |
| **TECHO** | Ceiling | Intuitivo, español | Menos preciso |
| **MAREA** | Tide (bajista) | Evocador | No specific |
| **ECLIPSE** | Rally fallido | Poético | Abstracto |
| **SOMBRA** | Shadow rally | Bueno | Puede confundir |
| **OFERTA** | Supply | Técnico español | |

→ Nombre del servicio en código: `DistributionService` o `DistService` independientemente del nombre semántico elegido.
