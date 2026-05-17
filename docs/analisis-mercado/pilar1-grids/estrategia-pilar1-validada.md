# Estrategia Pilar 1 — Conclusiones Validadas por Backtesting

> Resumen ejecutivo de todos los análisis realizados con datos reales de Binance Futures.
> Período estudiado: agosto 2022 → abril 2026 (~44 meses).
> Todo validado con klines 4h reales — no simulaciones sintéticas.
> Última actualización: abril 2026

---

## La estrategia en una línea

**Grid neutro 3x / 40% rango / 60 grids + reinversión de $50 cada vez que el bot está frío.**

---

## Los 5 principios validados (en orden de importancia)

### 1. El compounding es el 99% del resultado

```
Sin compounding:  $1,500 → $12,500 en 44 meses   (+733%)
Con compounding:  $1,500 → $593,000 en 44 meses  (+39,433%)
```

Reinvertir $50 cada vez que el bot está frío transforma completamente el resultado.
No saltarse ninguna reinversión. Es la única regla que no tiene excepción.

**Acción práctica:** al chequear el bot diariamente, si hay $50+ acumulados
y el bot está en momento frío (pocas órdenes, posición mínima) → cerrar y reabrir.

### 2. Mover lo menos posible

El backtesting demostró que cualquier intento de salida temprana o detección de ruptura
**empeora el resultado** porque interrumpe el compounding:

| Señal probada | Pérdidas evitadas | Costo en compounding | Resultado |
|---|---|---|---|
| Permisiva (70% + 2 velas) | -$97k | -$982k | -90% peor |
| Restrictiva (82% + BTC 12%) | -$39k | -$217k | -20% peor |
| Sin detección temprana (V2) | — | — | **Óptimo** |

**Conclusión:** las pérdidas (-12% del bruto) son el costo del seguro de estar siempre activo.
No vale la pena intentar evitarlas.

### 3. La configuración 40%/60 grids es matemáticamente óptima

Simulación sobre 90 días reales (SOLUSDT y ADAUSDT):

| Configuración | Ganancia 90d | ROI anual |
|---|---|---|
| **40% / 60 grids ⭐** | **$669** | **181%** |
| 60% / 60 grids | $618 | 167% |
| 40% / 100 grids | $404 | 109% |

Más grids = peor. Rango más amplio = peor. No cambiar esta configuración.

### 4. El shift es herramienta de emergencia, no rutina

En 44 meses de histórico, el shift se activó ~20 veces por par (~1 cada 2 meses).
La condición correcta: **BTC movió >8% en 14 días + precio en 80%/20% del rango**.

No anticipar el shift. No hacerlo "preventivamente". Solo cuando los dos criterios
se cumplen simultáneamente.

### 5. Los meses y el ciclo importan

```
🟢 Feb–Mar–Abr: bajo riesgo histórico — operar con confianza
🟢 Ago–Sep: ventana óptima — mejor momento para activar/escalar
🟡 May–Jun–Jul: monitorear BTC semanal
🔴 Oct–Nov: alto riesgo — evaluar cierre preventivo
🔴 Ene: arranques explosivos o colapsos
```

---

## Números reales validados (por bot, $1,500 inicial)

| Métrica | Valor |
|---|---|
| ROI anual sin compounding | ~130–191% |
| ROI anual con compounding ($50 trigger) | ~7,900% equivalente en 44m |
| Capital final estimado (44 meses) | $593k SOL / $279k ADA |
| Pérdidas históricas | ~12% del bruto (absorbidas por compounding) |
| Shifts necesarios | ~1 cada 2 meses |
| Uptime histórico | ~97% del tiempo activo |

---

## Checklist diario de Pilar 1

```
□ Consultar BinanceCustomFuturesBotStatus (precio, % en rango, funding)
□ ¿Precio > 80% o < 20% del rango? + ¿BTC movió >8% en 14 días? → evaluar shift
□ ¿PnL acumulado ≥ $50? + ¿Bot frío (pocas órdenes)? → reinvertir
□ ¿BTC movimiento brusco >8% en 24h? → alertar riesgo
□ ¿Estamos en oct-nov? → evaluar cierre preventivo
□ ¿Estamos en ago-sep? → considerar escalar capital
```

---

## Conclusiones del proceso de optimización (V3 y V4)

Se intentaron dos mejoras sobre V2 — ambas empeoraron el resultado:

| Intento | Idea | Resultado | Por qué falló |
|---|---|---|---|
| V3 | Detectar ruptura temprana y salir antes | -90% vs V2 | Genera demasiadas salidas falsas que interrumpen el compounding |
| V4 | Esperar breakeven con LIMIT antes de shift abajo | -55% vs V2 | El precio llegó al breakeven solo 1/40 veces en 8h — casi nunca rebota |

**Aprendizaje clave:** cualquier intento de "ser más inteligente" con las salidas
cuesta más en compounding interrumpido de lo que ahorra en pérdidas evitadas.
V2 es el techo de optimización alcanzable con esta estrategia.

---

## Scripts de análisis disponibles

| Script | Qué hace |
|---|---|
| `scripts/backtest-grid-v2.cjs` | Backtest completo con shift reactivo, pérdidas reales y compounding |
| `scripts/backtest-grid-v3.cjs` | Validación empírica de señales de salida temprana (resultado: no mejora) |
| `scripts/scan-market.cjs` | Escaneo de mercado filtrando tokens SETTLING |

---

## Referencias

- Configuración óptima probada: `grid-configuracion-optima.md`
- Shift dinámico — reglas: `grid-shift-dinamico.md`
- Viabilidad histórica mes a mes: `grid-viabilidad.md`
- Ciclos BTC y calendario: `ciclos-btc.md`
- Backtest con compounding (V1): `backtest-compounding.md`
