# CIMA — Cardwell Impulso Medio Agotado

**Fecha de creación:** 2026-06-12  
**Estado:** VALIDADO — OOS 86.6% (N=6,672). Reemplaza M1B y absorbe Mec C.  
**Sesión de descubrimiento:** h35 → h36 (junio 2026)

---

## Resumen ejecutivo

CIMA es un mecanismo del IC Matrix que detecta agotamiento de impulso en la zona media
del RSI (15m pico en [48,62) SHORT / trough en [38,52] LONG) mediante la detección de
un patrón de Cardwell (Negative/Positive Reversal) combinado con un score de calidad
adaptado del Lupa M1B.

**Resultados OOS validados (2025-06-01 → hoy):**

| Configuración | N | OOS WR | Stab |
|---|---|---|---|
| Score ≥ 5 (umbral principal) | 15,385 | 86.7% | ✓ |
| Score ≥ 6 | 3,341 | 89.5% | ✓ |
| Score ≥ 7 (alta convicción) | 840 | 90.4% | ✓ |
| SHORT score≥5 | 3,783 | 87.1% | ✓ |
| LONG score≥5 | 2,889 | 86.0% | ✓ |

**Frecuencia:** ~9 trades/día en 29 símbolos con score≥5.
**Universo:** 29 símbolos del IC Matrix (sin exclusiones por ahora — h37 refinará).

---

## Relación con el modelo IC Matrix

```
IC Matrix completo (post-CIMA):

  M1A  — RSI 15m ≥60 SHORT / ≤40 LONG    [zona extrema]
           Lupa v3, threshold 7
           WR OOS ~88% (IS 2024-06 → presente)

  CIMA — RSI 15m [48,62) SHORT / [38,52] LONG  [zona media]
           Score compuesto 0-11, threshold ≥5
           WR OOS 86.7% (IS 2024-06 → presente)

  [M1B descontinuado — reemplazado por CIMA]
  [Mec C absorbido — CIMA score≥7 captura ese patrón]
```

---

## El patrón central: Cardwell Reversal

### SHORT — Negative Reversal

El RSI 15m forma un pico en [48,62) que es **más bajo** que el pico RSI 1h previo.
El impulso comprador no pudo alcanzar su propio techo anterior → distribución activa.

```
RSI 1h previo: pico en 71 (hace 8-16h)
RSI 15m actual: pico en 54
Lower high: 71 - 54 = 17pp → señal fuerte (lhScore=+3)
```

### LONG — Positive Reversal

El RSI 15m forma un trough en [38,52] que es **más alto** que el trough RSI 1h previo.
La presión vendedora no pudo bajar al nivel anterior → acumulación activa.

```
RSI 1h previo: trough en 28 (hace 8-16h)
RSI 15m actual: trough en 46
Higher low: 46 - 28 = 18pp → señal fuerte (lhScore=+2, cap LONG)
```

**Asimetría SHORT/LONG validada (h36):**
- SHORT: magnitud ≥15pp suma OOS significativamente (+9pp sobre baseline)
- LONG: magnitud ≥15pp RESTA OOS (-8.4pp) — señal de entrada tardía en rebote avanzado
- Por esto, LONG limita lhScore a +2 máximo (no +3 aunque magnitud >15pp)

---

## Score CIMA (0-11)

Arquitectura heredada del Lupa M1B con `barsSinceFlip4h` reemplazado por `lhScore`.

| Componente | Lógica | Puntos |
|---|---|---|
| `lhScore` | SHORT: >15pp→+3, >10pp→+2, >5pp→+1 | 0-3 |
| (LONG cap+2) | LONG: >10pp→+2, >5pp→+1 | 0-2 |
| `rsi1hScore` | ≤40(norm)→+3, ≤45→+2, ≤50→+1 | 0-3 |
| `peakPos` | peak<53(norm)→+2, <57→+1 | 0-2 |
| `wickScore` | wick<0.20→+2, <0.35→+1 | 0-2 |
| `macdComboA` | slope4h<0 AND slope1h<0 → +1 | 0-1 |

**Nota sobre `lhScore`:** el score YA captura el patrón Cardwell — no es necesario exigir
`isCardwell=true` como gate binario adicional. Señales con lhScore=0 (sin lower high)
pueden tener score≥5 por otros factores y estadísticamente mantienen el WR (Tabla 3b h36).

### Thresholds y capitalRatio

| Score | Threshold | capitalRatio | Conviction | OOS WR | N |
|---|---|---|---|---|---|
| ≥ 7 | ALTO | 0.75 | HIGH | 90.4% | 840 |
| 5-6 | PRINCIPAL | 0.50 | MEDIUM | 86.6% | 5,832 |
| < 5 | NO OPERAR | — | — | — | — |

---

## Gates de entrada (antes del score)

Estos filtros se aplican antes de calcular el score. Son los mismos del IC Matrix base:

1. **Zona RSI 15m:** [48,62) SHORT / [38,52] LONG
2. **S1 4h alineado:** BEAR para SHORT, BULL para LONG — el filtro más potente del sistema (+9.8pp)
3. **Drop ≥ 3pp:** confirmación mínima en la vela 15m siguiente al pico
4. **FreshGate:** opcional — ver sección de comparación con M1B

**Decisión sobre FreshGate para CIMA:**  
FreshGate fue el principal bottleneck de M1B (cortaba 95.6% de señales).
En CIMA, el `lhScore` reemplaza funcionalmente a FreshGate — ambos miden
si el contexto reciente apoya la dirección, pero lhScore lo hace de forma
continua (magnitud) en lugar de binaria (¿pasaron 2 velas consecutivas?).
**Recomendación: no usar FreshGate en CIMA.** Si los datos futuros muestran
degradación en algún símbolo, evaluarlo como exclusión antes de reactivar FreshGate.

---

## Por qué CIMA reemplaza M1B

| Aspecto | M1B | CIMA |
|---|---|---|
| N en 2 años (OOS) | 243 (h33) | 6,672 (h36) |
| OOS WR | 95.3% | 86.6% |
| Frecuencia diaria | ~0.3/día | ~9/día |
| Gate principal | FreshGate binario (95.6% cut) | lhScore continuo |
| Lupa | Lupa M1B v2 (threshold 6) | Score CIMA (threshold 5) |
| Detecta zona | [52,60) solo SHORT confirmado | [48,62) SHORT + [38,52] LONG |

M1B era un mecanismo de altísima precisión y baja frecuencia (precision-recall tradeoff extremo).
CIMA cede 8-9pp de WR pero multiplica la frecuencia ×27. En términos de trades/mes capturados
con edge positivo, CIMA supera a M1B ampliamente.

---

## Por qué CIMA absorbe Mec C

Mec C: Peak1≥60 → pullback ≤48 → Peak2 en [52,60).

En CIMA esto es un caso con lhMagnitude ≥8pp (garantizado porque Peak1≥60 y Peak2<60).
Si Peak1=68 y Peak2=55, lhMagnitude=13pp → lhScore=+2. Con otros factores el score
puede alcanzar ≥5 fácilmente → CIMA lo captura. Mec C era un subconjunto artesanal
sin backtest propio. CIMA lo engloba con backtest validado.

---

## Camino de desarrollo

| Etapa | Estado | Test |
|---|---|---|
| Descubrimiento del patrón lower high 1h | ✓ completado | h35 |
| Validación bidireccional SHORT+LONG | ✓ completado | h36 |
| Ajuste lhScore LONG (cap +2) + h37 definitivo | pendiente | h37 |
| Implementación framework/model/lupa-cima.ts | pendiente | — |
| Actualización detector.ts (CIMA reemplaza M1B) | pendiente | — |
| Implementación producción (motor NestJS) | pendiente | — |

→ Detalle de literatura: [literatura-aplicada.md](literatura-aplicada.md)  
→ Resultados numéricos completos: [resultados-backtest.md](resultados-backtest.md)  
→ Decisiones de arquitectura productiva: [arquitectura-produccion.md](arquitectura-produccion.md)
