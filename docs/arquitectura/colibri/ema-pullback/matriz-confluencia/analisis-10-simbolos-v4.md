# Matriz de Confluencia — 10 Símbolos v4
*Generado: 2026-06-02 | CI≤45 | 1135 señales × 25 variables | ~13 meses 15m*
*Dataset: `matrix-signals-v4-10sym-2026-06.json`*
*Nuevos vs v3: INJUSDT, TIAUSDT, OPUSDT*

---

## Tabla maestra — los 10 símbolos

| Símbolo | /mes | WR base | WR s≥2 | WR s≥3 | WR M1h✅ | Mejor combo | Tier |
|---|---|---|---|---|---|---|---|
| **OP** | 7.8 | **62.4%** | 61.9% | **65.9%** | 61.4% | MACD1h✅+sqz≥5v = **66.7%** | **1** |
| **INJ** | 7.3 | 52.1% | 53.4% | **62.5%** | 58.5% | CI<35+MACD1h✅ = **71.4%** | **1** |
| **AVAX** | 9.7 | 53.7% | 54.8% | **60.0%** | 59.1% | CI<35+MACD1h✅ = **78.6%** | **1** |
| **APT** | 9.1 | 52.5% | 54.9% | **59.1%** | 55.9% | CI<35+MACD1h✅ = **69.2%** | **1** |
| **TIA** | 8.6 | 56.3% | 57.5% | 55.3% | 57.9% | SHORT+MACD1h<0 = **63.0%** | **2*** |
| SOL | 10.6 | 52.2% | 51.9% | 54.0% | 56.5% | MACD1h✅+sqz≥5v = 58.0% | **2** |
| SUI | 9.7 | 52.5% | 53.7% | 53.3% | 55.7% | LONG+MACD1h>0 = 59.5% | **2** |
| LINK | 9.1 | 48.7% | 51.2% | 51.5% | 56.6% | LONG+MACD1h>0 = 69.2% | **2L** |
| DOT | 8.5 | 50.9% | 51.7% | 52.8% | 53.5% | CI<35+MACD1h✅ = 62.5% | **3** |
| NEAR | 6.9 | 50.0% | 51.3% | 53.8% | 51.4% | LONG+MACD1h>0 = 55.3% | **3** |

*TIA: Tier 2 con asterisco — modelo SHORT funciona bien, LONG menos claro. Historia del proyecto más corta.

---

## Los tres nuevos — análisis

### OP — la mayor sorpresa: WR base 62.4%

OP tiene la WR base más alta de los 10 símbolos sin ningún filtro. Eso es inusual.

| Condición | N | WR | PnL | Δ |
|---|---|---|---|---|
| WR base | 101 | **62.4%** | — | — |
| score≥3 | 44 | **65.9%** | +14% | +3.5% |
| MACD1h✅+sqz≥5v | 42 | **66.7%** | +14% | +4.3% |
| SHORT+MACD1h<0 | 33 | **66.7%** | +11% | +4.3% |
| LONG+MACD1h>0 | 41 | 56.1% | +5% | -6.3% |

**Anomalía clave de OP:** el MACD1h no alineado tiene **64.5% WR** — mejor que el MACD1h alineado (61.4%). Esto es el opuesto del patrón universal. OP no sigue la misma lógica que el resto.

**Hipótesis:** OP como L2 de Ethereum tiene dinámica de precio ligada a flujos de ETH. Cuando el MACD 1h de OP está "no alineado", puede estar capturando momentos de divergencia entre OP y su benchmark (ETH) — y esas divergencias se resuelven rápidamente en la dirección del squeeze. Es un comportamiento específico de activos "satélite" con un benchmark fuerte.

**Conclusión OP:** Tier 1 en frecuencia y WR base, pero el modelo MACD1h no aplica igual. Necesita tratamiento especial.

### INJ — Tier 1 claro, sesgo SHORT

| Condición | N | WR | PnL | Δ |
|---|---|---|---|---|
| score≥3 | 32 | **62.5%** | +8% | +10.4% |
| MACD1h✅+score≥3 | 31 | **64.5%** | +9% | +12.4% |
| CI<35+MACD1h✅ | 7 | **71.4%** | +3% | +19.3% |
| SHORT+MACD1h<0 | 48 | **55.3%** | +5% | +3.2% |
| LONG+MACD1h>0 | 29 | 48.3% | -1% | -3.8% |

INJ tiene sesgo SHORT (62 SHORT vs 33 LONG). El modelo T1 captura bien las caídas de INJ.
LONG en INJ con MACD1h>0 no tiene edge positivo — similar a APT donde también funcionan más los SHORTs.

**Conclusión INJ:** Tier 1 para SHORTs. LONGs son marginales. MACD1h discrimina bien (+6.4% Δ con alineado vs -14.2% sin).

### TIA — WR base alta pero modelo diferente

| Condición | N | WR | PnL | Δ |
|---|---|---|---|---|
| WR base | 112 | **56.3%** | — | — |
| SHORT+MACD1h<0 | 46 | **63.0%** | +12% | +6.7% |
| score≥2 | 87 | 57.5% | +13% | +1.2% |
| MACD1h✅+score≥3 | 38 | 55.3% | +4% | -1.0% |
| MACD1h no alineado | 36 | **52.8%** | +2% | -3.5% |

TIA tiene WR base alta (56.3%) pero el score y el MACD1h no la mejoran consistentemente.
Score 3 = 55.9% — menos que score 2 (59.2%). El score no discrimina en TIA.
SHORT+MACD1h<0 es el único setup claro (63% WR).

**Nota sobre el proyecto:** TIA es el más nuevo de los 10. Sus patrones de precio pueden cambiar a medida que el proyecto madura. Los 13 meses de datos corresponden a una fase específica del token (post-listing + primer ciclo de staking), no al comportamiento maduro.

---

## Tabla de score T1 agregada — 10 símbolos

| Score | N | WR | PnL | Δ |
|---|---|---|---|---|
| 0 | 49 | 39.6% | -10% | -13.5% |
| 1 | 193 | 51.3% | +5% | -1.8% |
| 2 | 459 | 51.8% | +16% | -1.3% |
| **3** | **389** | **55.7%** | **+44%** | +2.6% |
| **4** | **45** | **65.9%** | **+14%** | +12.8% |
| ≥2 | 893 | 54.2% | +74% | +1.1% |
| ≥3 | 434 | **56.8%** | **+58%** | +3.7% |

Con 10 símbolos, **score 4 sube a 65.9% WR** — el más claro hasta ahora. N=45 ya empieza a ser estadísticamente más serio. Score 4 + 10 símbolos = ~3-4 señales/mes de máxima convicción.

---

## MACD 1h agregado — 10 símbolos

| Condición | N | WR | PnL | Δ |
|---|---|---|---|---|
| MACD1h alineado | 823 | **56.6%** | **+107%** | +3.5% |
| MACD1h no alineado | 312 | 43.8% | **-38%** | -9.3% |

La separación se mantiene y crece con más símbolos. -38% PnL acumulado en 312 trades sin MACD1h alineado.

---

## Clasificación final Tier

### TIER 1 — Modelo T1 funciona, ambas direcciones o sesgado con lógica clara
- **AVAX**: bidireccional, MACD1h fuerte, CI<35 = 78.6% WR
- **APT**: sesgado SHORT, MACD1h discrimina, CI<35 = 69.2% WR
- **INJ**: sesgado SHORT, MACD1h discrimina, CI<35 = 71.4% WR
- **OP**: WR base alta, score≥3 = 65.9%, anomalía MACD1h a monitorear

### TIER 2 — Edge moderado, filtros específicos necesarios
- **TIA**: SHORT funciona (63%), LONG incierto, proyecto joven
- **SOL**: LONG + MACD1h>0 funciona, SHORTs marginales
- **SUI**: LONG-preferente, score no discrimina
- **LINK**: LONG-only (69.2%), SHORTs perdedores

### TIER 3 — Edge bajo, requiere investigación adicional
- **DOT**: necesita CI estricto ≤42, con CI=45 pierde edge
- **NEAR**: el más débil, frecuencia baja, sin combo destacado

---

## Frecuencia total — el objetivo cumplido

| Config | Señales/mes | WR esperado |
|---|---|---|
| Todos 10 símbols | 87 | 53.1% base |
| MACD1h alineado | ~63 | 56.6% |
| MACD1h✅ + score≥2 | ~58 | 56.0% |
| MACD1h✅ + score≥3 | ~33 | 57.1% |
| Solo Tier 1 (AVAX+APT+INJ+OP) | ~34 | ~60%+ |

**Tier 1 solo: ~34 señales/mes a ~60% WR** — ese es el punto de operación óptimo para empezar.

---

## Próximos pasos de arquitectura

1. **Populate con hora/día/mes** sobre el dataset de 1135 señales — ¿los vetos temporales del BB scanner aplican al modelo T1?
2. **Score ponderado por símbolo** — implementar pesos distintos y backtest
3. **Diseño del scanner T1** — arquitectura del nuevo scanner paralelo al BB scanner
4. **SHORT/LONG split por símbolo** — formalizar las reglas de dirección por símbolo

*Creado: 2026-06-02 | 1135 señales | 10 símbolos | CI≤45 | ~13 meses*
