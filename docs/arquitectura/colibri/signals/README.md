# Señales de entrada — mecanismos y combinaciones

> Investigado: 2026-06-01
> Actualizado: 2026-06-01 (post-backtest + validación TradingView)
> Estado: **BB Dual en producción | EMA Pullback validado en backtest | combinación en investigación**

---

## Sistema actual en producción

```
BB scanner (colibri-scanner.cjs)
  → toca banda extrema 15m
  → POST /colibri/signal
  → RSI Pattern Filter (M1/M2/M3)
  → FormingCandleWorker
  → entrada
```

**Limitación conocida y confirmada:**
El BB scanner es inherentemente counter-trend. En mercados en tendencia, el precio nunca
llega al extremo opuesto → 0 señales durante los mejores movimientos.

*Confirmado visualmente en SOL 15m May-Jun 2026: caídas de $96→$79, el BB no detectó
ninguna entrada SHORT durante el movimiento, solo al rebote cuando ya era tarde.*

---

## Scanner EMA Pullback — estado actual

> Documentación completa: `../ema-pullback/README.md`
> Resultados de backtest: `../ema-pullback/backtest-plan.md`
> Certezas y dudas: `../ema-pullback/certezas-dudas.md`
> PineScript v1 (base estable): `../../../../docs/pinescript-code/ema-scanner/ema-pullback-scanner-v1.pine`

**Resultados del backtest (90 días, CI<42, 7 símbolos):**

| Setup | Señales detectadas | Pass filtro prod. | WR | PnL |
|---|---|---|---|---|
| Sin filtro (sweep CI) | 375 (CI<50) / 79 (CI<42) | — | 63.3% (CI<42) | — |
| Con filtros productivos | 97 detectadas / 21 aprobadas | 21.6% | 61.9% | +5% |
| Fix mechaPct + dir sweep | 41 aprobadas | 45.6% | 63.4% | +14% |
| Ambos fixes + dirección | 31 aprobadas | 41.3% | 71.0% | +16% |

**Hallazgo crítico — CI threshold:**
```
CI<38 → WR 60.0%  (25 señales — muestra pequeña)
CI<40 → WR 57.4%  (47 señales — productivo actual)
CI<42 → WR 63.3%  ← óptimo en WR (79 señales)
CI<45 → WR 58.6%  ← óptimo en PnL total (157 señales)
CI<48 → WR 51.5%  (borde sin edge real)
CI<50 → WR 50.4%  (moneda al aire)
```

**El threshold CI correcto es 42**, no 40. El jump de 40→42 agrega 32 señales
manteniendo WR superior. Calibrado con datos reales, no convención literaria.

**Mejores símbolos con filtros productivos:**
- AVAX: WR 80% (5 trades) — par estrella, SHORT 75% + LONG 100%
- DOT: WR 100% (3 trades) — muestra pequeña pero consistente
- LINK LONG: WR 75% — solo LONG (SHORT 25% destruye el resultado)
- SOL: frecuencia muy baja con filtros productivos, poco viable

**Peores símbolos:**
- SUI: 0 trades aprobados por filtros productivos
- APT y NEAR: 1 trade cada uno — muestra insuficiente

---

## Problema de compatibilidad — mechaPct

**Bug identificado y confirmado:** los filtros productivos usan `mechaPct` calibrado
para señales BB (donde mechaPct = tamaño de la mecha en el toque de banda).
En señales EMA, mechaPct era calculado como `bbPct × 100` → valores 15-41%
que el filtro interpreta como "mecha moderada" o "spike" → rechaza.

**Fix validado en backtest:**
Pasar `distEma × 100` (siempre < 0.8% en zona válida) como mechaPct
→ el filtro lo lee como "mecha limpia" → +3 puntos de score → pass rate 21% → 45%.

**Estado:** fix aplicado en sim v2. Pendiente aplicar en scanner productivo cuando
se active el EMA scanner en producción.

---

## Combinación BB Dual + EMA — hipótesis en investigación

> Estado: observación visual en TradingView, backtest pendiente
> PineScript: v1 estable como base, v2 experimental cuando se valide visualmente

**Observación central (validada en 7 sesiones SOL 15m, Mayo-Junio 2026):**

Los dos scanners son complementarios por diseño — cada uno activo cuando el otro es ciego:

```
Régimen lateral  (CI > 42): BB scanner activo → señales counter-trend en extremos
Régimen trending (CI < 42): EMA scanner activo → señales con tendencia en pullbacks
```

**La confluencia máxima detectada visualmente:**

```
SHORT de mayor calidad:
  EMA roja (downtrend CI<42 confirmado)
  + precio pullback al EMA desde abajo
  + bb_pct >= 0.5 (precio en mitad superior del BB = pullback llegó a resistencia BB)
  + RSI 48-65

LONG de mayor calidad:
  EMA verde (uptrend CI<42 confirmado)
  + precio pullback al EMA desde arriba
  + bb_pct <= -0.5 (precio en mitad inferior del BB = pullback llegó a soporte BB)
  + RSI 35-52
```

Cuando el EMA y la banda interna del BB coinciden en precio → confluencia doble →
señal de máxima convicción. Observado empíricamente en May 26 LONG ($84→$87) y
May 29 SHORT ($82.5→$80) como los dos mejores trades del período analizado.

**Puntos por validar antes de codificar:**
1. ¿Cuántos de los SL_HIT del EMA scanner habrían sido filtrados si bb_pct < 0.5?
2. ¿La confluencia EMA + bb_pct reduce frecuencia a < 1 señal/día por símbolo?
3. ¿El filtro es necesario o ya está implícito en la zona EMA ±0.8%?

**Metodología de validación:** pasar imágenes TradingView con v1 activo → identificar
señales que dispararon con/sin confluencia BB → cuantificar si bb_pct separa buenos de malos.

---

## Indicadores en TradingView

| Archivo | Estado | Descripción |
|---|---|---|
| `ema-scanner/ema-pullback-scanner-v1.pine` | ✅ Base estable | EMA + señales + fondos + labels |
| `ema-pullback-scanner-v2.pine` | ⬜ Pendiente | Agregar bb_pct como condición cuando se valide |

**Convención de versionado:**
- v1, v2, v3... cada versión aprobada es inmutable
- Experimentación en vX-experimental antes de promover

---

## Señales alternativas — pendientes de evaluación

> Listadas originalmente, estado actualizado:

| Indicador | Prioridad original | Estado actual |
|---|---|---|
| Choppiness Index | MEDIA | ✅ Implementado — threshold 42 validado |
| TTM Squeeze (BB+KC) | ALTA | ⬜ Pendiente — no evaluado aún |
| VWAP Deviation | ALTA | ⬜ Pendiente — requiere decisión de anchor |

---

*Creado: 2026-06-01*
*Actualizado: 2026-06-01 — post-backtest EMA + observación visual combinación BB+EMA*
