# Símbolos — Comportamiento por Par

> Cada símbolo tiene su propio perfil de comportamiento en grids, LONGs y SHORTs.
> Las reglas generales del sistema aplican a todos, pero los parámetros óptimos
> pueden diferir por par. Esta carpeta documenta esas diferencias.

---

## Estructura

| Archivo | Símbolo | Estado |
|---|---|---|
| [SOLUSDT.md](SOLUSDT.md) | Solana | Activo — backtest validado |
| [ADAUSDT.md](ADAUSDT.md) | Cardano | Activo — backtest validado |

## Cómo agregar un símbolo nuevo

1. Correr neutral baseline con `pilar1-neutral/consolidated/pilar1-v6-...cjs --symbol=XXXUSDT`
2. Correr LONG con `pilar1-long/experiments/pilar1-transicion-direccional-v3-...cjs --symbol=XXXUSDT`
3. Correr SHORT con `pilar1-short/experiments/pilar1-transicion-short-v3-...cjs --symbol=XXXUSDT`
4. Comparar variantes V3a vs V3b en SHORT — identificar preferencia del par
5. Documentar resultados en un archivo `XXXUSDT.md` con la misma estructura

## Reglas generales (aplican a todos los símbolos)

- Grid neutral: 40% rango, 60 grids, 3x leverage, compounding cada $50
- LONG: señal BTC mensual >+8% + 1 shift ↑, filtro BTC 7d >0% al entrar
- SHORT: señal BTC mensual <-8%, sin filtro de entrada (V3)
- Salida LONG: BTC 7d <-5% | Trail 20% desde pico | Stop -30%
- Salida SHORT: BTC 7d >+5% | Trail 20% desde mínimo | Stop emergencia +30%
