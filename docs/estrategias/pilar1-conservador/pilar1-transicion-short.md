# Pilar 1 Transición SHORT — Modelo en Validación

> Estado: en construcción — backtest V3 completo, modelo integrado pendiente
> Última actualización: abril 2026

---

## Concepto

Extensión bajista del modelo Pilar 1 Direccional.
Cuando el mercado entra en tendencia bajista confirmada, el grid neutral se cierra
y se abre una posición SHORT para capturar la caída.

Simétrico al modelo LONG, pero con señal e inversión opuesta.

---

## Señal de entrada (bear)

```
BTC mensual cierra < -8%
```

- Se evalúa al cierre del mes (primera vela del mes siguiente)
- No requiere shifts del grid previos (a diferencia de V1)
- No requiere filtro BTC 7d negativo al entrar (a diferencia de V2)
- Ambas condiciones que parecían proteger generaban más bloqueos que beneficios

**Por qué sin filtro de entrada:**
En bear markets, los meses terminan con pequeño rebote de fin de mes. El filtro `BTC 7d < 0%`
bloqueó las 4 señales más claras del historial (2022 entero, abr 2024, ago 2024).
Sin filtro, las entradas ejecutan y salen rápido si BTC 7d ya es positivo — pérdida mínima.

---

## Parámetros de la posición SHORT

| Parámetro | Valor |
|---|---|
| Leverage | 3x (igual que el grid) |
| Tipo | SHORT MARKET al cierre del grid |
| Capital | 100% del capital disponible |

---

## Salida

Tres mecanismos de salida, el primero que se active cierra la posición:

1. **BTC 7d > +5%** — BTC rebotó, tendencia bajista terminó (salida primaria)
2. **Trail 20% desde mínimo** — captura la reversión si el precio ya cayó mucho (activo desde día 7)
3. **Stop emergencia** — pérdida > 30% del capital con 3x leverage = precio +10% sobre entrada

Al salir: grid se reabre centrado en el precio de salida, rango 40%.

---

## Parámetros por símbolo

| Símbolo | Hold mínimo | Razón |
|---|---|---|
| SOLUSDT | 0 días | SOL recupera rápido con BTC — salir sin esperar |
| ADAUSDT | 7 días | ADA cae más gradual — aguantar da más ganancia |

El hold mínimo aplica solo a la salida por BTC 7d. Stop emergencia y trail siempre activos.

→ Ver detalle por símbolo: `docs/simbolos/SOLUSDT.md` y `docs/simbolos/ADAUSDT.md`

---

## Resultados backtest (ago 2022 → abr 2026)

### SHORT aislado (sin LONG)

| Símbolo | Capital inicial | Neutral | SHORT V3 óptimo | vs Neutral |
|---|---|---|---|---|
| SOLUSDT | $1,765 | $1.579M | $6.131M (V3a) | +$4.553M (+288%) |
| ADAUSDT | $1,764 | $844K | $2.421M (V3b) | +$1.577M (+187%) |
| **Combinado** | **$3,529** | **$2.423M** | **$8.552M** | **+$6.130M (+253%)** |

### Modelo integrado (NEUTRAL + LONG + SHORT)

| Símbolo | Capital inicial | Neutral | Integrado V1 | vs Neutral |
|---|---|---|---|---|
| SOLUSDT | $1,765 | $1.579M | **$24.952M** | +$23.373M (+1480%) |
| ADAUSDT | $1,764 | $844K | **$3.320M** | +$2.475M (+293%) |
| **Combinado** | **$3,529** | **$2.423M** | **$28.272M** | **+$25.849M (+1067%)** |

El resultado integrado es multiplicativo — el compounding corre sobre la base que generan los LONGs
y SHORTs anteriores. No es una suma de modelos aislados.

→ Script: `scripts/backtesting/pilar1-integrado/consolidated/pilar1-integrado-v1-2026-04.cjs`

---

## Limitaciones conocidas

**2022 no se captura bien:** la señal dispara (FTX crash -16.3% mensual en nov 2022) pero el
SHORT se abre cuando BTC ya rebotó. Resultado: posición pequeña con pérdida o ganancia mínima.
El modelo no captura el crash en sí — solo los períodos sostenidos post-crash.

**Falso positivo de inicio de año:** dic 2025 fue malo para BTC → señal dispara el 1/1/2026.
Pero enero 2026 revierte inmediatamente. Patrón idéntico al Oct 2024 del LONG.
Es una limitación estructural de la señal mensual — no hay forma de diferenciarlo
sin look-ahead. El stop emergencia limita la pérdida a ~10% del capital en ese momento.

---

## Scripts

```
# Experimentos (exploración de variantes)
scripts/backtesting/pilar1-short/experiments/pilar1-transicion-short-v1-2026-04.cjs  ← V1 con shifts
scripts/backtesting/pilar1-short/experiments/pilar1-transicion-short-v2-2026-04.cjs  ← V2 señal directa BTC
scripts/backtesting/pilar1-short/experiments/pilar1-transicion-short-v3-2026-04.cjs  ← V3 sin filtro entrada (validado)

# Uso
node pilar1-transicion-short-v3-2026-04.cjs --symbol=SOLUSDT --capital=1765
node pilar1-transicion-short-v3-2026-04.cjs --symbol=ADAUSDT --capital=1763.70
```

---

## Próximo paso: modelo integrado

El modelo final combinará los tres modos en una sola máquina de estados:

```
NEUTRAL → LONG    si BTC mensual >+8% + 1 shift ↑ (ver pilar1-transicion-long.md)
NEUTRAL → SHORT   si BTC mensual <-8%
LONG/SHORT → NEUTRAL  en señal de salida correspondiente
```

Solo puede estar en un modo a la vez. Si hay señal LONG y SHORT simultánea (no debería ocurrir
con estas condiciones), LONG tiene prioridad.

→ Script integrado V1: `scripts/backtesting/pilar1-integrado/consolidated/pilar1-integrado-v1-2026-04.cjs`
→ Próximos pasos: mitigar falso positivo enero 2026 | validar LONG por símbolo | modelo integrado V2
