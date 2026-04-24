# SOLUSDT — Perfil de Comportamiento

> Capital inicial de referencia: $1,765
> Backtesting: agosto 2022 → abril 2026 (44 meses)
> Última actualización: abril 2026 (v2 — parámetros SHORT refinados)

---

## Resultados por modelo

| Modelo | Capital final | vs Neutral | Detalles |
|---|---|---|---|
| Neutral puro | $1.579M | — | Baseline |
| LONG solo (V3) | $5.582M | +$4.003M (+253%) | 5 LONGs ejecutados |
| SHORT solo V3a (óptimo) | $6.131M | +$4.553M (+288%) | 9 SHORTs ejecutados |
| **Integrado V1** | **$24.959M** | **+$23.380M (+1481%)** | **5 LONGs + 9 SHORTs** |
| **Integrado V3b** ⭐ | **$29.006M** | **+$27.427M (+1737%)** | **exit SHORT +4%** |

**Integrado V3b es el modelo actual validado para SOL.**
El resultado integrado es multiplicativo: el compounding base crece con cada LONG y SHORT,
por lo que los trades finales operan sobre un capital mucho mayor.

→ Script V1: `scripts/backtesting/pilar1-integrado/consolidated/pilar1-integrado-v1-2026-04.cjs`
→ Script V3 filtros SHORT: `scripts/backtesting/pilar1-integrado/experiments/pilar1-integrado-v3-filtros-short-2026-04.cjs`

---

## Perfil de comportamiento

**Volatilidad:** alta. SOL amplifica los movimientos de BTC, tanto en subidas como en bajadas.

**En bull runs:** SOL captura mejor los movimientos alcistas que ADA.
LONG V3 genera $4.936M vs $1.444M de ADA — diferencia de 3.4x con el mismo capital inicial.

**En bear markets:** SOL se recupera rápido. Cuando BTC rebota, SOL sube fuerte casi al mismo tiempo.
Implicación para SHORT: el modelo debe poder salir rápido cuando BTC 7d recupera.

---

## Parámetros óptimos SHORT — SOL

**Señal de entrada:** BTC mensual cierra < -8% (último día del mes)
**Filtro de entrada:** ninguno — entrar sin importar BTC 7d al momento de entrada

**Por qué sin filtro:** cuando el filtro requería BTC 7d < 0%, bloqueaba todas las señales importantes
(2022 entero, abr 2024, ago 2024). En bear markets, los meses terminan con pequeño rebote
que pone BTC 7d en positivo aunque la tendencia sea bajista.

**Hold mínimo:** ninguno (0 días)

**Por qué sin hold:** SOL se recupera rápido junto con BTC. Si BTC 7d >+5%, SOL ya subió
y el SHORT está perdiendo. Salir rápido es lo correcto para SOL.

**Salida:**
- BTC 7d > **+4%** → salir (sin hold mínimo) ← **actualizado de +5% a +4% en V3b**
- Trail 20% desde mínimo (activo desde día 7)
- Stop emergencia: pérdida > 30% del capital (con 3x leverage = precio +10% sobre entrada)

**Por qué +4% y no +5%:** con umbral +5%, el falso positivo de Jan 2026 salía en día 4 con -$4.05M.
Con +4%, sale en día 3 ahorrando $751K. Además el compounding posterior (Feb 2026) trabaja
sobre capital más alto → ganancia neta de +$4M vs V1 en el período completo.

---

## SHORTs ejecutados en V3a (histórico)

| Entrada | Salida | Días | Caída | PNL | Motivo salida |
|---|---|---|---|---|---|
| 2022-08-01 | 2022-08-11 | 10 | -10.8% | -$110 | BTC 7d rebote (día 10) |
| 2022-11-01 | 2022-11-01 | 0 | -0.4% | +$29 | BTC 7d ya +6.3% — salida inmediata |
| 2023-08-01 | 2023-08-29 | 28 | -14.6% | +$3K | BTC 7d rebote |
| 2024-04-01 | 2024-04-08 | 8 | -14.3% | +$13K | BTC 7d rebote |
| 2024-08-01 | 2024-08-08 | 7 | -31.1% | +$25K | Trail 20% |
| 2025-02-01 | 2025-03-02 | 29 | -44.7% | +$234K | Trail 20% |
| 2025-11-01 | 2025-11-27 | 27 | -33.1% | +$1.21M | BTC 7d rebote |
| **2026-01-01** | **2026-01-05** | **4** | **0%** | **-$995K** | **FALSO POSITIVO — stop emergencia** |
| 2026-02-01 | 2026-02-13 | 12 | -27.1% | +$1.93M | BTC 7d rebote |

**Nota sobre 2022:** la señal de agosto (-13.9% mensual) y la de noviembre (-16.3%, FTX) dispararon,
pero el mercado rebotó inmediatamente. Los SHORTs se abrieron y cerraron en días con pérdida mínima.
El modelo no captura el crash real de 2022 — entra en el rebote, no en la caída.

**Falso positivo de enero 2026:** diciembre 2025 tuvo BTC -10.2%, señal disparó el 1/1/2026.
BTC rebotó desde el primer día. Stop emergencia a los 4-5 días con -$995K (≈10% del capital
en ese momento). Patrón idéntico al Oct 2024 del LONG — señal de fin de mes → reversión inmediata.

---

## LONGs ejecutados — V3 (histórico)

| Entrada | Salida | PNL |
|---|---|---|
| 2023-11-01 $38.43 | 2024-03-06 $68.64 | grande |
| 2024-03-07 $132.07 | 2024-04-13 $181.94 | grande |
| 2024-10-01 $156.76 | 2024-10-07 $145.07 | falso positivo (crash intradiario) |

→ Detalle completo: `docs/estrategias/pilar1-transicion-long.md`

---

## Notas del modelo integrado — observaciones clave

- **LONG y SHORT no se solapan** — solo un modo activo a la vez. LONG tiene prioridad si ambas señales coinciden.
- **Falso positivo Ene 2026:** con V1 costaba -$4.05M. Con V3b (exit +4%) se reduce a -$3.30M.
  La limitación estructural persiste — la señal mensual puede disparar en el último día y revertir.
  La mitigación vía delay (V2) fue evaluada y descartada: los delays destruían más valor en trades ganadores
  que el que ahorraban en el falso positivo.
- **AVAX evaluado y descartado:** integrado V1 AVAX = $3.19M. LONG aporta solo $30K neto (2 stops emergencia).
  No justifica operarlo en paralelo a SOL.
- **ETH evaluado y descartado:** LONG 1.22x neutral — no captura bull runs con suficiente amplitud.
