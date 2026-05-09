# AnÃ¡lisis de Mercado â€” Ãndice

```
pilar1-grids/    ðŸ“Š Grids neutrales â€” cuÃ¡ndo activar, configurar y cerrar
macro-ciclos/    ðŸŒ Ciclo BTC â€” fases, posiciÃ³n actual, escenarios
```

â†’ Para investigaciÃ³n de tokens individuales (pump/dump, holders, vesting): `docs/analisis-mercado/investigacion-tokens/`

---

## ðŸ“Š pilar1-grids â€” Grids neutrales

Todo lo necesario para decidir cuÃ¡ndo activar, configurar y cerrar un grid de Pilar 1.

| Doc | Contenido |
|---|---|
| [estrategia-pilar1-validada.md](pilar1-grids/estrategia-pilar1-validada.md) | â­ Resumen ejecutivo â€” principios validados + checklist diario |
| [grid-viabilidad.md](pilar1-grids/grid-viabilidad.md) | AnÃ¡lisis histÃ³rico mes a mes â€” cuÃ¡ndo hubiera sido viable activar el grid |
| [grid-configuracion-optima.md](pilar1-grids/grid-configuracion-optima.md) | SimulaciÃ³n 90 dÃ­as â€” 40% rango / 60 grids es la config Ã³ptima |
| [grid-shift-dinamico.md](pilar1-grids/grid-shift-dinamico.md) | Reglas de shift cuando el precio se acerca a los lÃ­mites |
| [backtest-compounding.md](pilar1-grids/backtest-compounding.md) | Backtest Ago 2022â†’Abr 2026 con shift + compounding |

---

## ðŸŒ macro-ciclos â€” Ciclo BTC

Contexto estructural para leer cualquier movimiento de mercado.

| Doc | Contenido |
|---|---|
| [posicion-ciclo-actual.md](macro-ciclos/posicion-ciclo-actual.md) | â­ DÃ³nde estamos en el ciclo (2026), escenarios, seÃ±ales de cambio |
| [ciclos-btc.md](macro-ciclos/ciclos-btc.md) | Fases histÃ³ricas del ciclo BTC y cÃ³mo afectan a las altcoins |

---

## Reglas rÃ¡pidas â€” grids

**âœ… Activar cuando:**
- BTC rango mensual < 25% (lateral confirmado)
- Sin evento macro prÃ³ximo (halving, ETF, FOMC)
- MÃ¡s de 18 meses desde el Ãºltimo halving

**âŒ No activar / cerrar cuando:**
- BTC subiÃ³ o bajÃ³ >20% en el mes anterior
- Octubre/Noviembre en aÃ±o de bull run

**ðŸ“… Ventanas seguras:** Agostoâ€“Septiembre | Febreroâ€“Marzo post-correcciÃ³n
**ðŸ”´ Meses peligrosos:** Octubreâ€“Noviembre | Enero | Julio

