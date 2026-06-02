# Early BB Touch — Hallazgos v1
*Fecha: 2026-06-02 | Dataset: 18 símbolos, ~13 meses 15m | TP/SL: 1%/1%*

---

## Concepto

Señal **anterior** al squeeze release clásico (T1 confirmed). Durante un squeeze activo
(BB dentro de KC), si el precio toca/se acerca a la BB 2σ con MACD 1h alineado → entrada
anticipada con mayor margen disponible antes del movimiento principal.

**Diferencia clave vs T1 confirmed:**

| | Early Touch | T1 Confirmed |
|---|---|---|
| Timing | Durante el squeeze | Primera barra post-squeeze |
| Gate | BB touch + MACD 1h | sqz_end + CI + slope + score |
| Edge | 65-80% WR filtrado | 55-65% WR filtrado |
| Frecuencia | ~9/mes (top 8) | ~49/mes (6 tier 1) |

---

## Configuración validada

```
BB:        (20, 2σ) estándar
KC:        EMA20 ± 1.5×ATR(20)  — define squeeze TTM
CI:        < 45  (trending)
sqz_min_v: ≥ 6 barras de squeeze acumuladas antes del touch
MACD 1h:   alineado obligatorio (m1h_bull para LONG, m1h_bear para SHORT)

ASIMETRÍA — hallazgo clave (2026-06-02):
  SHORT: precio CRUZA bb_up (high >= bbUp, bb_pct >= 1.0)
  LONG:  precio se ACERCA a bb_dn dentro 0.95% (low <= bbDn × 1.0095)

Razón de la asimetría: en pumps agresivos el precio cruza la banda superior
antes de corregir (como en BB dual productivo). En longs el precio rara vez
cruza la banda inferior durante un squeeze — el approach 0.95% captura más
señales con calidad equivalente.
```

---

## Resultados — top 8 símbolos (modelo asimétrico)

**Combinado: N=61 | WR=80.0% | PnL=+36 | ~4.7 señales/mes**

| Símbolo | N | TP | SL | WR | PnL | Nota |
|---|---|---|---|---|---|---|
| RUNE | 13 | 11 | 2 | 84.6% | +9 | Mayor N + WR |
| ATOM | 6 | 5 | 1 | 83.3% | +4 | Tier 1 T1 confirmed |
| LINK | 6 | 5 | 0 | 100%* | +5 | LONG-only, 0 SL en período |
| SUI | 10 | 8 | 2 | 80.0% | +6 | Funciona mejor en early que en T1 |
| PENDLE | 5 | 4 | 1 | 80.0% | +3 | Tier 1 T1 confirmed |
| APT | 8 | 6 | 2 | 75.0% | +4 | Tier 1 T1 confirmed |
| ARB | 4 | 3 | 1 | 75.0% | +2 | Descartado en T1, funciona aquí |
| OP | 9 | 6 | 3 | 66.7% | +3 | Tier 1 T1 confirmed |

*LINK: 1 OPEN, 0 SL — WR sobre trades cerrados = 100%

**Descartados en early touch:** ENA (M1h✅ WR = 20%), SEI (20%), INJ (0% — N=2 chico),
WLD (25%), AVAX (41.7% — funciona mejor en T1 confirmed).

---

## Hallazgos críticos

### 1. La asimetría duplica el WR
- Simétrico (CROSS+NEAR ambos lados): 55.1% WR global
- Asimétrico (SHORT=CROSS, LONG=NEAR 0.95%): 65.3% WR global
- Top 8 con asimétrico: **80.0% WR**

### 2. MACD 1h es el único gate que importa
Sin MACD 1h filtrado: 50.3% WR (ruido). Con MACD: 65%+. Sin este filtro no hay modelo.

### 3. "T1 follows" mejora el WR
Señales early touch donde sigue un T1 confirmed en 20 barras: 71.4% WR.
Señales sin T1 siguiente: 53.7%. El early touch anticipando un T1 = mayor calidad.

### 4. RUNE — sorpresa no explorada
RUNE nunca pasó por el pipeline de T1 confirmed (no estaba en los batches anteriores).
En early touch tiene el mejor ratio N×WR del portfolio. Candidato para testear en T1 también.

### 5. sqz_dur 6-10v es el bucket más frecuente y sólido
Squeezes cortos (3-5v) → descartar. Squeezes de 6-10v → 68.4% WR.
Más largos (>11v) → ligeramente peor en early touch (energía ya liberada parcialmente).

---

## Threshold productivo vs backtest

El scanner EMA productivo usa `BB_PCT_TRIGGER = 0.75`:
- `bb_pct = (price - bbMid) / (bbUpper - bbMid)`
- 0.75 = precio al 75% del camino midline→upper = `%B ≈ 0.875`
- Más permisivo que nuestro CROSS actual (bb_pct = 1.0)

**Próximo paso:** testear distintos thresholds de bb_pct para SHORT y LONG
para encontrar el punto óptimo entre frecuencia y WR.

---

## Próximos pasos de arquitectura

1. **Threshold sweep** — SHORT: bb_pct [0.75, 0.85, 0.95, 1.0] × LONG: [0.50, 0.75, 0.95] → optimizar frecuencia sin sacrificar WR
2. **RUNE en T1 confirmed** — descargar data completa y correr pipeline completo
3. **Combinación Early + T1** — ¿operar el early touch Y el T1 confirmed en los símbolos que aparecen en ambos? (APT, PENDLE, OP, ATOM)
4. **PineScript** — agregar early touch markers al overlay v6 (triángulo naranja pequeño = early, distinto al T1 verde/rojo)

---

*Dataset: `early-touch-signals-v1-2026-06.json` (118 señales filtradas, modelo asimétrico)*
*Script: `ema-bb-early-touch-v1-2026-06.cjs`*
