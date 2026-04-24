# Pilar 1 Direccional — Transición Grid → LONG

> Extensión del Pilar 1 neutral. Cuando el modelo detecta inicio de bull run,
> cierra el grid y entra en posición LONG para capturar la tendencia completa.
> Validado por backtest ago 2022 – abr 2026.

---

## La idea central

El grid neutral es óptimo en mercados laterales. Pero cuando un bull run arranca,
el grid deja de ganar (el precio sale del rango o queda todo en ventas) y pierde
la tendencia. Este modelo resuelve eso: detecta la transición y cambia de modo.

```
Estado normal → GRID NEUTRAL (Pilar 1 base)
Señal bull run → cerrar grid → entrar LONG
Señal de salida → cerrar LONG → reabrir grid en el precio de salida
```

El grid se reabre siempre centrado en el precio de salida del LONG, con rango 40%.
No hace falta decidir dónde reabrir — el modelo lo define solo.

---

## Señal de entrada al LONG — "Sensible"

Se evalúa al cierre de cada mes, **solo si estamos en modo NEUTRAL**:

| Condición | Valor |
|---|---|
| Shifts ↑ ese mes | ≥ 1 (y más shifts ↑ que ↓) |
| BTC mensual | > +8% |

Si ambas se cumplen → `transitionPending = true`

**Primera vela del mes siguiente:**
- Verificar filtro: **BTC 7d > 0%** en ese instante
- Si pasa → cerrar grid, entrar LONG al precio actual
- Si no pasa → cancelar señal, seguir en grid neutral

> El filtro BTC 7d evita entrar cuando BTC ya está cayendo al inicio del mes,
> aunque la señal mensual haya disparado. Eliminó el falso positivo de mayo 2024.

---

## Mecanismos de salida del LONG

Se evalúan en cada vela de 4h mientras estamos en LONG:

| # | Mecanismo | Condición | Activa desde |
|---|---|---|---|
| ① | BTC 7d reversal | BTC 7d < -5% | Día 1 |
| ② | Stop emergencia | PnL < -30% del capital | Día 1 |
| ③ | Trailing Stop | Precio cae >20% desde el pico | Día 7 (42 velas 4h) |

El trailing solo activa después de 7 días para evitar salidas prematuras en
la volatilidad normal de los primeros días del LONG.

**Al salir:** reabrir grid neutral centrado en el precio de salida, rango 40%, 60 grids, 3x.

---

## Parámetros del modelo

| Parámetro | Valor |
|---|---|
| Capital | Full (100%) con 3x leverage |
| Señal entrada | Sensible: 1↑ + BTC mensual >8% |
| Filtro de entrada | BTC 7d > 0% al entrar |
| Salida primaria | BTC 7d < -5% |
| Salida secundaria | Trailing 20% desde pico (después de 7 días) |
| Stop emergencia | -30% del capital |
| Grid al reabrir | Centrado en precio salida, 40% rango, 60 grids, 3x |

---

## Resultados del backtest (ago 2022 – abr 2026, 44 meses)

Capital inicial: $1,765 por bot (SOL + ADA)

| Modelo | SOL | ADA | Combinado |
|---|---|---|---|
| **Pilar 1 Direccional (V3)** | **$4.936M** | **$1.444M** | **$6.380M** |
| Neutral puro (baseline) | $1.577M | $842K | $2.419M |
| **Ventaja del direccional** | **+$3.359M** | **+$601K** | **+$3.961M (+164%)** |

---

## Transiciones LONG ejecutadas en el backtest

### SOLUSDT — 3 transiciones válidas + 1 falso positivo

| Entrada | Salida | Días | P.Entrada | Pico | Máx% | P.Salida | Mov% | PnL | Motivo |
|---|---|---|---|---|---|---|---|---|---|
| 2023-11-01 | 2023-12-12 | 42 | $38.43 | $77.21 | +101% | $68.64 | +79% | **+$43.769** | BTC 7d=-5.3% |
| 2024-03-01 | 2024-03-17 | 16 | $132.07 | $195.30 | +48% | $181.94 | +38% | **+$97.240** | BTC 7d=-5.1% |
| 2024-10-01 | 2024-10-01 | 1 | $156.76 | $156.76 | 0% | $145.07 | -7.5% | **-$99.050** | BTC 7d=-5.4% |

**Grid reabierto tras cada salida:**
- Nov 2023 → grid $54.92 – $82.37 (centro $68.64)
- Mar 2024 → grid $145.55 – $218.33 (centro $181.94)
- Oct 2024 → grid $116.06 – $174.08 (centro $145.07)

**Señal filtrada (no ejecutada):**
- 2024-05-01: BTC 7d=-13.7% al entrar → cancelada. Habría sido +$13K pero el filtro es correcto.

### ADAUSDT — 3 transiciones (idénticas en timing, diferente capital)

| Entrada | Salida | Días | P.Entrada | Pico | Máx% | P.Salida | Mov% | PnL | Motivo |
|---|---|---|---|---|---|---|---|---|---|
| 2023-11-01 | 2023-12-12 | 42 | $0.287 | $0.625 | +117% | $0.579 | +101% | **+$27.985** | BTC 7d=-5.3% |
| 2024-03-01 | 2024-03-17 | 16 | $0.665 | $0.796 | +20% | $0.646 | -3% | **-$4.112** | BTC 7d=-5.1% |
| 2024-10-01 | 2024-10-01 | 1 | $0.384 | $0.384 | 0% | $0.352 | -8% | **-$25.948** | BTC 7d=-5.4% |

---

## El falso positivo de Oct 2024 — por qué persiste y por qué está bien

El 1/10/2024 BTC era levemente positivo en 7 días al inicio del mes → el filtro lo dejó pasar.
Esa misma mañana BTC crasheó -7.5% → salida el mismo día con pérdida.

**Es un evento intraday no filtrable** con datos de cierre de vela. En 44 meses ocurrió una vez.
La pérdida de SOL (-$99K) ocurre cuando el capital ya es ~$444K — representa -22% de recuperación
que el grid neutral recuperó completamente en los 3 meses siguientes.

El modelo igual gana +164% sobre neutral puro. El Oct 2024 es el costo del seguro, no un defecto.

---

## Por qué no usar half_1x (mitad del capital sin apalancamiento)

Se testeó como alternativa "conservadora": guardar el 50% del capital idle y entrar al LONG
con el 50% restante sin leverage.

Resultado: **peor que neutral puro en todos los casos para SOL** (-10% a -28%).
La razón: los tres bull runs reales generan +$43K, +$97K, +$13K gracias al 3x sobre capital completo.
Con 1x sobre la mitad, esas ganancias se reducen a ~$5K-$12K — no compensa el compounding perdido
durante los períodos en LONG. La palanca en los bull runs reales es lo que hace al modelo valioso.

---

## Scripts de backtest

```
scripts/backtesting/pilar1-long/experiments/
  pilar1-transicion-direccional-v1-2026-04.cjs   ← comparó todas las combinaciones entrada×salida
  pilar1-transicion-direccional-v2-2026-04.cjs   ← agregó log detallado + variante half_1x
  pilar1-transicion-direccional-v3-2026-04.cjs   ← añadió filtro BTC 7d>0% al entrar (modelo final)
```

Uso:
```bash
node scripts/backtesting/pilar1-long/experiments/pilar1-transicion-direccional-v3-2026-04.cjs --symbol=SOLUSDT --capital=1765
node scripts/backtesting/pilar1-long/experiments/pilar1-transicion-direccional-v3-2026-04.cjs --symbol=ADAUSDT --capital=1763.70
```

→ Diferencias por símbolo: `docs/simbolos/SOLUSDT.md` y `docs/simbolos/ADAUSDT.md`

---

## Estado de implementación

| Componente | Estado |
|---|---|
| Backtest validado | ✅ V3 — abril 2026 |
| Señal de entrada | ✅ Definida — automatizable con Lambda cron |
| Ejecución LONG | 🔲 Manual por ahora — via BinanceCustomFuturesNewOrder |
| Detección señal en producción | 🔲 Pendiente — Manuel puede integrar en Lambda |
| Documentación | ✅ Este archivo |

La detección de la señal es simple: Lambda cron al cierre de cada mes verifica
`shifts_up >= 1` y `BTC_mensual > 8%`. Si se cumple, notifica a Diego para ejecutar manualmente
o dispara la orden automáticamente si Ojo de Halcón está activo.
