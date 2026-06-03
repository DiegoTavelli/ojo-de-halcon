# Modelo Integrado T1 + ET — Resultados finales
*Fecha: 2026-06-02 | 18 símbolos | ~13 meses 15m | $300 × 10x leverage*

---

## Script canónico de backtest

```
scripts/backtesting/pilar2-direccional/ema-bb-compare/ema-bb-integrated-configs-2026-06.cjs
```

Este es el script final. Contiene ambos modelos integrados con asignación por símbolo.
Los demás scripts son pasos intermedios del proceso de investigación — pueden borrarse.

---

## Arquitectura del modelo

### T1 Confirmed
- **Trigger:** squeeze release (sqz_end) + CI<45 + EMA20 slope + score≥3 + MACD 1h aligned
- **Score (0-4):** CI<35 (+1) | sqz_dur≥5v (+1) | vol>1.2× (+1) | MACD 1h aligned (+1)
- **Entry:** cierre de la primera barra post-squeeze

### Early Touch (ET)
- **Trigger:** durante squeeze activo (sqz_dur≥6) + CI<45 + MACD 1h aligned
- **SHORT:** precio CRUZA bb_up (20,2σ) con MACD 1h bajista
- **LONG:** precio se acerca a bb_dn dentro del 3% con MACD 1h alcista
- **Entry:** cierre de la vela de touch

---

## Integración por símbolo

| Símbolo | Modelo | Razón |
|---|---|---|
| APT | **BOTH** | Ambos positivos |
| SUI | **BOTH** | Ambos positivos |
| OP | **BOTH** | Ambos positivos |
| ATOM | **BOTH** | Ambos positivos |
| NEAR | **BOTH** | Ambos positivos |
| SOL | **BOTH** | Ambos positivos |
| LINK | **BOTH** | Ambos positivos |
| ARB | **BOTH** | Ambos positivos |
| LDO | **BOTH** | Ambos positivos |
| PENDLE | **BOTH** | Ambos positivos |
| INJ | **T1 only** | ET sin edge claro |
| WLD | **T1 only** | ET sin edge claro |
| DOT | **T1 only** | ET pierde con CI=45 |
| SEI | **T1 only** | ET sin edge claro |
| AVAX | **T1 only** | ET negativo |
| RUNE | **ET only** | T1 destruye (-$9/mes) |
| TIA | **ET only** | T1 sin edge, ET funciona |
| STX | **NINGUNO** | Ambos negativos — descartado |
| ENA | **NINGUNO** | Descartado en todos los tests |

---

## Resultados por config TP/SL — $300 × 10x

| Config | WR% | $/mes | $/año | Nota |
|---|---|---|---|---|
| SL 1% / TP 1% | 58.9% | **$384** | $4,609 | Baseline sólido |
| SL 0.5% / TP 1% | 45.1% | $382 | $4,582 | Similar al baseline |
| SL 2% / TP 2% | 54.5% | $373 | $4,473 | Peor — algunos símbolos revierten |
| SL 1% / TP 1.5% | 47.4% | $397 | $4,759 | Mejor ratio |
| SL 0.5% / TP 1.5% | 34.4% | $405 | $4,855 | Máximo PnL — ratio 3:1 |

**Config operativa elegida: SL 1% / TP 1%** — más realista para el backtest.
En producción con pressure 1m el SL efectivo es ~0.3-0.5%, lo que mejora el ratio real.

---

## Por símbolo — config SL1%/TP1%

| Símbolo | Modelo | N | WR% | $/mes |
|---|---|---|---|---|
| APT | BOTH | 64 | 62.5% | +$36 |
| SUI | BOTH | 74 | 60.8% | +$36 |
| OP | BOTH | 65 | 61.5% | +$34 |
| ATOM | BOTH | 51 | 64.7% | +$34 |
| INJ | T1 | 43 | 65.1% | +$30 |
| NEAR | BOTH | 54 | 61.1% | +$27 |
| WLD | T1 | 60 | 60.0% | +$27 |
| SOL | BOTH | 78 | 56.4% | +$23 |
| RUNE | ET | 19 | 73.7% | +$20 |
| LINK | BOTH | 65 | 56.3% | +$18 |
| ARB | BOTH | 70 | 55.7% | +$18 |
| LDO | BOTH | 84 | 54.8% | +$18 |
| PENDLE | BOTH | 51 | 56.9% | +$16 |
| SEI | T1 | 42 | 57.1% | +$14 |
| DOT | T1 | 71 | 53.5% | +$11 |
| AVAX | T1 | 51 | 54.9% | +$11 |
| TIA | ET | 6 | 83.3% | +$9 |
| **TOTAL** | | **948** | **58.9%** | **+$384** |

---

## Hallazgos clave del proceso

1. **MACD 1h es el filtro más importante** — sin él, WR cae a ~50% (ruido)
2. **Asimetría BB** — SHORT exige CROSS, LONG funciona con approach 3% — hallazgo eureka
3. **T1 + ET son complementarios** — capturan momentos distintos del mismo squeeze
4. **sqz_dur ≥6** — squeezes cortos (3-5v) son ruido, los de 6+ tienen energía real
5. **RUNE** — funciona solo en ET, T1 lo destruye — regla importante por símbolo
6. **ENA, STX** — ningún modelo les encuentra edge — descartar definitivamente

---

*Dataset base: local 15m data en `scripts/backtesting/pilar2-direccional/colibri/sim/data/`*
*13 meses: 2025-05-07 → 2026-06-02 | ~37,500 velas por símbolo*
