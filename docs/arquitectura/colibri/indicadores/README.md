# Biblioteca de Indicadores — Sistema Colibri

Documentación técnica profunda de los indicadores usados en el sistema.
Cada archivo explica el trasfondo teórico, la fórmula, las limitaciones,
y cómo se aplica específicamente en nuestro contexto.

---

## Índice

| Indicador | Archivo | Uso en sistema | Estado |
|---|---|---|---|
| ADX (Average Directional Index) | [adx.md](adx.md) | Gate de régimen BB_DUAL, complemento al CI | ✅ Documentado, validado en backtest CI+ADX |
| Choppiness Index (CI) | [choppiness-index.md](choppiness-index.md) | Selector de régimen primario (T1+ET vs BB_DUAL) | ✅ Documentado, validado en backtest |
| RSI + Cardwell Range Shift | [rsi-cardwell.md](rsi-cardwell.md) | Plateau gate BB_DUAL, failure swing T1, BTC correlation | ✅ Documentado, H3 rechazada por backtest |
| Compositor de Señales | [compositor-senales.md](compositor-senales.md) | Arquitectura del sistema de scoring CI+ADX+RSI | ✅ Documentado, backtests realizados |
| Matriz Multi-Timeframe | [matriz-multi-timeframe.md](matriz-multi-timeframe.md) | Sistema de derivación de estrategias 4h/1h/15m | ✅ Diseño conceptual completo |
| Elder Triple Screen + Impulse | [elder-triple-screen.md](elder-triple-screen.md) | Marco teórico base del sistema. Tide/Wave/Ripple + Impulse State | ✅ Documentado con mapeo a nuestro sistema |
| Triple Screen — Resultados backtest | [triple-screen-resultados.md](triple-screen-resultados.md) | 46 combinaciones ≥58%, top señal 100% bias, routing por datos | ✅ Validado empíricamente |
| Capa 1 — MACD 4h Impulse | [capa1-macro-macd.md](capa1-macro-macd.md) | Implementación Screen 1, señales top, regla de oro | ✅ Documentado |
| Estrategia Macro Swing | [estrategia-macro-swing.md](estrategia-macro-swing.md) | SL 1.5%, TP 5%, hold 24h — piloto SOL+NEAR | ✅ Diseño validado, pendiente backtest |
| Macro Swing — Resultados | [macro-swing-resultados.md](macro-swing-resultados.md) | WR 80.4%, $222/mes, N=55, alarmas de Abril 2026 | ✅ Backtest completo |
| Alpha Factor Matrix | [alpha-factor-matrix.md](alpha-factor-matrix.md) | IC, ICIR, Kelly Criterion — framework de investigación probabilística | ✅ Diseño documentado, pendiente implementación |

---

## Relaciones entre indicadores

```
CI (regime geometry)   ──┐
                          ├──→ Régimen del mercado → qué estrategia activar
ADX (regime strength)  ──┘

RSI 1h (momentum 1h)   ──→ Plateau gate (BB_DUAL entrada) + BTC correlation filter
RSI 15m (momentum 15m) ──→ Slope pre-entrada (zona gris) + ThesisWatcher trajectory
```

## Por qué los tres juntos

Ninguno es suficiente solo:

- **CI solo:** no distingue "lateral con zigzag" de "lateral con micro-dirección". Falsos positivos en zona 50-62.
- **ADX solo:** lento para arrancar (suavizado 14 períodos × 2). Da señales tarde en transiciones rápidas.
- **RSI solo:** los niveles absolutos no significan lo mismo en distintos regímenes (Cardwell).

Combinados: CI detecta la eficiencia del movimiento, ADX confirma la fuerza (o ausencia) de dirección, RSI confirma el estado del momentum en el timeframe de entrada.

---

## Backtests realizados

| Script | Pregunta | Resultado |
|---|---|---|
| `ci-zones-4-by-side.cjs` | WR por zona CI | ✅ 71.5% WR en CI>62, 63-67% en CI 50-62 |
| `regime-transition-analyzer.cjs` | ¿RSI floor shift predice dirección? | ❌ H3 RECHAZADA (41.7% accuracy = azar) |
| `regime-transition-analyzer.cjs` | ¿Plateau activo antes de transición? | ❌ H1 RECHAZADA (9% rate, no es predictor) |
| `ci-adx-dual-gate-analyzer.cjs` | ¿CI + ADX expande universe tradeable? | ✅ G4 (CI50-62+ADX<20): WR=63.6%, N=4445, $1483/mes |
| `rsi-pattern-compositor.cjs` | ¿Qué patrón RSI tiene sesgo por régimen? | ⚠ Max sesgo individual: 48%. Edge viene de convergencia |

---

*Última actualización: 2026-06-03*
