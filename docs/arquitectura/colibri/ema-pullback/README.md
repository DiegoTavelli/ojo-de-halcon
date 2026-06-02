# EMA Pullback — Estrategia de Entrada en Tendencia

> Iniciada: 2026-06-01
> Estado: **backtest completo ✅ | producción pendiente | combinación BB+EMA en investigación**

---

## Resumen ejecutivo

El scanner EMA Pullback detecta entradas con la tendencia en mercados trending (CI < 42).
Complementa el BB scanner actual que es counter-trend y no genera señales durante tendencias.

**Resultado del backtest (90d, CI<42, setup D — mejor configuración):**
- 31 trades aprobados por filtros productivos / 7 símbolos
- WR 71% | PnL +16% en 90 días
- Mejor símbolo: AVAX (WR 78.9%, 19 trades)

---

## El problema que resuelve

El scanner BB (20p, 2σ) es inherentemente counter-trend:
- Dispara cuando el precio toca la banda extrema (percentil 95%)
- En tendencia: el precio nunca llega al extremo opuesto → **0 señales durante los mejores movimientos**

Confirmado en SOL 15m Mayo-Junio 2026: caídas de $96→$79 sin ninguna señal BB SHORT.

---

## Arquitectura de producción

```
colibri-scanner.cjs   →  POST /colibri/signal  →  Motor NestJS
(BB touch detector)                                (filtros + worker + trade)

ema-scanner/          →  POST /colibri/signal  →  Motor NestJS  [PENDIENTE ACTIVAR]
(EMA pullback)                                     (mismos filtros + worker)
```

El motor no necesita cambios. Ambos scanners usan el mismo protocolo `ColibriSignal`.
El campo `signal_source: 'BB' | 'EMA_PULLBACK'` diferencia el origen para analytics.

El EMA scanner está implementado en producción pero **no activado** — pendiente
calibración de mechaPct en los filtros per-símbolo antes de activar.

---

## Parámetros calibrados (post-backtest)

```
CI threshold:      42   (sweep validó que 42 > 40 > 50 en WR)
EMA tolerancia:    0.8% (0.3% era demasiado estricto: 2 señales en 90d)
RSI SHORT:         [48, 65]
RSI LONG:          [35, 52]
Vol ratio:         < 0.85 del baseline (score 4 vs score 3)
Velas mínimas:     5 consecutivas
CI fix:            ta.tr(true) — NO ta.atr(1) (evita CI negativo)
```

---

## Hallazgos por símbolo

| Símbolo | Trades aprobados | WR | Dirección recomendada |
|---|---|---|---|
| AVAX | 19 | 78.9% | BOTH — SHORT 85.7% en sweep |
| LINK | 7 | 71.4% | LONG only — SHORT 25% destruye PnL |
| DOT | 1 | 100% | Muestra insuficiente |
| SOL | 1 | 100% | Muy baja frecuencia con filtros productivos |
| SUI | 0 | — | Filtros productivos rechazan todo |
| APT | 0 | — | Mismo problema que SUI |
| NEAR | 2 | 50% | Insuficiente |

**Conclusión práctica:** activar EMA scanner inicialmente solo en **AVAX** y **LINK LONG**.

---

## Problema pendiente: mechaPct en filtros productivos

Los filtros productivos calibraron `mechaPct` para señales BB.
En señales EMA el valor correcto es `distEma × 100` (< 0.8%), no `bbPct × 100` (15-41%).

Fix necesario antes de activar en producción:
- Actualizar `FILTER_MAP` de cada símbolo para detectar señales EMA_PULLBACK
- O crear un bypass de mechaPct cuando `signal_source === 'EMA_PULLBACK'`

---

## Hipótesis BB + EMA en investigación

**Observación en TradingView (no backtestada aún):**
La señal EMA más limpia ocurre cuando el EMA 20 y la banda interna del BB Dual
coinciden en precio → double confluence. Candidato para v2 experimental.

Ver: `../signals/README.md` → sección "Combinación BB Dual + EMA"

---

## Documentos en esta carpeta

| Archivo | Qué documenta |
|---|---|
| [README.md](README.md) | Este archivo — visión, estado, resultados |
| [signal-detection.md](signal-detection.md) | Condiciones exactas calibradas + bugs corregidos |
| [regime-engine.md](regime-engine.md) | CI(14) — threshold 42, fix ta.tr, integración dual |
| [certezas-dudas.md](certezas-dudas.md) | Literatura + estado de cada hipótesis |
| [backtest-plan.md](backtest-plan.md) | Scripts de backtest + resultados |

**PineScript:**
→ `../../../../docs/pinescript-code/ema-scanner/ema-pullback-scanner-v1.pine`

---

*Creado: 2026-06-01*
*Actualizado: 2026-06-01 — post-backtest + validación TradingView*
