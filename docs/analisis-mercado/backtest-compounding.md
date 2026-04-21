# Backtest Grid + Compounding — Proyección Real Ago 2022 → Abr 2026

> Simulación con datos reales de Binance Futures (klines 4h, 8,156 velas por par).
> Combina dos análisis: comportamiento histórico del grid con shift dinámico + efecto del interés compuesto.
> Script: `scripts/backtest-grid.cjs`
> Generado: abril 2026

---

## Parámetros de la simulación

| Parámetro | Valor |
|---|---|
| Capital inicial por bot | $1,500 USDT |
| Capital total (2 bots) | $3,000 USDT |
| Leverage | 3x |
| Rango | 40% |
| Grids | 60 — Geométrico |
| Ganancia por ciclo | $0.41 (empírica — validada en `grid-configuracion-optima.md`) |
| Trigger de reinversión | $50 acumulados → reabrir bot con capital nuevo |
| Período analizado | Agosto 2022 → Abril 2026 (~44 meses) |
| Pares | SOLUSDT + ADAUSDT |

---

## Los 4 escenarios comparados

| Escenario | Descripción |
|---|---|
| **A** | Conservador sin compound — bot activo solo en meses viables (BTC lateral <30%), capital fijo |
| **A+** | Conservador con compound — misma lógica pero reinvirtiendo $50 cada vez que el bot está frío |
| **B** | Shift continuo sin compound — bot activo siempre, shift cuando precio llega a 80%/20% del rango |
| **B+** | Shift continuo + compound ⭐ — combinación óptima |

---

## Resultados combinados (SOL + ADA, $3,000 total)

| Escenario | Ganancia total | Capital final | ROI anual equivalente |
|---|---|---|---|
| A — Sin compound | $21,035 | $24,035 | 191% |
| A+ — Con compound | $3,468,887 | $4,411,600 | 31,535% |
| B — Shift sin compound | $21,725 | $24,725 | 197% |
| **B+ — Shift + compound ⭐** | **$4,408,600** | **$4,411,600** | **~40,000%** |

---

## Resultados por par

### SOLUSDT

| Escenario | Ganancia | Capital final | Uptime |
|---|---|---|---|
| A sin compound | $11,051 | $12,551 | 91.9% |
| A+ con compound | $2,326,392 | $2,327,892 | 91.9% |
| B sin compound | $11,437 | $12,937 | 97.4% |
| **B+ con compound** | **$3,010,339** | **$3,011,839** | **97.4%** |

Shifts aplicados en B+: **9 veces** en 44 meses

### ADAUSDT

| Escenario | Ganancia | Capital final | Uptime |
|---|---|---|---|
| A sin compound | $9,984 | $11,484 | 91.9% |
| A+ con compound | $1,142,495 | $1,143,995 | 91.9% |
| B sin compound | $10,287 | $11,787 | 97.6% |
| **B+ con compound** | **$1,398,261** | **$1,399,761** | **97.6%** |

Shifts aplicados en B+: **11 veces** en 44 meses

---

## Evolución del capital — SOL B+ (mensual)

| Mes | Capital acumulado |
|---|---|
| Ago 2022 | $1,500 |
| Dic 2022 | $3,199 |
| Jun 2023 | $9,142 |
| Dic 2023 | $26,486 |
| Jun 2024 | $77,394 |
| Dic 2024 | $206,338 |
| Jun 2025 | $626,131 |
| Dic 2025 | $1,584,152 |
| Abr 2026 | $2,809,155 |

---

## La conclusión más importante

**El shift dinámico aporta solo +3% sobre el escenario conservador.**
**El compounding es responsable del 99%+ del resultado.**

```
Sin compounding:  $3,000 → $24,000     (+700% en 44 meses)
Con compounding:  $3,000 → $4,400,000  (+146,566% en 44 meses)
```

El interés compuesto a tasas altas (130-190% anual) en períodos largos genera crecimiento
exponencial. No es magia — es matemática: cada reinversión hace que el siguiente ciclo
genere más, que a su vez reinvierte más, y así sucesivamente.

**Nota de realismo:** a capital muy alto (>$50k por bot) hay limitaciones prácticas:
- Liquidez del par en Futuros puede ser insuficiente para órdenes muy grandes
- Binance puede tener límites de posición por cuenta
- En la práctica, a partir de cierto capital habría que diversificar en más pares

---

## Los shifts históricos que hubieran ocurrido

### SOL (9 shifts en 44 meses)
| Mes | Dirección | Precio |
|---|---|---|
| Oct 2022 | ↓ | $28.78 |
| Feb 2023 | ↑ | $26.51 |
| Feb 2024 | ↑ | $105.21 |
| Feb 2024 | ↑ | $129.38 |
| Mar 2024 | ↓ | $119.42 |
| Mar 2024 | ↓ | $177.90 |
| Oct 2024 | ↑ | $159.70 |
| Ene 2025 | ↓ | $185.84 |
| Oct 2025 | ↓ | $205.16 |

### ADA (11 shifts en 44 meses)
| Mes | Dirección | Precio |
|---|---|---|
| Oct 2022 | ↓ | $0.43 |
| Oct 2022 | ↓ | $0.35 |
| Feb 2024 | ↑ | $0.55 |
| Feb 2024 | ↑ | $0.68 |
| Mar 2024 | ↓ | $0.64 |
| Mar 2024 | ↓ | $0.64 |
| Ene 2025 | ↓ | $0.91 |
| Ene 2025 | ↓ | $0.88 |
| Oct 2025 | ↓ | $0.63 |
| Oct 2025 | ↓ | $0.61 |
| Oct 2025 | ↓ | $0.59 |

**Patrón:** los shifts son raros (1 cada ~2-4 meses) y se concentran en momentos de
alta volatilidad (oct 2022, feb-mar 2024, oct 2025). No es una operación frecuente.

---

## Regla operativa derivada de este análisis

```
1. Mantener siempre el bot activo (B > A por uptime, no cerrar en tendencial si podés shiftear)
2. Reinvertir CADA VEZ que el bot esté frío y haya $50+ acumulados
3. El shift es herramienta de emergencia, no de uso frecuente (~1 cada 2-4 meses)
4. El compounding es el motor real — no saltarse ninguna reinversión
```

---

## Referencias

- Configuración óptima probada: `grid-configuracion-optima.md`
- Reglas de shift dinámico: `grid-shift-dinamico.md`
- Viabilidad histórica por mes: `grid-viabilidad.md`
- Script del backtest: `scripts/backtest-grid.cjs`
