# ADAUSDT — Perfil de Comportamiento

> Capital inicial de referencia: $1,763.70
> Backtesting: agosto 2022 → abril 2026 (44 meses)
> Última actualización: abril 2026 (v2 — LONG descartado, parámetros SHORT refinados)

---

## Resultados por modelo

| Modelo | Capital final | vs Neutral | Detalles |
|---|---|---|---|
| Neutral puro | $844K | — | Baseline |
| LONG solo (V3) | $1.444M | +$600K (+71%) | 4 LONGs ejecutados — **descartado** |
| SHORT solo V3b (óptimo) | $2.421M | +$1.577M (+187%) | 9 SHORTs ejecutados |
| Integrado V1 (con LONG) | $3.322M | +$2.478M (+293%) | 4 LONGs + 9 SHORTs |
| **Integrado V3a** ⭐ | **$4.969M** | **+$4.125M (+488%)** | **exit SHORT +3%, sin LONG** |

**Modelo actual validado para ADA: NEUTRAL + SHORT solamente, exit BTC 7d +3%.**
El LONG se descartó: $41K neto en 4 trades — ADA no captura los bull runs con suficiente amplitud.
El exit SHORT a +3% (vs +5% en V1) mejora notablemente gracias al hold mínimo de 7 días que
protege los primeros días y deja que la caída madure antes de evaluar la salida.

→ Script V3 filtros SHORT: `scripts/backtesting/pilar1-integrado/experiments/pilar1-integrado-v3-filtros-short-2026-04.cjs`

---

## Perfil de comportamiento

**Volatilidad:** media-baja comparado con SOL. ADA es más lenta tanto para subir como para bajar.

**En bull runs:** ADA responde más lento que SOL. Genera ganancias LONG menores ($1.444M vs $4.936M de SOL).
La diferencia no es solo el precio absoluto — ADA captura menor porcentaje del movimiento alcista.

**En bear markets:** ADA cae más gradual y sostenido. No recupera tan rápido como SOL cuando BTC rebota.
Implicación para SHORT: el modelo puede aguantar la posición más tiempo antes de que ADA recupere.

---

## Parámetros óptimos SHORT — ADA

**Señal de entrada:** BTC mensual cierra < -8% (último día del mes)
**Filtro de entrada:** ninguno — igual que SOL

**Hold mínimo:** 42 candles 4h (7 días) — **diferente a SOL**

**Por qué con hold para ADA:** ADA cae más gradual y el rebote de BTC no la arrastra tan rápido.
Esperar 7 días antes de salir por BTC 7d captura más de la caída y mejora el resultado final.
Sin hold (V3a): $1.763M. Con hold (V3b): $2.421M — diferencia de +$658K con los mismos 9 SHORTs.

**Salida:**
- BTC 7d > **+3%** → salir (DESPUÉS de hold mínimo 7 días) ← **actualizado de +5% a +3% en V3a**
- Trail 20% desde mínimo (activo desde día 7)
- Stop emergencia: pérdida > 30% del capital (no afectado por hold — siempre activo)

**Por qué +3% y no +5%:** el hold mínimo de 7 días protege las entradas — el exit a +3% no puede
disparar pronto. Después del hold, cuando BTC 7d ya rebotó +3%, ADA todavía está capturando
la caída (mueve más lento). Salir en +3% captura más del movimiento que esperar +5%, cuando
ADA ya recuperó parte de la caída.

---

## SHORTs ejecutados en V3b (histórico)

| Entrada | Salida | Días | Motivo salida | Resultado |
|---|---|---|---|---|
| 2022-08-01 | 2022-08-11 | 10 | BTC 7d rebote | pequeña pérdida |
| 2022-11-01 | 2022-11-05 | 4 | Stop emergencia | -$929 |
| 2023-08-01 | 2023-08-29 | 28 | BTC 7d rebote | +$1.7K |
| 2024-04-01 | 2024-04-08 | 8 | BTC 7d rebote | +$7.4K |
| 2024-08-01 | 2024-08-08 | 7 | Trail 20% | +$13.8K |
| 2025-02-01 | 2025-03-02 | 29 | Trail 20% | +$130K |
| 2025-11-01 | 2025-11-27 | 27 | BTC 7d rebote | +$675K |
| 2026-01-01 | 2026-01-05 | 5 | Stop emergencia | -$627K |
| 2026-02-01 | 2026-02-13 | 12 | BTC 7d rebote | +$1.01M |

**Diferencia clave vs SOL en Nov 2022 (FTX crash):**
- SOL V3a (sin hold): sale en día 0 porque BTC 7d era +6.3% → +$29
- ADA V3b (hold 7d): aguanta 4 días → BTC sube fuerte → stop emergencia → -$929
- La diferencia es pequeña en monto absoluto (inicio del backtest, capital pequeño)
- Patrón: ADA se beneficia de aguantar más, EXCEPTO cuando el rebote es muy agresivo (FTX fue crash+rebote violento)

---

## LONG — descartado definitivamente ✅

Evaluado y cerrado. ADA LONG genera $41K neto en 4 trades (2 ganadores). El bull run 2023-2024
casi no se refleja en ADA comparado con SOL (+$1.4M) o AVAX.

Se evaluaron también ETH y AVAX como alternativas para LONG (ver ETHUSDT.md, AVAXUSDT.md).
Ninguno justifica reemplazar a ADA o agregarse al portfolio para la fase alcista.

**Conclusión final: ADA = NEUTRAL + SHORT solamente.**

---

## Notas del modelo integrado — observaciones clave

- ADA SHORT usa hold 7d — diferente a SOL (sin hold). Ya implementado en integrado V1.
- El stop emergencia siempre activo independientemente del hold.
- **LONG descartado** — $41K neto total, no aporta valor. ADA opera solo NEUTRAL + SHORT.
- Falso positivo Ene 2026: con V3a (exit +3%) se mantiene como stop emergencia igual que V1
  porque el stop es por precio (+10% = -30% capital), no por BTC 7d. La pérdida es proporcional
  al capital del momento.
- El exit SHORT a +3% mejora el resultado de $3.32M → $4.97M (+50%) gracias al hold 7d
  que hace que el umbral más bajo funcione mejor después del período de maduración.
