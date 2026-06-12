# Grids Inteligentes — Índice

Investigación y diseño de un sistema de grids propio, construido sobre la infraestructura del IC Matrix.
Objetivo: reemplazar el grid de Binance (que no permite control parcial) con un sistema que detecta régimen,
usa DGT para exit asimétrico, y aplica WEL para limitar exposición máxima.

**Motivación directa:** grid SOL generó +$30 en round-trips → mercado cayó → sin control de salida → -$80 final = -$50 neto.

## Estado: INVESTIGACIÓN COMPLETA — backtests H-Grid-1/2/3 pendientes antes de implementar

---

## Documentos de investigación

| Archivo | Contenido |
|---|---|
| [04-fundamentos-matematicos.md](04-fundamentos-matematicos.md) | Prueba matemática EV=0 (arXiv 2506.11921), Kelly aplicado a grids, DGT results (60-70% IRR) |
| [05-grids-direccionales.md](05-grids-direccionales.md) | Grid long-only / short-only en tendencia, ADX+DI, WEL, funding drag, liquidación, trailing |
| [06-arquitectura-propuesta.md](06-arquitectura-propuesta.md) | Diseño completo sobre IC Matrix: 3 capas, árbol de decisión, DGT exit, backtests requeridos |

## Documentos de capa defensiva (previos — complementarios)

| Archivo | Contenido |
|---|---|
| [concepto.md](concepto.md) | Capa defensiva para grids Binance actuales (Pilar 1) |
| [mecanismo-propuesto.md](mecanismo-propuesto.md) | Triggers, condiciones y lógica de decisión defensiva |
| [backtest-plan.md](backtest-plan.md) | Plan de backtest para la capa defensiva |

---

## Síntesis de la investigación

### El resultado más importante

Un grid sin filtro de régimen tiene **expectativa cero antes de comisiones** (prueba matemática arXiv 2506.11921).
El exit de régimen no es una mejora opcional — es lo que convierte el grid en Kelly-positivo.

```
Sin exit: Kelly f* = 0% (no juegues)
Con exit (pérdida máx 1.5%): Kelly f* = 42% → 10-21% capital útil por grid
```

### Tres tipos de grid según el mercado

| Condición | Grid | Señal clave |
|---|---|---|
| ADX < 20 + CI > 61.8 | NEUTRAL | Lateralización confirmada |
| ADX > 25 + DI+ > DI- + S1=BULL | LONG | Tendencia alcista |
| ADX > 25 + DI- > DI+ + S1=BEAR | SHORT | Tendencia bajista |
| ADX > 40 | PAUSA | Movimiento explosivo |

### La infraestructura que ya tenemos

El IC Matrix cubre el 80% de lo que el grid necesita como inteligencia:
`S1` (tipo de grid) + `ADX14` (fuerza) + `CI14` (lateralización) + `RSI 1h` (bias) + `ATR 4h` (spacing)

### Próximos pasos (en orden)

1. **H-Grid-1** — Backtest SOL/ADA con y sin DGT exit (2024–2026, incluye bear Ene 2026)
2. **H-Grid-2** — Sensibilidad ATR multiplier para spacing (0.4 / 0.5 / 0.6 / 0.7)
3. **H-Grid-3** — Impacto del funding rate en P&L histórico
4. **GridExecutorService** — Implementación NestJS (bloqueado hasta backtests)

---

*Investigación: Diego Tavelli + Claude | 2026-06-11*
*Base: arXiv 2506.11921, Passivbot, jordantete/grid_trading_bot, Jesse framework*
