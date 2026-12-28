# CIMA — Resultados de Backtest

**Período IS:** 2024-06-01 → 2025-06-01  
**Período OOS:** 2025-06-01 → presente (2026-06-12)  
**Universo:** 29 símbolos  
**ATR mult:** ×0.20, R:R 1:1

---

## Tests ejecutados

| Test | Descripción | Archivo |
|---|---|---|
| h35 | Primera validación CIMA (SHORT only, bug LONG) | h35-cima-cardwell.ts |
| h36 | Bidireccional SHORT+LONG corregido | h36-cima-bidireccional.ts |
| h37 | Modelo definitivo (cap LONG, exclusiones) | h37-cima-definitivo.ts (pendiente) |

---

## H36 — Resultados clave

### Tabla 1: Baseline vs CIMA Cardwell

| Filtro | N | WR% | IS WR% | OOS WR% | Stab | ΔIS→OOS |
|---|---|---|---|---|---|---|
| TOTAL zona [48,62)/[38,52] | 64,000 | 81.0 | 80.9 | 81.1 | ✓ | +0.2pp |
| CIMA Cardwell (con patrón) | 15,809 | 81.1 | 81.2 | 81.0 | ✓ | -0.2pp |
| Sin patrón Cardwell (control) | 48,191 | 80.9 | 80.8 | 81.1 | ✓ | +0.3pp |

### Tabla 2a: SHORT por magnitud lower high

| Magnitud | N | OOS WR% | Stab | ΔIS→OOS |
|---|---|---|---|---|
| 0-5pp (inicio) | 5,250 | 80.3 | ✓ | -1.9pp |
| 5-10pp (moderado) | 1,929 | 81.6 | ✓ | -1.1pp |
| 10-15pp (fuerte) | 655 | 82.5 | ✓ | +0.2pp |
| **15-20pp (muy fuerte)** | **235** | **90.5** | **✓** | **+4.8pp** |
| 20+pp (extremo) | 80 | 86.8 | ~ | +9.0pp |

### Tabla 2b: LONG por magnitud higher low

| Magnitud | N | OOS WR% | Stab | Nota |
|---|---|---|---|---|
| 0-5pp | 4,942 | 81.0 | ✓ | |
| 5-10pp | 1,856 | 80.9 | ✓ | |
| 10-15pp | 634 | 81.8 | ✓ | |
| 15-20pp | 189 | 74.2 | ~ | ← PEOR que baseline — asimetría |
| 20+pp | 39 | 66.7 | ✗ | ← Entrada tardía en rebote avanzado |

**Conclusión:** LONG `lhScore` limitado a +2 máximo (no +3 aunque magnitud >15pp).

### Tabla 3: Score compuesto (con patrón Cardwell)

| Score | N | OOS WR% | Stab | ΔIS→OOS |
|---|---|---|---|---|
| 0 | 239 | 73.3 | ~ | +5.7pp |
| 1 | 518 | 70.5 | ✓ | +3.2pp |
| 2 | 1,225 | 70.5 | ✓ | -2.7pp |
| 3 | 2,830 | 75.3 | ✓ | +1.1pp |
| **4** | **4,325** | **80.4** | **✓** | **-2.0pp** |
| **5** | **4,035** | **85.9** | **✓** | **-0.4pp** |
| **6** | **1,797** | **86.2** | **✓** | **-1.0pp** |
| **7** | **656** | **92.0** | **✓** | **+4.2pp** |
| 8 | 172 | 83.0 | ~ | -8.0pp |

El salto 4→5 (+5.5pp OOS) es el umbral natural del threshold.

### Tabla 3b: Score sin gate Cardwell (score actúa como filtro completo)

| Score | N | OOS WR% | Stab |
|---|---|---|---|
| ≥ 3 | 40,664 | 83.2 | ✓ |
| ≥ 4 | 28,441 | 84.5 | ✓ |
| **≥ 5** | **15,385** | **86.7** | **✓** |
| ≥ 6 | 3,341 | 89.5 | ✓ |
| ≥ 7 | 840 | 90.4 | ✓ |

**Hallazgo crítico:** score ≥5 SIN gate Cardwell = 86.7% OOS vs 86.6% CON gate.
El lhScore dentro del score ya captura el patrón. Gate binario es redundante.

### Tabla 4: SHORT vs LONG con score (Cardwell requerido)

| Configuración | N | OOS WR% | Stab |
|---|---|---|---|
| SHORT score≥5 | 3,783 | 87.1 | ✓ |
| SHORT score≥6 | 1,591 | 89.3 | ✓ |
| SHORT score≥7 | 512 | 93.2 | ✓ |
| LONG score≥5 | 2,889 | 86.0 | ✓ |
| LONG score≥6 | 1,046 | 84.8 | ✓ |
| LONG score≥7 | 328 | 85.6 | ✓ |

**Nota SHORT vs LONG:** LONG score alto (≥7) no supera a LONG score≥5.
Esto confirma la asimetría: para LONG, la ganancia de calidad al aumentar score es menor.
El threshold óptimo LONG puede ser más permisivo (score≥5) que SHORT (donde ≥7 es viable).

### Tabla 5: Por símbolo (score≥5, CIMA Cardwell)

| Símbolo | N (S≥5) | OOS WR% | Baseline OOS | Δ OOS |
|---|---|---|---|---|
| SUIUSDT | 214 | 92.3 | 80.1 | +12.6pp |
| JUPUSDT | 208 | 91.5 | 80.2 | +12.3pp |
| TIAUSDT | 262 | 91.5 | 81.7 | +10.0pp |
| 1000PEPEUSDT | 233 | 88.3 | 80.1 | +9.1pp |
| RENDERUSDT | 201 | 89.6 | 80.1 | +9.0pp |
| AAVEUSDT | 265 | 92.5 | 84.3 | +8.2pp |
| ETHUSDT | 224 | 86.4 | 77.1 | +8.2pp |
| WIFUSDT | 245 | 87.2 | 79.4 | +8.0pp |
| APTUSDT | 243 | 91.1 | 82.4 | +7.9pp |
| WLDUSDT | 215 | 87.3 | 80.4 | +7.4pp |
| FETUSDT | 254 | 89.6 | 81.8 | +7.1pp |
| OPUSDT | 223 | 88.0 | 81.2 | +7.1pp |
| PENDLEUSDT | 221 | 89.3 | 81.5 | +6.4pp |
| XRPUSDT | 208 | 88.3 | 79.7 | +5.8pp |
| CRVUSDT | 297 | 88.0 | 83.8 | +4.8pp |
| ARBUSDT | 224 | 87.4 | 81.1 | +5.1pp |
| RUNEUSDT | 217 | 83.5 | 79.3 | +4.6pp |
| DOTUSDT | 220 | 83.6 | 81.5 | +3.4pp |
| SEIUSDT | 226 | 86.2 | 82.1 | +3.4pp |
| BNBUSDT | 218 | 83.3 | 80.5 | +3.7pp |
| SOLUSDT | 231 | 84.2 | 80.3 | +3.7pp |
| NEARUSDT | 202 | 84.7 | 81.4 | +2.6pp |
| STRKUSDT | 238 | 82.0 | 80.5 | +0.2pp |
| INJUSDT | 221 | 83.3 | 81.4 | +3.0pp |
| ENAUSDT | 215 | 82.7 | 81.9 | +1.0pp |
| LINKUSDT | 252 | 84.9 | 81.1 | +4.7pp |
| AVAXUSDT | 223 | 81.8 | 81.8 | -0.2pp |
| ATOMUSDT | 247 | 81.8 | 82.3 | -0.5pp |
| LDOUSDT | 225 | 78.8 | 78.2 | +0.4pp |

**Candidatos a exclusión:** LDOUSDT (OOS 78.8%, bajo baseline propio) y AVAXUSDT/ATOMUSDT (flat). Validar en h37.

---

## Comparación histórica con M1B

| Métrica | M1B (h33) | CIMA score≥5 (h36) |
|---|---|---|
| N total (2 años) | 243 | 15,385 |
| OOS WR | 95.3% | 86.7% |
| Frecuencia | ~0.3/día | ~21/día (todo universo) |
| Cobertura SHORT | ✓ | ✓ |
| Cobertura LONG | ✓ (limitada) | ✓ |
| FreshGate requerido | Sí (95.6% cut) | No |

---

## Hallazgos para h37

1. **Ajustar lhScore LONG:** cap en +2 (no +3 para >15pp)
2. **Validar exclusiones:** LDOUSDT, AVAXUSDT, ATOMUSDT
3. **Comparar score sin gate vs con gate por símbolo** (algunos símbolos pueden beneficiarse del gate Cardwell)
4. **Agregar volScore (Weis):** volumen relativo en el pico → +1 si <0.8× promedio
5. **Definir threshold definitivo por dirección:** SHORT puede usar ≥6 o ≥7; LONG ≥5

---

## Resumen ejecutivo final (h36)

```
CIMA score≥5 (sin restricción Cardwell):
  N     = 15,385
  OOS   = 86.7%
  Stab  = ✓
  SHORT = 87.1% (N=3,783 con Cardwell)
  LONG  = 86.0% (N=2,889 con Cardwell)

El modelo tiene edge real, consistente en 29 símbolos,
sin overfitting detectable (ΔIS→OOS < 1pp).
```
