# Mapa: Nuestros Patrones ↔ Literatura

Conecta los 6 patrones identificados visualmente en AVAX con sus equivalentes en VSA, Wyckoff y patrones japoneses.
Indica qué está implementado hoy y qué agregaría el futuro socket.

---

## Patrón A — "Vela Proporcional + Ruptura de Piso"

**Imágenes**: 1, 5
**Descripción propia**: Vela techo proporcional a las anteriores (ratio 0.8-1.3x), la siguiente roja rompe el low.

### Equivalentes en literatura

| Framework | Nombre | Descripción |
|---|---|---|
| VSA | **No Supply** | Vol bajo en upbar → nadie vende fuerte → distribución pasiva |
| VSA | **Effort vs Result negativo** | Poco esfuerzo (vol normal) + resultado limitado (no hace new high grande) |
| Japonés | **Bearish Engulfing** (variante débil) | La roja que rompe el low cubre el cuerpo de la verde |
| Wyckoff | **Secondary Test** | Re-test del BC con menor volumen — confirma distribución |

### Validación
- La literartura confirma que "volumen proporcional o decreciente en el intento de nuevo high" es señal de debilidad (No Supply)
- El ratio 0.8-1.3x que propusimos NO está en literatura con esos valores exactos — es nuestra hipótesis
- La ruptura del low de la vela techo sí está implícita en Bearish Engulfing

### Implementado hoy
❌ No directamente. Nuestro `bid-withdrawal` captura vol bajo en peak1 pero no el ratio de rango de vela.

### Métrica nueva sugerida
```
rango_ratio = (peak1_high - peak1_low) / promedio_rango_5_anteriores
→ si 0.70 < rango_ratio < 1.40 = "proporcional" (sin spike)
→ si > 1.40 = spike (ver Patrón F)
→ si < 0.70 = vela pequeña = menos confianza
```

---

## Patrón B — "Wick Rejection + BB Touch"

**Imágenes**: 4, 8 (parcial)
**Descripción propia**: Mecha superior larga, toca BB exterior, CLV negativo (cierra en mitad inferior).

### Equivalentes en literatura

| Framework | Nombre | Descripción |
|---|---|---|
| VSA | **Upthrust** | Wide spread + close bajo → trampa de compradores |
| Wyckoff | **UTAD** | False breakout por encima de resistencia + cierra dentro del rango |
| Japonés | **Shooting Star** | Mecha ≥ 2x cuerpo + cierra en tercio inferior |
| Japonés | **Dark Cloud Cover** | Abre por encima del high anterior, cierra en mitad inferior |

### Validación
- ✅ CONFIRMADO: El Upthrust/UTAD es el patrón más documentado para techos
- ✅ Win rate: 65-70% (Wyckoff schematic), 65% para Shooting Star
- ✅ La combinación wick_ratio + BB touch + CLV < -0.40 es la versión más fuerte

### Implementado hoy
⚠️ Parcialmente. `clv-peak-confirm` captura CLV < -0.20 (versión débil del Upthrust).
La versión fuerte (CLV < -0.40 + wick_ratio + BB touch) no está implementada.

### Score diferenciado propuesto
```
Upthrust débil:  CLV < -0.20                                      → score +1
Upthrust medio:  CLV < -0.30 + spread_ratio ≥ 1.2                → score +2
Upthrust fuerte: CLV < -0.40 + spread_ratio ≥ 1.2 + bb_touch     → score +3 (VSA: 4/4)
```

---

## Patrón C — "Cobertura de Vela Verde Grande"

**Imágenes**: 4, 6
**Descripción propia**: Vela roja cubre ≥ 70-80% de la vela verde anterior.

### Equivalentes en literatura

| Framework | Nombre | Descripción |
|---|---|---|
| Japonés | **Bearish Engulfing** | Roja cubre completamente el cuerpo verde |
| Japonés | **Dark Cloud Cover** | Roja cubre >50% pero no engulle completo |
| VSA | **Weakness** | Vol ≥ 1.2x + close bajo → confirma presión vendedora |

### Validación
- ✅ Win rate Bearish Engulfing: 65-75% en condiciones favorables, 72% general
- ✅ Cobertura ≥ 100% cuerpo = Bearish Engulfing clásico (más fuerte)
- ✅ Cobertura 50-100% = Dark Cloud Cover (moderado)
- La literatura distingue cuerpo vs rango total — nuestro ratio sobre rango total es más conservador (incluye mechas)

### Implementado hoy
❌ No. Requiere comparar dos velas consecutivas (peak1 + la siguiente cerrada).

### Refinamiento del criterio
```
cobertura_cuerpo = rojo_body / verde_body
cobertura_rango  = rojo_rango / verde_rango

Engulfing puro:   cobertura_cuerpo ≥ 1.0   → señal fuerte (+3)
Dark Cloud Cover: cobertura_cuerpo 0.5-1.0 → señal media (+1)
Nuestra métrica:  cobertura_rango  ≥ 0.70  → señal media-fuerte (+2)
```

---

## Patrón D — "Vela de Lucha"

**Imágenes**: 6, 7
**Descripción propia**: Rango amplio pero cuerpo pequeño (doji-like), no confirma inmediato.

### Equivalentes en literatura

| Framework | Nombre | Descripción |
|---|---|---|
| Japonés | **Doji en resistencia** | Cuerpo mínimo = indecisión = equilibrio oferta/demanda |
| Japonés | **Spinning Top** | Cuerpo pequeño + mechas largas = lucha sin ganador |
| Japonés | **Evening Star (vela 2)** | La "estrella" del Evening Star es exactamente esta vela |
| VSA | **No Demand** en rebote | Vol bajo en la vela de lucha = compradores exhaustos |
| Wyckoff | **Last Point of Supply (LPSY)** | Último rebote débil antes de la caída grande |

### Validación
- ✅ La "vela de lucha" es la vela 2 del Evening Star (72% win rate)
- ✅ El LPSY en Wyckoff es exactamente este patrón: rebote débil antes de SOW
- ⚠️ Aislada no es señal — requiere confirmación (la vela siguiente)

### Implementado hoy
❌ No. Requiere detección de multi-vela con ratio cuerpo/rango.

### Criterios propuestos
```
es_lucha =
  spread_ratio ≥ 1.2                   (rango más amplio que el promedio)
  AND |body| ≤ rango_total × 0.35      (cuerpo pequeño ≤ 35% del rango)

confirmación =
  vela_siguiente.high ≤ lucha.high × 1.002   (no supera el high de la lucha)
  → SHORT confirmado (Evening Star completo)
```

---

## Patrón E — "Absorción con CLV Engañoso"

**Imágenes**: 2
**Descripción propia**: 2+ velas con vol similar y CLV positivo pero precio no avanza.

### Equivalentes en literatura

| Framework | Nombre | Descripción |
|---|---|---|
| VSA | **Buying Climax (ATAS definition)** | Vol climax + close medio = distribución activa |
| VSA | **Stopping Volume** falso | Parece SV pero el precio no avanza en la siguiente |
| Wyckoff | **Phase B distribution** | Múltiples ST's donde los profesionales van vendiendo |
| Japonés | **Tweezer Top** | Dos velas con el mismo high = resistencia confirmada |

### Validación
- ✅ La contradicción del Buying Climax (MarketCalls vs ATAS) se resuelve aquí:
  - CLV alto + vol climax = Stopping Volume (puede continuar) → NO entrar
  - CLV medio + vol climax = BC real (distribución) → entrar SHORT
- ✅ "No new high" con vol sostenido es señal de absorción en toda la literatura
- El patrón de 2 velas con vol similar y mismo high = "Tweezer Top" japonés (confirmación)

### Implementado hoy
⚠️ Parcialmente. `scDetectedFromClv` usa CLV > 0.50 para `requirePeak2`. No detecta el caso de 2 velas.

### Métrica nueva sugerida
```
absorcion_detectada =
  vol_ratio_v1v2 entre 0.80-1.20       (vol similar en ambas velas)
  AND CLV_v1 entre 0.20-0.70           (close medio — no demasiado alto)
  AND CLV_v2 entre 0.20-0.70
  AND high_v2 ≤ high_v1 × 1.003       (precio no avanza)
→ requirePeak2 = true (señal ambigua, esperar confirmación)
```

---

## Patrón F — "Spike Aislado"

**Imágenes**: 8
**Descripción propia**: Vela verde enorme (>2.5x promedio), BB touch, 4+ velas previas en la misma dirección.

### Equivalentes en literatura

| Framework | Nombre | Score |
|---|---|---|
| VSA | **Buying Climax** (versión extrema) | 4/4 — señal máxima |
| Wyckoff | **Buying Climax (BC)** — Fase A | Inicio de distribución |
| Japonés | **Long White Marubozu** | Cuerpo completo sin mechas — momentum extremo |
| Japonés | **Spike High** | Movimiento en 1 vela de múltiples ATR |

### Validación
- ✅ El BC de Wyckoff (Fase A) es exactamente el Spike — la primera señal de que el alza va a terminar
- ✅ VSA: vol_ratio ≥ 2.0 + spread_ratio ≥ 1.5 = señal de fuerza 4/4
- ✅ En literatura: después de un BC, el precio normalmente vuelve a testear → entrada en el re-test (que es nuestro peak2 del failure swing)
- ⚠️ El spike por sí solo NO es entrada — pueden suceder múltiples BC antes del techo final

### Implementado hoy
⚠️ Parcialmente. `vol-ob-aggressive` detecta vol ≥ 1.5x. El spike extremo (≥ 2.5x) no está diferenciado.

### Métrica nueva sugerida
```
es_spike =
  spread_ratio ≥ 2.0                   (rango ≥ 2x el promedio — extremo)
  AND volume_ratio ≥ 2.0              (vol climax)
  AND bb_touch                         (tocó o superó BB superior)

→ no entrar en la vela del spike
→ marcar como "BC confirmado": el próximo failure swing tiene contexto de BC
→ puede reducir el minPivotDrop requerido (el BC ya fue señal suficiente)
```

---

## Resumen de Implementación

| Patrón | Literatura | Win Rate | Hoy | Próximo paso |
|---|---|---|---|---|
| A — Proporcional | No Supply (VSA) | N/A aislado | ❌ | rango_ratio en peak1 |
| B — Wick+BB | Upthrust (Wyckoff) | 65-70% | ⚠️ CLV < -0.20 | CLV < -0.40 + wick_ratio |
| C — Cobertura | Bearish Engulfing | 65-75% | ❌ | cobertura_cuerpo ≥ 1.0 |
| D — Lucha | Evening Star v2 | 72% (completo) | ❌ | cuerpo/rango ≤ 0.35 |
| E — Absorción | Buying Climax VSA | señal 4/4 | ⚠️ 1 vela | extender a 2 velas |
| F — Spike | BC Wyckoff Fase A | señal 4/4 | ⚠️ vol ≥ 1.5x | spread ≥ 2x + vol ≥ 2x |
