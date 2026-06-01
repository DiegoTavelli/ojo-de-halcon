# EMA Pullback — Lógica de Detección de Señal

> Creado: 2026-06-01
> Actualizado: 2026-06-01 — post-backtest + validación TradingView
> Estado: **parámetros calibrados con datos reales**

---

## Parámetros calibrados (post-backtest 90 días)

| Parámetro | Valor original (diseño) | Valor calibrado (backtest) | Por qué cambió |
|---|---|---|---|
| CI threshold | 40 | **42** | CI<42: WR 63.3% vs CI<40: WR 57.4% |
| EMA tolerancia | 0.3% | **0.8%** | 0.3% generaba 2 señales en 90d, 0.8% genera 79 |
| RSI SHORT zona | [50, 60] | **[48, 65]** | Zona más ancha mejora frecuencia sin perder WR |
| RSI LONG zona | [40, 50] | **[35, 52]** | Simétrico |
| Vol ratio | 0.80 | **0.85** | 0.85 captura más señales válidas |
| Velas mínimas | 5 | 5 | Sin cambio — correcto |

---

## Condiciones de señal SHORT (simétrico para LONG)

### Condición 1 — Tendencia confirmada (OBLIGATORIA)

```
CI(14) < 42          ← threshold calibrado con datos reales
slope EMA 20 < 0     ← (ema20 - ema20[3]) / ema20[3] < -0.0001
velas consecutivas bajo EMA ≥ 5
```

**En PineScript:**
```pine
_tr_sum   = math.sum(ta.tr(true), 14)   // ta.tr NO ta.atr — evita CI negativo
_ci_range = ta.highest(high,14) - ta.lowest(low,14)
ci14      = math.max(0, math.min(100, 100 * math.log10(_tr_sum/_ci_range) / math.log10(14)))
bars_below = ta.barssince(close > ema20)
trend_down = ci14 < 42 and slope_down and bars_below >= 5
```

**Bug corregido:** `ta.atr(1)` aplica suavizado Wilder → puede dar CI negativo.
Usar `ta.tr(true)` (True Range puro) garantiza CI siempre en [0, 100].

---

### Condición 2 — Pullback activo al EMA (OBLIGATORIA)

```
|precio - EMA20| / EMA20 ≤ 0.8%    ← calibrado, antes 0.3% (muy estricto)
precio cierre < EMA20               ← no cruzó sostenidamente
```

La banda de ±0.8% alrededor del EMA es visible en TradingView como dos líneas
punteadas. La señal solo dispara cuando el precio está dentro de esa banda.

---

### Condición 3 — RSI en zona de pullback (OBLIGATORIA)

```
RSI 15m ∈ [48, 65] para SHORT
RSI 15m ∈ [35, 52] para LONG
```

En downtrend, el RSI sube hasta 48-65 durante el pullback al EMA.
Si RSI > 65: posible reversión → no entrar.
Si RSI < 48: pullback no llegó a zona de evaluación → esperar.

**Observación visual (TradingView May-Jun 2026):**
Los trades ganadores tenían RSI entre 48-55 al momento de la señal.
Los perdedores tendían a RSI más alto (60-65) — más cerca del límite.

---

### Condición 4 — Volumen declinante (SCORE)

```
vol_promedio(últimas 3 velas) < vol_SMA20 × 0.85   → score 4 (señal principal)
vol_promedio(últimas 3 velas) >= vol_SMA20 × 0.85  → score 3 (señal secundaria)
```

El volumen bajo en el pullback = compradores sin convicción = el retroceso se agota.
No es un veto sino un discriminador de calidad. Score 4 = señal preferida.

---

## Score de señal

```
3 condiciones base cumplen:    score = 3  (◇ señal secundaria)
+ Vol declinante:              score = 4  (● señal principal)
```

El score va al motor vía `/colibri/signal`. El filtro per-símbolo evalúa si aprueba.

---

## Problema de compatibilidad con filtros productivos — mechaPct

**Problema identificado en backtest:**
Los filtros productivos (`sol.filter.ts`, `avax.filter.ts`, etc.) interpretan `mechaPct`
como el tamaño de la mecha en un toque de banda BB. Calibrado para BB signals donde
mechaPct puede llegar a 40-80%.

En señales EMA, mechaPct se calculaba como `|bbPct| × 100` → valores 15-41%.
El filtro lo leía como "mecha moderada o spike" → penalizaba el score → rechazaba señales válidas.

**Fix validado:** pasar `distEma × 100` como mechaPct.
En zona válida del EMA (≤0.8%), mechaPct siempre < 0.8% → filtro lo lee como "mecha limpia" → +3 score.

**Resultado:** pass rate pasó de 21.6% a 45.6% con este fix solo.

---

## Hipótesis en investigación — confluencia BB + EMA

> Estado: observación visual, backtest pendiente
> Ver: `../signals/README.md` para contexto completo

La señal EMA más fuerte ocurre cuando el EMA 20 y la banda interna del BB Dual
coinciden en precio. En ese punto el precio tiene dos niveles de resistencia/soporte:
el nivel dinámico de tendencia (EMA) y el nivel estadístico (BB).

**Candidato para v2:** agregar `bb_pct >= 0.5` como condición de score bonus (no veto).
Solo codificar después de validar visualmente en ≥ 5 casos consistentes.

---

## Casos donde NO generar señal

```
NO: CI >= 42 (mercado lateral → usar BB scanner)
NO: velas bajo EMA < 5 (tendencia no confirmada)
NO: precio fuera de banda ±0.8% del EMA
NO: RSI > 65 (SHORT) o RSI < 35 (LONG) — posible reversión
NO: precio cruzó EMA en barra actual hacia el lado incorrecto
```

---

*Creado: 2026-06-01*
*Actualizado: 2026-06-01 — parámetros calibrados con backtest real 90d*
