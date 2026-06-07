# Investigación: ¿Se puede bajar el umbral M1 de 60/40?

**Fecha:** 2026-06-07
**Resultado:** Umbral 60/40 confirmado. No se modifica producción.

---

## Contexto y motivación

El motor IC Matrix usa threshold 60/40 en la detección M1 (Failure Swing de Wilder).
La pregunta surgió de observar señales reales donde RSI llegó a ~56-58 con estructura
de agotamiento visible pero el sistema no entró.

La hipótesis era: *el 60/40 es solo un proxy del agotamiento — quizás con características
nativas del RSI podemos detectar agotamiento real a 55-59.*

---

## Qué se investigó

### Fase 1 — Sweep de umbral puro
Archivo: `scripts/backtesting/pilar2-direccional/ema-bb-compare/ic-matrix-m1-threshold-sweep.cjs`

Probamos RSI thresholds [60, 57, 55, 53] × score Lupa mínimo [sin filtro, ≥4, ≥5, ≥7].

**Hallazgo clave:** bajar el threshold no suma señales con score≥4 porque Lupa v1
requiere RSI≥65 para puntuar en el eje de altura. Un pico a 58 siempre score=0 en ese eje,
nunca alcanza ≥4. Los dos sistemas (M1 threshold y Lupa score) no se comunicaban.

### Fase 2 — Exhaustion Quality Sweep
Archivo: `scripts/backtesting-matrix/tests/ic-matrix-exhaustion-m1-55.ts`

Con el framework TypeScript completo, probamos si características nativas del RSI
permiten discriminar agotamiento real en la zona 55-59:

| Experimento | Variable | Hipótesis | Resultado |
|---|---|---|---|
| Exp A | RSI Velocity (rsiSlope3 + rsiDwellBars) | Subida rápida + reversión brusca = exhaustion | ✗ max +4pp con N=33 (insignificante) |
| Exp B | RSI Divergence (rsiDivGap, Cardwell) | Precio new high + RSI bajo = agotamiento confirmado | ✗ WR cae 3pp con divergencia vs sin ella |
| Exp C | Volume Ratio (volRatioM1) — control | — | ✗ Plano entre 66-69% en todos los buckets |
| Exp D | A+B combinados | — | ✗ Nada supera 71% con N≥30 |

---

## Números clave (OOS 2024-06-01 → 2026-06-07, 10 símbolos)

```
Baseline RSI ≥60 (C0+FG):      WR=69.5%  N=21796
Zona     RSI 55-59 (C0+FG):    WR=68.6%  N=8612    ← brecha solo 0.9pp

Exp A: slope≥2 + dwell≤2       WR=70.8%  N=931     ← +2pp, no significativo
Exp B: con divergencia          WR=65.4%  N=870     ← PEOR que sin filtro
Exp C: vol>1.8×avg              WR=66.1%  N=304     ← erático, sin patrón
```

---

## Conclusiones

**1. El umbral 60/40 es correcto — no como proxy imperfecto sino como umbral real.**
La zona 55-59 tiene WR casi idéntico al baseline (68.6% vs 69.5%), pero ninguna
característica del RSI la eleva a niveles competitivos con muestra suficiente.

**2. No hay variable que "rompa el portal" entre 40 y 60.**
Velocity, divergencia y volumen fueron probados sistemáticamente y ninguno discrimina
agotamiento real en esa zona. El mercado cripto, en la zona 55-59, produce señales
que no tienen patrón estadístico claro independientemente del perfil del pico.

**3. La divergencia de Cardwell no aplica en esta zona.**
Cuando el RSI llega a 58 con precio en nuevo máximo, eso no es agotamiento — es
momentum aún fuerte que simplemente no llegó al extremo. La divergencia aquí
correlaciona con pérdidas porque el movimiento todavía tiene fuerza.

**4. El volumen sigue siendo errático.**
Confirmado como control: plano entre 66-69% en todos los buckets. La decisión
anterior de no usar volumen como señal en cripto está validada con datos frescos.

**5. Nota técnica para el futuro:** `rsiDwellBars` y `failureSwingPhase` usan
threshold=60 internamente en el feature-extractor. No pueden medir correctamente
en la zona 55-59 sin modificar el framework. Si en el futuro se quisiera re-investigar
esta zona, habría que parametrizar esos cálculos.

---

## Qué NO se cambió en producción

- `ic-matrix.service.ts` — sin cambios
- `failure-swing-entry.service.ts` — threshold 60/40 intacto
- `ic-matrix-lupa.service.ts` — sin cambios
- `matrix-params.json` — sin cambios

---

## Referencia literaria

**Wilder (1978):** el Failure Swing mide agotamiento, no nivel absoluto.
→ *Validado en datos: el nivel sí importa. Por debajo de 60, el RSI no señala agotamiento
con consistencia estadística suficiente en el universo cripto testado.*

**Weis (2013):** el volumen es el voto del mercado.
→ *Validado en datos: el volumen en cripto es errático como señal de entrada M1.
La decisión original de usar RSI como proxy fue correcta.*

**Feynman:** "No importa cuán hermosa sea tu teoría — si no concuerda con el experimento, está mal."
→ *Tres hipótesis bien fundamentadas en literatura no sobrevivieron el OOS.*
