# IC Matrix NEARUSDT — Resultados Lifetime

**Fecha:** 2026-06-03  
**Script:** `ic-matrix-near-lifetime.cjs`  
**Período:** Ene 2021 → Jun 2026 | N=45.278 observaciones 1h (5.4 años)

---

## Top señales Triple Screen (IC≥0.20, N≥30)

```
Combinación                              | N    | IC4h   | Dir%  | +mov  | -mov  | SL    | TP
──────────────────────────────────────────────────────────────────────────────────────────────
NEUTRAL+GRIS_CLEAN+PLATEAU_OB            |   32 | -0.875 |   6%↓ | +2.32%| -2.52%|  3.0% |  1.9%
NEUTRAL+GRIS_CLEAN+OB_APPROACH           |   42 | -0.714 |  14%↓ | +1.62%| -2.69%|  3.2% |  1.3%
NEUTRAL+TRENDING+OB_APPROACH             |  285 | -0.628 |  19%↓ | +1.87%| -2.41%|  2.9% |  1.5%
NEUTRAL+GRIS_NOISY+OB_APPROACH           |  177 | -0.616 |  19%↓ | +2.14%| -2.23%|  2.7% |  1.7%
NEUTRAL+TRENDING+EXTREME_OS              |   41 | +0.610 |  80%↑ | +5.24%| -2.73%|  3.3% |  4.2%
NEUTRAL+TRENDING+PLATEAU_OB              |  580 | -0.576 |  21%↓ | +1.82%| -2.27%|  2.7% |  1.5%
NEUTRAL+GRIS_CLEAN+OS_APPROACH           |   39 | +0.538 |  77%↑ | +2.34%| -0.87%|  1.0% |  1.9%
BEAR+LATERAL+NEUTRAL                     |  892 | -0.529 |  24%↓ | +1.55%| -2.09%|  2.5% |  1.2%
BEAR+GRIS_CLEAN+NEUTRAL                  | 2411 | -0.505 |  25%↓ | +1.64%| -2.15%|  2.6% |  1.3%
BEAR+GRIS_NOISY+NEUTRAL                  | 1464 | -0.469 |  27%↓ | +1.78%| -2.36%|  2.8% |  1.4%
BEAR+LATERAL+PLATEAU_OS                  |   32 | -0.438 |  28%↓ | +1.83%| -1.18%|  1.4% |  1.5%
NEUTRAL+GRIS_NOISY+PLATEAU_OB            |  601 | -0.414 |  29%↓ | +1.80%| -2.20%|  2.6% |  1.4%
```

---

## Señales Tipo B — Alto impacto, baja frecuencia

```
BULL(NEAR S1) + PLATEAU_OS:
  IC(4h) = +1.000  N=56  100%↑  +mov=4.77%  -mov=0.00%  ICIR=0.00
  → Idéntico a SOL. 56 casos en 5.4 años, ninguno falló.
  → Solo ocurre en fondos de correcciones dentro de bull runs.

BEAR(NEAR S1) + PLATEAU_OB:
  IC(4h) = -0.925  N=53  96%↓  ICIR=4.26✓  -mov=4.17%
  → 96% accuracy. ICIR alto = fue consistente todos los años.

BTC BEAR + NEAR BEAR + PLATEAU_OB (doble macro):
  IC(4h) = -1.000  N=31  100%↓  ICIR=0.00  -mov=4.30%
  → 31 casos en 5.4 años, ninguno subió. Señal episódica.

BTC BULL + NEAR BULL + PLATEAU_OS (doble macro):
  IC(4h) = +1.000  N=34  100%↑  ICIR=0.00  +mov=4.02%
  → 34 casos en 5.4 años, ninguno bajó.
```

---

## Señal de producción continua

```
BEAR(NEAR S1) + NEUTRAL(RSI 1h):
  IC(4h) = -0.458  N=7299  ICIR=2.09✓  WR=73%↓
  +mov=1.72%  -mov=2.22%

  SL = 2.22% × 1.2 = 2.7%
  TP = 1.72% × 0.8 = 1.4%
  Kelly = 0.73 - (0.27/0.78) = 0.384 → Quarter Kelly
  Capital = $300 × 0.096 = $29 → usar $35 (mínimo operativo)

  Frecuencia: ~3.5 señales/día en régimen BEAR
  ICIR = 2.09 → estable pero menos que SOL (ICIR=4.52)
```

**NEAR vs SOL para scalp SHORT continuo:**
SOL tiene edge más limpio (ICIR 4.52 vs 2.09). Para el motor de scalp, SOL es el par preferido. NEAR válido como complementario.

---

## Comparativa universal SOL vs NEAR

```
Señal                    | IC SOL  | IC NEAR | Veredicto
──────────────────────────────────────────────────────────
BEAR (propio S1)         | -0.357  | -0.346  | ✓ UNIVERSAL
NEUTRAL (propio S1)      | -0.182  | -0.170  | ✓ UNIVERSAL
BULL (propio S1)         | +0.037  | +0.055  | ✓ UNIVERSAL
BULL + PLATEAU_OS        | +1.000  | +1.000  | ✓ UNIVERSAL
BEAR + PLATEAU_OB        | -0.927  | -0.925  | ✓ UNIVERSAL
BTC BULL + PLATEAU_OS    | +0.183  | +0.214  | ✓ UNIVERSAL
BTC BEAR + NEUTRAL RSI   | -0.423  | -0.322  | ≠ SOL-específica
```

**Conclusión:** El framework es símbolo-agnóstico. Los IC del Screen 1 son casi idénticos. Lo que cambia entre símbolos es la volatilidad (mag_win/mag_loss), que ajusta el sizing pero no el edge.

---

## Diferencias NEAR vs SOL — Sizing ajustado por volatilidad

```
Símbolo | mag_loss típico | SL ajustado | Capital (mismo riesgo $1.50)
─────────────────────────────────────────────────────────────────────
SOL     | 1.71-2.16%      | 2.1-2.6%    | $60-75
NEAR    | 2.09-2.52%      | 2.5-3.0%    | $47-55
```

NEAR es más volátil. Para mantener el mismo riesgo absoluto por trade, se usa menos capital. El edge por trade es equivalente, la volatilidad mayor requiere sizing menor.

---

*Script: `scripts/backtesting/pilar2-direccional/ema-bb-compare/ic-matrix-near-lifetime.cjs`*  
*Referencia: `ic-matrix/README.md`*
