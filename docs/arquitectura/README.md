# Arquitectura del Sistema — Índice

Documentación técnica de todos los componentes del sistema de trading.
Cada sección tiene su propio README con el detalle.

---

## Secciones

### [ic-matrix/](ic-matrix/README.md) — IC Matrix (Pilar 2 Direccional) ⭐

Sistema de señales basado en Information Coefficient multi-capa: 4h define dirección,
1h valida tesis, 15m provee timing. Fundamento cuantitativo de toda la operativa direccional.

| Archivo | Contenido |
|---|---|
| [ic-matrix/README.md](ic-matrix/README.md) | Visión general, estado de capas, framework Elder+IC |
| [ic-matrix/capa-0.md](ic-matrix/capa-0.md) | IC 4h sellado: IC=-0.60, ICIR=4.36, LPSY descartado |
| [ic-matrix/capa-1.md](ic-matrix/capa-1.md) | S1_1h: WR=63.1% en BULL, stale=3.7%, Elder confirmado |
| [ic-matrix/capa-2.md](ic-matrix/capa-2.md) | M1/M2 15m: en validación, hipótesis IC Score→mecanismo |
| [ic-matrix/caso-20260604.md](ic-matrix/caso-20260604.md) | Post-mortem -$97.71: diagnóstico, simulación, lecciones |

---

### [colibri/](colibri/README.md) — Sistema Colibrí (Pilar 2)
Scalping automatizado en Binance Futures. Scanner BB → filtro per-símbolo
→ RSI pattern 15m → guard post-entrada.

| Subcarpeta/Archivo | Contenido |
|---|---|
| [signal-flow.md](colibri/signal-flow.md) | Flujo completo señal → trade → journal |
| [scanner.md](colibri/scanner.md) | Detección BB doble, datos calculados, formato de señal |
| [entry-filters.md](colibri/entry-filters.md) | Pipeline de filtros pre-entrada (RsiPatternFilter) |
| [pending-queue.md](colibri/pending-queue.md) | Cola pending, direction flip, timeouts contextuales |
| [guard.md](colibri/guard.md) | Guard post-entrada: mecanismos, pressure-1m |
| [pressure-1m.md](colibri/pressure-1m.md) | Exit algorítmico: CVD, CLV, 4 condiciones A/B/C/D |
| [filter-calibration.md](colibri/filter-calibration.md) | Metodología backtest→matriz→filter.ts por símbolo |
| [live-data.md](colibri/live-data.md) | Estructura datos en producción (trades, snapshots) |
| [sc-bc-detection/](colibri/sc-bc-detection/README.md) | SC/BC: capitalización en 15m, override RSI gate |

### [rsi/](rsi/README.md) — Motor RSI
Cálculo, detección de patterns, gates de entrada.

| Archivo | Contenido |
|---|---|
| [rsi-1h-gate.md](rsi/rsi-1h-gate.md) | Gate RSI 1h: threshold dinámico SHORT y LONG |
| [rsi-failure-swing.md](rsi/rsi-failure-swing.md) | Failure swing Wilder: fases, extremum, confirmation gap |
| [rsi-context-engine.md](rsi/rsi-context-engine.md) | SignalContext: oversoldPlateau, chochRecent1h |
| [rsi-direction-signal.md](rsi/rsi-direction-signal.md) | Dirección RSI 1h (declinando vs ascendiendo) |

### [smc/](smc/README.md) — Smart Money Concepts
Swing bias 4h/1h, CHoCH, Order Blocks.

| Archivo | Contenido |
|---|---|
| [glosario.md](smc/glosario.md) | Definiciones: HH/HL/LH/LL, CHoCH, OB, BOS |
| [filtros-tendencia-mtf.md](smc/filtros-tendencia-mtf.md) | Uso de SMC como filtro multi-timeframe |
| [evidencia-produccion.md](smc/evidencia-produccion.md) | Casos reales, aprendizajes |

### [grids-inteligentes/](grids-inteligentes/README.md) — Pilar 1 defensivo
Mecanismo para cerrar posiciones acumuladas cuando el grid sale del rango.
Estado: INVESTIGACIÓN — backtest validó señal distancia >5%.

| Archivo | Contenido |
|---|---|
| [concepto.md](grids-inteligentes/concepto.md) | Problema, idea central, evidencia literatura |
| [mecanismo-propuesto.md](grids-inteligentes/mecanismo-propuesto.md) | Triggers, lógica de decisión, falso positivo |
| [backtest-plan.md](grids-inteligentes/backtest-plan.md) | Plan de validación, criterio de viabilidad |

### Documentos raíz

| Archivo | Contenido |
|---|---|
| [capital-y-estado.md](capital-y-estado.md) | Gestión de capital: Pilar 1 vs Pilar 2, estado JSON |
| [contexto-de-entrada.md](contexto-de-entrada.md) | SignalContext: cómo se construye el contexto de señal |
| [market-mood-colibri.md](market-mood-colibri.md) | Market mood: BTC bias, sesiones, ciclos |

---

## Relación con el código

```
Motor NestJS: scripts/motor/src/
  colibri/           → ver colibri/
    entry-filters/
      climax/        → ver colibri/sc-bc-detection/
  rsi/               → ver rsi/
  smc/               → ver smc/
  signal-context/    → ver rsi/rsi-context-engine.md

Backtesting: scripts/backtesting/
  pilar1-neutral/    → ver grids-inteligentes/
  pilar2-direccional/colibri/ → ver colibri/filter-calibration.md

Símbolos calibrados: docs/simbolos/
  SOLUSDT.md | NEARUSDT.md | AVAXUSDT.md | DOTUSDT.md | LINKUSDT.md | SUIUSDT.md
```

---

## Flujo de desarrollo — regla del equipo

```
Nuevo mecanismo → backtest → evidencia empírica → implementar → documentar
                                                               ↑
                                                     (esta carpeta)
```

Cada mecanismo en producción tiene su doc en esta carpeta.
Si está en código pero no aquí → está incompleto.
