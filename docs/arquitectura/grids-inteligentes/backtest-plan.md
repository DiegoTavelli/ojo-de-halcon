# Backtest — Plan de validación empírica

## Pregunta central

> Dado que el precio del par salió del rango del grid, ¿con qué probabilidad
> vuelve al rango en N velas 4h — y qué señales activas en ese momento
> predicen que NO va a volver?

---

## Script a crear

```
scripts/backtesting/pilar1-neutral/experiments/grid-exit-probability-v1-2026-05.cjs
```

Sigue las mismas convenciones que los backtests existentes:
- Node.js puro (`.cjs`), sin dependencias externas
- Fetch de Binance FAPI (misma función `fetchJSON` del resto)
- Parámetros por CLI (`--symbol`, `--days`, `--range-pct`, `--export`)
- Output a stdout + JSON exportable
- Sin UI — los datos se analizan en Node directamente

---

## Datos necesarios y fuentes

| Dato | Fuente | Intervalo |
|---|---|---|
| Precio OHLCV | Binance FAPI `/fapi/v1/klines` | 4h, 365 días |
| RSI 4h | Calculado sobre los mismos klines (Wilder 14) | — |
| SMC bias 4h | `smcBias()` — función ya existente en el backtest | — |
| BTC precio | Binance FAPI, mismo endpoint | 4h |

Funding histórico **no disponible** en Binance FAPI histórico — se excluye del backtest.
Se puede agregar en validación en producción.

---

## Lógica de simulación

```
Para cada par (SOLUSDT, ADAUSDT, XRPUSDT):

  1. DEFINIR RANGO SIMULADO
     - Ventana deslizante de 30 días: calcular midpoint como SMA(30 días en 4h)
     - Range = midpoint ± range_pct (default: ±15% — rango típico Pilar 1)
     - Avanzar la ventana cada 30 días (no solapar rangos)

  2. DETECTAR EXIT EVENT
     - Por cada vela 4h: ¿precio cierra fuera del rango?
     - Si sí → registrar el evento con el estado de los indicadores:
         { ts, symbol, price, rangeMin, rangeMax, distancePct,
           rsi4h, smcBias, btcBias, velasFuera: 1 }

  3. TRACKEAR RETORNO
     - Contar cuántas velas 4h hasta que precio vuelve al rango
     - Si no vuelve en 48 velas (8 días) → "no retornó" = false
     - Registrar: { returnedAt: N | null, returned: bool }

  4. SEGMENTAR
     Para cada exit event, categorizar por estado de señales:
       - choch: true/false (smcBias cambió en las últimas 3 velas 4h)
       - rsiTrend: true/false (RSI 4h en zona tendencial ≥ 2 velas)
       - timeOut: cuántas velas 4h llevan fuera del rango
       - distancePct: % de distancia al borde del rango
```

---

## Output esperado

```
═══════════════════════════════════════════════════════════════
 GRID EXIT PROBABILITY | SOLUSDT | 365d | range=±15%
═══════════════════════════════════════════════════════════════

 EVENTOS TOTALES DE EXIT: 47

 PROBABILIDAD DE RETORNO EN N VELAS 4H:
   Retornó en  4h (1 vela):   XX% (N=XX)
   Retornó en 16h (4 velas):  XX%
   Retornó en 32h (8 velas):  XX%
   Retornó en 48h (12 velas): XX%
   Retornó en 96h (24 velas): XX%
   No retornó en 192h:        XX%

 SEGMENTACIÓN POR SEÑALES ACTIVAS:
   Sin señales activas         → retorno XX% en 48h (N=XX)
   Solo CHoCH activo           → retorno XX% en 48h (N=XX)
   CHoCH + RSI tendencial      → retorno XX% en 48h (N=XX)  ← señal clave
   CHoCH + RSI + ≥3 velas out  → retorno XX% en 48h (N=XX)  ← señal fuerte
   Todos activos               → retorno XX% en 48h (N=XX)  ← señal máxima

 SEGMENTACIÓN POR DISTANCIA AL RANGO:
   0-2% fuera del rango  → retorno XX%
   2-5% fuera            → retorno XX%
   5-10% fuera           → retorno XX%
   >10% fuera            → retorno XX%

 SEGMENTACIÓN POR TIEMPO FUERA:
   1-2 velas 4h          → retorno XX%
   3-4 velas 4h          → retorno XX%
   5-8 velas 4h          → retorno XX%
   >8 velas 4h           → retorno XX%
═══════════════════════════════════════════════════════════════
```

---

## Criterio de validación del mecanismo

El mecanismo tiene sentido si se cumple:

```
P(retorno | sin señales) > P(retorno | CHoCH + RSI) por ≥ 20pp

Ejemplo válido:
  Sin señales: retorna en 48h el 65% de los casos
  CHoCH + RSI: retorna en 48h el 38% de los casos
  Diferencia: -27pp → señal útil, vale la pena activar el mecanismo

Ejemplo inválido:
  Sin señales: retorna en 48h el 65%
  CHoCH + RSI: retorna en 48h el 58%
  Diferencia: -7pp → señal débil, no justifica el sistema
```

Si la diferencia es ≥ 20pp → proceder con la implementación del mecanismo.
Si es < 20pp → explorar otros triggers o ajustar los umbrales.

---

## Pares a testear

- SOLUSDT — principal bot Pilar 1
- ADAUSDT — segundo bot Pilar 1
- XRPUSDT — referencia de otro perfil de volatilidad
- BTCUSDT — baseline (menor volatilidad, distinto comportamiento)

Comparar si la señal CHoCH+RSI tiene consistencia entre pares o es específica de cada uno.

---

## Cuándo correr el backtest

Cuando el código del script esté listo — estructura estimada: ~200 líneas siguiendo
el template de `colibri-smcbb-backtest.cjs`. No requiere UI ni frontend.

Ver estado en: `docs/colaboracion/pendientes/sistema.md`
