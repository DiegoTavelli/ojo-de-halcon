# Cancelación adaptativa del Trigger — ATR como normalizador

## Contexto del problema

El trigger CIMA detecta una señal en 15m y en los siguientes minutos monitorea
si el movimiento se confirma o revierte. Actualmente el criterio de cancelación es:

```
Si RSI_fresco > pivotRsi + cancelTolerance → CANCELLED
```

El problema: `cancelTolerance` es un valor fijo en puntos de RSI.
Los sweeps de los últimos 90 días muestran que el umbral óptimo varía por símbolo:

| Símbolo   | Tol. óptima | Baseline WR | WR con gate |
|-----------|-------------|-------------|-------------|
| SOLUSDT   | 2.5 pp      | 65.0%       | 82.4%       |
| 1000PEPE  | 0.5–2.5 pp  | 58.9%       | 88.0%       |
| NEARUSDT  | 4.5 pp      | 66.0%       | 72.2%       |

NEAR necesita 4.5pp donde SOL necesita 2.5pp porque NEAR es más volátil.
**La tolerancia óptima escala con la volatilidad del símbolo.**

---

## La analogía con SL/TP

El sistema ya resuelve este problema para SL y TP:

```
slDist = |m1High - entryPrice| + ATR_4h × 0.20
```

El ATR 4h captura la volatilidad actual del símbolo y la usa para escalar
la distancia del stop. Un SOL con ATR 4h = $4 tiene un SL diferente a un
NEAR con ATR 4h = $0.08 aunque el % de movimiento sea similar.

**La propuesta es aplicar la misma lógica al umbral del trigger:**

```
cancelTolerance = ATR_RSI × multiplier
```

Donde `ATR_RSI` mide cuánto "respira" el RSI dentro de la vela 15m de forma natural.

---

## Qué es ATR_RSI

El ATR se puede calcular sobre cualquier serie de tiempo — no solo sobre precio.
Aplicado al RSI produce una medida de la volatilidad *del oscilador mismo*:

```
True Range del RSI (para cada vela 15m):
  TR_RSI[i] = max(|RSI[i] - RSI[i-1]|, |RSI_high[i] - RSI_low[i]|)

ATR_RSI = Wilder_smooth(TR_RSI, período)
```

En la práctica, dado que el RSI se calcula sobre closes de 15m (sin high/low del RSI
por vela), la versión más directa es:

```
ATR_RSI[i] = |RSI[i] - RSI[i-1]|   (variación entre velas cerradas)
ATR_RSI_suavizado = EMA(ATR_RSI, 14)
```

Esto nos dice: "en promedio, cuánto mueve el RSI de una vela 15m a la siguiente".

---

## Conexión ATR_precio → ATR_RSI (el puente)

¿Por qué NEAR con más volatilidad de precio tiene más volatilidad de RSI?

Porque el RSI de Wilder depende del ratio de ganancias vs pérdidas promedio.
Cuando el precio tiene movimientos bruscos (ATR alto), los cambios relativos
entre velas son mayores, y el RSI oscila con más amplitud.

La relación no es lineal ni perfecta, pero hay una correlación estructural:
- Símbolo con ATR% alto → RSI more volátil → umbral de cancelación debe ser mayor
- Símbolo con ATR% bajo → RSI más estable → umbral más chico ya discrimina

**Literatura de respaldo:**

El concepto de "ATR del RSI" existe formalmente en análisis técnico:
- [ATR-Guided RSI](https://abouttrading.substack.com/p/the-atr-guided-rsi-a-powerful-new): aplica ATR sobre los valores del RSI para crear un threshold dinámico de señales
- [ATR Adjusted RSI (TradingView)](https://www.tradingview.com/script/98WaKpYi-ATR-Adjusted-RSI/): suaviza el RSI en función de volatilidad (ATR alto → más suavizado)
- [ATR Adaptive RSI Oscillator (TradingView)](https://www.tradingview.com/script/WxRL7biz-ATR-Adaptive-RSI-Oscillator/): ajusta el período del RSI según ATR — períodos más largos en alta volatilidad
- [Normalization of Oscillating Indicators (Medium/Superalgos)](https://medium.com/superalgos/normalization-of-oscillating-indicators-to-create-dynamic-overbought-and-oversold-levels-338d4ef72914): z-score normalization sobre osciladores para niveles dinámicos

La idea de **normalizar la tolerancia del trigger por ATR_RSI** es una extensión directa
de estos trabajos, aplicada al contexto específico del Failure Swing CIMA.

---

## Formulación propuesta

### Opción A — ATR del RSI directo

```typescript
// Calcular variación promedio del RSI en las últimas N velas 15m
function calcRsiAtr(rsiValues: number[], period = 14): number {
  const changes = [];
  for (let i = 1; i < rsiValues.length; i++) {
    changes.push(Math.abs(rsiValues[i] - rsiValues[i - 1]));
  }
  // Wilder smooth
  return wilderSmooth(changes, period);
}

// Usar como cancelTolerance
cancelTolerance = rsiAtr * multiplier   // multiplier a sweepear: 0.3, 0.5, 0.7, 1.0
```

**Ventaja:** escala automáticamente con la volatilidad del RSI del símbolo.
**Riesgo:** en momentos de RSI muy quieto, el umbral podría ser demasiado chico.
Se puede agregar un floor: `Math.max(cancelTolerance, 0.5)`.

### Opción B — ATR% del precio como proxy

```typescript
// ATR% = ATR_4h / precio_actual × 100
// Símbolo con 3% ATR% tiene más volatilidad que uno con 1%
cancelTolerance = atrPct * scalingFactor   // scalingFactor a calibrar
```

**Ventaja:** ya tenemos el ATR 4h calculado (se usa en SL/TP).
**Riesgo:** la relación ATR_precio → ATR_RSI no es directa, varía por símbolo.

### Opción C — ATR_RSI normalizado (recomendada)

```typescript
// Calcular ATR_RSI en las últimas 14 velas cerradas (idéntico período al RSI)
// cancelTolerance = ATR_RSI × factor

// Interpretación:
// ATR_RSI = 1.5pp → el RSI mueve 1.5pp por vela en promedio
// factor = 1.0 → tolerar hasta 1.5pp de recuperación antes de cancelar
// factor = 0.5 → muy estricto: cancela si el RSI vuelve la mitad del movimiento promedio
// factor = 1.5 → tolerante: aguanta hasta 1.5x el movimiento promedio habitual
```

Esta es la opción más limpia porque:
1. La unidad es la misma que el umbral (puntos de RSI)
2. No requiere conversión ATR_precio → ATR_RSI
3. Adapta automáticamente a régimen (momento de baja volatilidad del RSI = umbral chico)

---

## Validación pendiente en backtesting

Antes de implementar en producción:

1. **Calcular ATR_RSI histórico** para SOL, PEPE y NEAR en el período de 90 días
2. **Comparar con los umbrales óptimos del sweep fijo:**
   - SOL: ATR_RSI promedio ≈ ? pp vs umbral óptimo 2.5pp
   - NEAR: ATR_RSI promedio ≈ ? pp vs umbral óptimo 4.5pp
3. **Si la correlación es alta** → ATR_RSI × 1.0 (o factor cercano) es el candidato
4. **Sweepear el factor** en el mismo framework `sweep-engine.ts` (pasar función de tolerancia en vez de array fijo)

La señal de éxito: el factor óptimo debería ser similar para los tres símbolos,
aunque las tolerancias absolutas difieran.

---

## Integración con el sistema actual

### En backtesting (trigger-1m framework)
- Modificar `sweep-engine.ts` para aceptar `toleranceFn: (rsiHistory: number[]) => number`
- En `simulateTrigger`, antes del loop 1m, calcular `ATR_RSI` con las `closes15mClosed`
- Pasar como `cancelTolerance` dinámico

### En producción (motor NestJS)
- En `ic-matrix-trigger.service.ts`, al crear el contexto del trigger CIMA:
  - Calcular `ATR_RSI` con las últimas 14 velas 15m cerradas (ya disponibles)
  - Pasar `cancelTolerance = calcRsiAtr(closedRsiArr) × factor`
- No requiere fetch extra: los datos ya están en memoria

---

## Relación con la arquitectura C0 → H3 → 15m

Hay una coherencia filosófica con el resto del sistema:

- **Capa C0 (4h):** interpreta estructura con ADX/DI. El ADX mide volatilidad direccional.
- **Capa ATR_SL:** escala el riesgo por volatilidad del precio.
- **Capa RSI_ZONE_EXIT (fresh gate):** usa RSI fresco para invalidar señales.
- **Capa trigger (propuesta):** usa ATR_RSI para calibrar cuánto "ruido" tolerar antes de cancelar.

El principio es el mismo en todas las capas:
> **Las métricas absolutas fallan en distintos regímenes. Las métricas relativas a la volatilidad son robustas.**

Esto es Soros aplicado a parámetros: el mercado cambia, los umbrales deben cambiar con él.

---

## Próximos pasos concretos

- [ ] Agregar `calcRsiAtr()` al framework trigger-1m
- [ ] Modificar `sweep-engine.ts` para aceptar `toleranceFn` como alternativa a array fijo
- [ ] Crear test `cima-atr-rsi-sweep.ts` comparando:
  - baseline fijo (2.5pp)
  - ATR_RSI × 0.5 / × 1.0 / × 1.5
  - para SOL + PEPE + NEAR en simultáneo
- [ ] Si el factor óptimo converge (~1.0 para los tres símbolos), implementar en producción
- [ ] Documentar factor elegido en `ic-matrix.config.ts` como constante nombrada

---

*Creado: 2026-06-28 | Sesión de investigación del mecanismo CIMA trigger*
*Base empírica: sweep 0.5→5.0pp en SOLUSDT / 1000PEPEUSDT / NEARUSDT (90 días OOS)*
