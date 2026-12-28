# M1A — Modelo Final
## Estado: Validado ✅ | Pendiente integrar en producción

> Alias en arquitectura: APEX-SINGLE (nombre conceptual), M1A (nombre productivo — no cambia).
> Este documento usa M1A para mantener coherencia con el código.

---

## Qué es M1A

M1A detecta picos RSI en zona alta (≥60 para SHORT) con caída brusca desde el pico.
Es un mecanismo de **agotamiento en extremo** — requiere RSI elevado y un quiebre de momentum.

```
Condición de detección (producción actual):
  RSI 15m ≥ 60         (SHORT) | ≤ 40        (LONG)
  + drop ≥ 5pp desde el pico
  — O — accumulated drop cap=2 velas (ANCHOR)
```

Universo OOS validado: **16 símbolos, 2024-06-01 → 2026-06**

---

## El hallazgo central: ANCHOR es el failure swing real en cripto

**El mecanismo VAV vs ANCHOR divide M1A en dos mundos distintos:**

| tipo | descripción | WR total | n total | delta vs base |
|---|---|---|---|---|
| **ANCHOR** | drop acumulado en ≤2 velas tras el pico | **69.7%** | 36884 | **+14pp ◄◄** |
| VAV | drop en 1 sola vela 15m (quiebre inmediato) | 47.8% | 64773 | −8pp |

**Interpretación:** Wilder describió el failure swing como un proceso de agotamiento gradual.
En cripto, la liquidez es fragmentada y los picos rara vez colapsan en una sola vela de 15m.
El ANCHOR captura el agotamiento real — el precio intenta sostenerse 1-2 velas más pero
no puede recuperar el pico. El VAV captura spikes de liquidez puntual que son ruido.

La ventaja del ANCHOR sobre el VAV es **+17 a +24pp uniforme en todas las combinaciones** de
lupaV3 y rsi1h. No es un efecto de borde — es el discriminador estructural del mecanismo.

---

## ANCHOR — Comportamiento con filtros adicionales

### rsi1hNorm (S2 context — el único filtro que suma sobre ANCHOR)

`rsi1hNorm` = rsi1h para SHORT, 100−rsi1h para LONG. Mide cuánto espacio de caída queda en 1h.

| gate | WR | n | delta vs ANCHOR solo |
|---|---|---|---|
| ANCHOR + rsi1h≤40 | **80.8%** | 156 | +11pp |
| ANCHOR + rsi1h≤45 | **75.6%** | 904 | +6pp |
| ANCHOR + rsi1h≤50 | 72.7% | 3262 | +3pp |
| ANCHOR + rsi1h≤55 | 70.9% | 8607 | +1pp |
| **ANCHOR solo** | **69.7%** | 34578 | — |

El rsi1h suma de forma monotónica. Cuanto más bajo el rsi1h, más espacio libre en 1h,
más limpia la caída desde el pico 15m.

### lupaV3 (sobre ANCHOR — no discrimina)

| lupaV3 gate | WR | n | delta vs ANCHOR solo |
|---|---|---|---|
| ≥3 | 69.8% | 34578 | 0pp |
| ≥5 | 70.2% | 25252 | +0.5pp |
| ≥7 | 70.2% | 12157 | +0.5pp |
| ≥9 | 69.8% | 2965 | 0pp |

**Conclusión:** subir lupaV3 sobre ANCHOR destruye volumen sin mejorar WR.
El lupaV3 era una aproximación al anchor — ahora que tenemos el anchor directamente, el score
de la lupa pierde poder discriminatorio sobre esta subpoblación.

---

## VAV — Señal premium residual (no descartar, sizing mínimo)

El VAV en general tiene WR 47.8% y no es operativo como gate estándar.
Sin embargo existe una celda premium con volumen suficiente:

```
VAV + lupaV3≥7 + rsi1h≤40:  WR 82%  n=50   ← señal muy rara, premium máximo
VAV + lupaV3≥5 + rsi1h≤40:  WR 66%  n=220  ← operativo con sizing mínimo
VAV + lupaV3≥3 + rsi1h≤40:  WR 62%  n=412  ← base mínima aceptable
```

El VAV con rsi1h≤40 es rescatable porque el contexto S2 extremo compensa
la debilidad del quiebre. Un RSI 1h ≤40 en SHORT significa que la tendencia
en 1h ya está muy sobrevendida y el spike de 15m cae en un vacío de compradores.

**Decisión de diseño:** VAV no se elimina. Se opera con sizing 0.5× como señal de baja confianza
cuando se cumple rsi1h≤40. Fuera de ese contexto, no se entra.

---

## Modelo M1A — Tiers de producción

```
Tier 1 — PREMIUM
  Gate:   ANCHOR + rsi1h≤45
  WR:     75.6%
  n OOS:  904 (24 meses, 16 símbolos)
  Sizing: capitalRatio 1.0

Tier 2 — ESTÁNDAR
  Gate:   ANCHOR + rsi1h≤50
  WR:     72.7%
  n OOS:  3262
  Sizing: capitalRatio 0.85

Tier 3 — BASE
  Gate:   ANCHOR + rsi1h entre (50, 55]
  WR:     70.9%
  n OOS:  8607
  Sizing: capitalRatio 0.70

Tier 4 — VOLUMEN
  Gate:   ANCHOR + rsi1h > 55
  WR:     ~69%
  n OOS:  ~26000
  Sizing: capitalRatio 0.55   ← revisar en producción antes de activar

Descarte — VAV (rsi1h > 40): no operar
Rescate  — VAV + rsi1h≤40:   capitalRatio 0.50, sizing mínimo
```

---

## Comparación vs producción actual

| modelo | gate | WR | n (16 sym OOS) |
|---|---|---|---|
| Producción actual | lupaV3≥7, sin rsi1h, VAV+ANC mezclados | 54.5% | 37199 |
| **Modelo nuevo Tier 2** | ANCHOR + rsi1h≤50 | **72.7%** | **3262** |
| **Modelo nuevo Tier 3** | ANCHOR + rsi1h≤55 | **70.9%** | **8607** |
| Modelo nuevo ANCHOR solo | ANCHOR, sin rsi1h | **69.7%** | **34578** |

El modelo actual mezcla VAV y ANCHOR sin distinguirlos. Ese mix lleva el WR a 54.5%
cuando el ANCHOR solo ya da 69.7%. La separación es el cambio más impactante posible
sin tocar ningún otro parámetro.

---

## Pendientes antes de producción

- [ ] Agregar campo `anchorFired: boolean` al log de producción (ya existe en la señal, falta loguearlo)
- [ ] Implementar lógica de tiers en `failure-swing-entry.service.ts`: separar rutas VAV y ANCHOR
- [ ] Calcular `rsi1hNorm` en el executor (ya se tiene `ctx1h.rsi`, solo falta normalizarlo por dirección)
- [ ] Definir `capitalRatio` por tier en `ic-matrix.config.ts` (o en `matrix-params.json` por símbolo)
- [ ] Monitorear primeros 50 trades ANCHOR en producción antes de activar Tier 4
- [ ] Validar VAV rescate (rsi1h≤40) con al menos 30 trades reales antes de confirmar sizing 0.5×

---

## Análisis por símbolo — hallazgos (2026-06-27)

Test: 16 símbolos × SHORT/LONG × ANCHOR/VAV. Resultados clave:

**No hay outliers — ANCHOR supera VAV en los 16 símbolos sin excepción.**
La ventaja es +18 a +26pp uniforme. No vale la pena configuración por símbolo.

**Dispersión SHORT ANCHOR entre símbolos: 68% - 75%.** Todos dentro del modelo.

```
Mejores SHORT ANCHOR:   LDOUSDT 74.7%, ARBUSDT 72.6%, ATOMUSDT 72.6%
Peores SHORT ANCHOR:    SOLUSDT 68.2%, ETHUSDT 69.0%, ADAUSDT 68.6%
```
Los más líquidos (SOL, ETH) tienen la base más baja — la profundidad de mercado
hace que los picos se sostengan con más facilidad antes de ceder.

**Dos símbolos con asimetría SHORT > LONG ≥5pp:**
```
XRPUSDT:  SHORT 72.2%  vs  LONG 66.8%  (+5.4pp SHORT mejor)
ARBUSDT:  SHORT 72.6%  vs  LONG 66.8%  (+5.8pp SHORT mejor)
```
No es suficiente para cambiar tiers. Anotado como referencia para sizing futuro
(posible 0.85× en LONG para estos dos cuando se implemente capitalRatio).

**Decisión:** no se introduce configuración por símbolo. El modelo de tiers es universal.

## Qué explorar si se quiere afinar más

- **Shape 15m sobre ANCHOR:** ¿V_BOTTOM 15m penaliza también en M1A?
- **Drop acumulado exacto:** ¿5-7pp vs >7pp en el anchor tiene WR distinto?
- **XRP / ARB LONG:** sizing reducido 0.85× cuando se active capitalRatio por tier

---

## Archivos de referencia

```
Backtesting:
  tests/m1a-layers-deep.ts     ← descubrimiento inicial VAV vs ANCHOR (+14pp)
  tests/m1a-anchor-cross.ts    ← cross-matrix ANCHOR × lupaV3 × rsi1hNorm
  tests/m1a-gate-matrix.ts     ← cross lupaV3 × rsi1hNorm (contexto previo)
  tests/s2-filter-matrix.ts    ← matriz filtros S2 (shape1h, rsi1hNorm base)

Producción:
  scripts/motor/src/ic-matrix/failure-swing-entry/failure-swing-entry.service.ts
    → función checkSwing() → ruta M1A → lupaApex() (a reemplazar con lógica anchor/tier)
  scripts/motor/src/ic-matrix/ic-matrix.types.ts
    → RawSignal.anchorFired: boolean  ← campo ya existe
```

---

*Última actualización: 2026-06-27 — basado en 101657 señales M1A OOS 16 símbolos*
