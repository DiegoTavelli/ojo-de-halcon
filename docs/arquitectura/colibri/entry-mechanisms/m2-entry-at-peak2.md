# M2 — Entrada en Peak2 con Worker como CONFIRMED

> Propuesta de mejora — 2026-06-01
> Motivación: CONFIRMED llega tarde para scalping. El Worker puede ser el CONFIRMED.

---

## El problema actual

El flujo M2 en producción:

```
PEAK2_FOUND
    │
    └─ effectiveRequireConfirmed = true (4h_bullish o pullback profundo)
         │
         └─ esperar CONFIRMED (RSI ≤ pivot − 2pts)
                │
                └─ PASS → Worker → Ejecutar
```

**El timing real en el caso NEAR SHORT (2026-06-01):**
```
peak1 = 62.7   pivot = 51.3   peak2 = 59.6   target = ≤49.3
rsi_now al detectar peak2 = 58.8
Puntos que faltan para CONFIRMED = 9.5 pts
```

Para una posición SHORT con TP=1% y SL=1%, cuando el RSI finalmente baja esos 9.5 pts:
- El precio ya recorrió la mayor parte del movimiento corto
- El SL (por encima del precio de peak2) quedó lejos del entry
- El recorrido restante al TP se redujo

**El worker se activa después del pivote roto — cuando la distancia al TP ya es menor.**

---

## La raíz del problema

`effectiveRequireConfirmed` fue diseñado para entornos donde la confirmación estructural
RSI es el filtro más confiable disponible. Pero en Colibrí, el Worker de vela en formación
hace exactamente ese trabajo a nivel de price action:

```
Worker confirma en peak2 = OB < 0.65 + CLV < -0.10 + vol declinando + body bajista
→ esto ES la confirmación de que el rebote falló
→ el RSI no necesita romper el pivot para que lo sepamos
```

El CONFIRMED de RSI y el Worker de peak2 responden a la misma pregunta:
**"¿El mercado rechazó el rebote en peak2?"**

El Worker lo responde más rápido y con datos de price action frescos.

---

## La propuesta

**Cambio de diseño: activar el Worker en PEAK2_FOUND y usar sus confirmaciones como el CONFIRMED.**

```
ANTES:
PEAK2_FOUND → esperar RSI ≤ pivot−2 → Worker → ejecutar

PROPUESTA:
PEAK2_FOUND + peak2Quality ≥ umbral → Worker en vela de peak2 → ejecutar
                                        (si worker falla → seguir esperando CONFIRMED clásico)
```

El Worker en el peak2 mide exactamente si el rebote está fallando:
- `OB < 0.65` → más asks que bids (vendedores en el libro)
- `CLV < -0.10` → la vela cierra en la mitad baja del rango (sellers ganaron la vela)
- `volDecline = true` → menos volumen que la vela anterior (no hay compradores frescos)
- `bodyBias = bajista` → cierre bajo el open de la vela de peak2

Si 2/4 snapshots en minutos 5-10 confirman → ejecutar. Es más informativo que esperar a
que el RSI cruce un nivel calculado hace 10 velas.

---

## Condiciones de activación de la propuesta

Para entrar en PEAK2_FOUND (sin esperar CONFIRMED):

```
1. PEAK2_FOUND confirmado
2. peak2Quality.score ≥ 2 (No Demand o Distribución confirmada, no solo divergencia RSI)
3. lowerHighMargin ≥ 3pts (peak2 está ≥3pts por debajo de peak1 — divergencia real)
4. pullbackDepth < 12pts (el pullback fue superficial → distribución, no corrección)
5. Worker en vela de peak2: ≥2/4 snapshots con score ≥2 en minutos 5-10
```

Si alguna condición falla → mantener el flujo CONFIRMED clásico como fallback.

---

## Condiciones donde CONFIRMED sigue siendo obligatorio

```
A. peak2Quality.score < 1 (el lower high no mostró señal VSA real)
B. pullbackDepth ≥ 12pts (pullback profundo → posible corrección, no distribución)
C. 4h BULLISH + peak2Quality.score < 2 (Gate F actual — mantener)
D. lowerHighMargin < 3pts (peak2 casi igual que peak1 — divergencia marginal)
```

Estos casos son exactamente donde el Worker de peak2 no es suficiente y se necesita
la confirmación estructural adicional del CONFIRMED.

---

## Lo que M1 hace bien y M2 puede aprender

M1 entra en PULLBACK_FOUND con:
1. **Fresh candle evaluator** → validación de price action en la vela trigger
2. **Sin worker** (entry directa porque peak1 ya confirmó distribución fuerte)

M2 tiene el mismo concepto pero en el peak2:
1. **Peak2Quality evaluator** → ya existe, evalúa No Demand / Distribución en el lower high
2. **Worker en peak2** → es el fresh candle evaluator pero con 4 snapshots (80s) de confirmación

La mejora no es nueva arquitectura — es conectar piezas que ya existen:
`peak2Quality.score → workerMinConfirmations` ya existe vía `swingConfidence`.
El gap es que `effectiveRequireConfirmed = true` bloquea el worker antes de que corra.

---

## Relación con el Evidence Bundle y Confidence Score

El confidence score (`calculateConfidence()`) ya ajusta `workerMinConfirmations` en función
de la calidad del peak1 + pivot + peak2. Con peak2 disponible, el score puede llegar a 10:

```
peak1Quality(3) + pivotDepth(2) + lowerHighMargin(2) + obFlip(2) + volumeDivergence(1) = 10
```

Con score ≥ 7 → `workerMinConfirmations = 1`. Con score 4-6 → `workerMinConfirmations = 2`.

La propuesta completa este flujo: en lugar de bloquear el worker con `effectiveRequireConfirmed`,
dejar que el confidence score determine cuánta confirmación del Worker es suficiente.

```
Confidence alto (score ≥ 7) → Worker activa con umbral mínimo (1/4) en PEAK2_FOUND
Confidence medio (score 4-6) → Worker activa con umbral estándar (2/4) en PEAK2_FOUND
Confidence bajo (score < 4) → requiere CONFIRMED clásico (actual)
```

---

## Qué trackear para calibrar

Una vez implementado, registrar en cada M2 trade:

| Campo | Por qué |
|---|---|
| `peak2_to_confirmed_pts` | Cuántos pts entre peak2 y el CONFIRMED que hubiera disparado |
| `peak2_worker_score` | Puntuación del worker en la vela de peak2 |
| `pivot_crossed_50` | Si el pivot cruzó por debajo de 50 (corrección real vs distribución) |
| `lowerHighMargin` | Diferencia peak1-peak2 en RSI |
| `result` | TP/SL/timeout |

Con 20+ trades M2: correlacionar `peak2_worker_score` con `result`.
Si worker score ≥ 2 en peak2 tiene WR similar a CONFIRMED clásico → propuesta validada.
Si WR baja → el CONFIRMED sigue siendo necesario y el worker no es suficiente.

---

## Certezas y dudas

### Certezas
- **El Worker mide price action en tiempo real** — OB+CLV+vol en la vela de peak2 responde
  directamente a "¿está fallando el rebote?". Esto es evidencia directa.
- **El timing de CONFIRMED es tarde para scalping** — 9.5pts de RSI para NEAR = movimiento
  de precio ya ejecutado. El R:R se deteriora con cada punto de espera.
- **Peak2Quality ya evalúa la calidad del lower high** — si score ≥ 2, hay evidencia VSA
  de No Demand o Distribución en el retest. No necesitamos el RSI para confirmarlo.

### Dudas a validar con literatura
- **¿El Worker de peak2 equivale realmente al CONFIRMED de Wilder?**
  Wilder define el failure swing confirmado cuando el RSI rompe el pivot. El Worker mide
  price action intra-vela. ¿Son equivalentes como señal de entrada? No encontramos un
  estudio directo que compare ambas confirmaciones.
- **¿Un pullbackDepth < 12pts es el umbral correcto para "distribución superficial"?**
  Los 12pts están basados en el caso SUI (16pts = corrección) pero sin validación estadística.
  Puede ser 10, puede ser 14. Necesita datos reales.
- **¿lowerHighMargin ≥ 3pts es suficiente divergencia RSI?**
  En el caso NEAR (peak1=62.7, peak2=59.6): 3.1pts de margen es marginal. ¿Existe evidencia
  de que divergencias pequeñas tienen peor WR que divergencias grandes?

---

## Impacto en el flujo actual

Los cambios son localizados en `rsi-pattern.filter.ts`:

```
Condición actual:
  phaseConfirmedWithGap incluye:
    (swing.phase === 'PEAK2_FOUND' && !effectiveRequireConfirmed)

Propuesta (agregar):
    || (swing.phase === 'PEAK2_FOUND'
        && effectiveRequireConfirmed
        && peak2Quality.score >= 2
        && lowerHighMargin >= 3.0
        && pullbackDepth < PULLBACK_CONFIRMED_THRESHOLD  // 12pts
        && swingConfidence.score >= 4)                    // confidence mínimo
```

El Worker recibe `snapshotConfirmScore` según el confidence, igual que hoy.
El CONFIRMED clásico queda como fallback si el Worker expira sin confirmar.

**Zero cambios a lógica de SL/TP/Guard** — solo el gate de activación del Worker.

---

*Propuesta: 2026-06-01*
*Basada en: análisis NEAR SHORT + docs m1-m3-pivot-validation.md + failure-swing-evidence.md*
*Ver también: `rsi-failure-swing-gaps.md` | `README.md` | `failure-swing-evidence.md`*
