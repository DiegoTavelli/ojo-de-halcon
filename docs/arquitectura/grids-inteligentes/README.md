# Grids Inteligentes — Índice

Investigación y desarrollo de un mecanismo defensivo para el Pilar 1 (grid bots).
El objetivo: detectar cuándo las órdenes acumuladas fuera del rango tienen baja probabilidad
de recuperarse, y cerrarlas con pérdida pequeña antes de que se vuelvan pérdida grande.

## Estado: INVESTIGACIÓN — backtest pendiente de ejecutar

## Documentos

| Archivo | Contenido |
|---|---|
| [concepto.md](concepto.md) | Motivación, problema, idea central, comparativa con literatura |
| [mecanismo-propuesto.md](mecanismo-propuesto.md) | Triggers, condiciones, lógica de decisión |
| [backtest-plan.md](backtest-plan.md) | Qué medir, cómo, estructura del script, outputs esperados |

## Relación con el sistema actual

El mecanismo NO reemplaza los grids de Binance actuales (Pilar 1).
Es una **capa defensiva adicional** que monitorea el estado del grid
y actúa cuando detecta que el rango ya no es viable.

→ Infraestructura de análisis disponible: `BinanceCustomFuturesBotStatus`, SMC 4h,
  RSI 4h (via `BinanceKlines`), funding rate multi-exchange.
→ Backtest base: `scripts/backtesting/pilar1-neutral/experiments/`
