# Backtest Grid + Compounding — Proyección Real Ago 2022 → Abr 2026

> Simulación con datos reales de Binance Futures (klines 4h, ~8,150 velas por par).
> Combina shift dinámico reactivo + compounding + inyección mensual opcional.
> Script definitivo: `scripts/backtest-pilar1.cjs`
> Última actualización: abril 2026 (V6 integrado — BTC 7d >5%)

---

## Mejora V6 — Trigger de shift mejorado (integrada en modelo definitivo)

El modelo original usaba BTC 14 días >8% como condición de shift. Los backtests de abril 2026
mostraron que detectar con ventana más corta mejora significativamente los resultados:

| Parámetro | V2 (anterior) | V6 / Definitivo |
|---|---|---|
| Ventana BTC | 14 días (84 velas 4h) | **7 días (42 velas 4h)** |
| Threshold | >8% | **>5%** |
| Shifts SOL | 9 | 37 |
| Forced closes SOL | 46 | 37 |
| Resultado base SOL | $873k | **$1.798M** |

La detección más rápida reduce los forced closes (salidas forzadas con pérdida) porque el shift
ocurre antes de que el precio alcance el límite del grid.

**Cómo correr el modelo:**
```bash
node scripts/backtest-pilar1.cjs                              # SOL + ADA, solo compounding
node scripts/backtest-pilar1.cjs --injection=250              # + $250/bot/mes
node scripts/backtest-pilar1.cjs --single=AVAXUSDT            # un símbolo solo
node scripts/backtest-pilar1.cjs --symbolA=AVAXUSDT           # reemplaza SOL por AVAX
node scripts/backtest-pilar1.cjs --symbolA=AVAXUSDT --symbolB=DOTUSDT  # dos custom
```

Los símbolos default son `SOLUSDT` (bot A) y `ADAUSDT` (bot B) — los bots activos de Pilar 1.
Para probar un candidato nuevo solo agregar `--single=XXXUSDT` o `--symbolA=XXXUSDT`.
El punto de entrada se detecta automáticamente (primer período análogo al actual).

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

## Escenarios modelados

| Escenario | Descripción |
|---|---|
| **Base** | Shift + compound, sin inyección — capital inicial $1,500/bot |
| **Con inyección** | Igual + $250/bot/mes desde mes 1 — total $22,000 inyectado en 44 meses |

---

## Resultados — Modelo definitivo (BTC 7d >5%)

### Solo compounding ($3,000 inicial, sin inyección)

| Par | Capital final | Shifts | Compounds |
|---|---|---|---|
| SOLUSDT | $1,153,000 | 74 | ~4,375 |
| ADAUSDT | $644,559 | 70 | ~3,537 |
| **Total** | **$1,798,000** | — | — |

### Con inyección $250/bot/mes ($3,000 inicial + $22,000 inyectado)

| Par | Capital final |
|---|---|
| SOLUSDT | $2,500,000 |
| ADAUSDT | $1,584,000 |
| **Total** | **$4,084,000** |

**El capital total invertido en el escenario con inyección es:**
- $3,000 inicial + $22,000 inyectados = **$25,000**
- Resultado: **$4,084,000** → multiplicador 163x en 44 meses

---

## Evolución mensual representativa — SOL con inyección

| Período | Capital aprox. |
|---|---|
| Ago 2022 | $1,500 |
| Dic 2022 | ~$3,500 |
| Jun 2023 | ~$11,000 |
| Dic 2023 | ~$35,000 |
| Jun 2024 | ~$110,000 |
| Dic 2024 | ~$320,000 |
| Jun 2025 | ~$850,000 |
| Dic 2025 | ~$1,900,000 |
| Abr 2026 | ~$2,494,000 |

---

## La conclusión más importante

**El compounding es el motor real — responsable del 99%+ del resultado.**
**La inyección mensual tiene un efecto multiplicador desproporcionado.**

```
Solo compounding ($3k inicial):          $3,000 → $1,798,000   (599x en 44 meses)
Con inyección $250/bot/mes ($25k total): $25,000 → $4,084,000  (163x sobre todo lo invertido)
```

Cada $250 inyectado entra al bot activo en ese momento y genera ciclos proporcionales
desde el primer día. Los $22,000 de inyección total generaron ~$2,286,000 adicionales
(~104x sobre el capital inyectado), porque se componen junto con el capital base.

**Nota de realismo:** a capital muy alto (>$50k por bot) hay limitaciones prácticas:
- Liquidez del par en Futuros puede ser insuficiente para órdenes muy grandes
- Binance puede tener límites de posición por cuenta
- En la práctica, a partir de cierto capital habría que diversificar en más pares

---

## Meses con $0 de ganancia y pérdida — qué significa

Cuando el modelo muestra un mes con ganancia $0 y pérdida $0, significa que el bot
estuvo cerrado todo ese mes sin poder reabrir. Esto ocurre cuando:

1. El bot tuvo un forced close (precio llegó al límite del grid sin shift previo)
2. El mercado siguió volátil los días siguientes → condiciones de reapertura no se cumplieron
3. El bot recién se reactivó el mes siguiente cuando el precio se estabilizó

**Ejemplo real — Enero 2024 (SOL):**
- 3 enero 2024: flash crash a $85 en una sola vela 4h → forced close
- Resto de enero: SOL fluctuó $85–$103 con alta volatilidad → no hubo período limpio para reabrir
- ~22 enero: SOL se estabiliza, bot reactiva
- Febrero 2024: $7,855 de ganancia neta — bot volvió con fuerza

No son errores del modelo — son períodos reales de volatilidad extrema donde el bot no opera.

---

## Regla operativa derivada de este análisis

```
1. Mantener siempre el bot activo — no cerrar si podés shiftear
2. Reinvertir CADA VEZ que haya $50+ acumulados — sin importar si hay órdenes abiertas
3. El shift se detecta con BTC 7 días — si BTC movió >5% en 7 días y el precio está
   en >80% o <20% del rango → hacer shift
4. El compounding es el motor real — no saltarse ninguna reinversión
5. Inyectar capital mensualmente si es posible — el efecto compuesto multiplica la inyección
```

**Checklist diario operativo:**
```
① BotStatus → posición en rango (%)
② BTC 7d = (precio hoy - precio hace 7 días) / precio hace 7 días × 100
③ Si posición > 80% Y BTC 7d > +5% → SHIFT ARRIBA
   Si posición < 20% Y BTC 7d < -5% → SHIFT ABAJO
   Caso contrario → no hacer nada
④ PnL acumulado ≥ $50 → REINVERTIR (no esperar momento "frío")
```

---

## Estructura de scripts de backtesting

```
scripts/
├── backtest-pilar1.cjs                          ← entry point definitivo (usar este)
└── backtesting/
    ├── pilar1-neutral/
    │   ├── consolidated/
    │   │   └── pilar1-v6-shift7d-compound50-2026-04.cjs   ← snapshot del modelo validado
    │   └── experiments/
    │       ├── backtest-grid-v1 .. v6-*.cjs               ← evolución histórica del modelo
    │       ├── pilar1-v2-exp-daily-btc-trigger-*.cjs
    │       ├── pilar1-v3-exp-compound-optimizer-*.cjs      ← validó trigger $50 óptimo
    │       ├── pilar1-v5-stable-base-*.cjs
    │       └── pilar1-exp-shift-or-condition-*.cjs         ← OR vs AND (OR destruye resultado)
    └── pilar1-direccional/
        └── experiments/
            ├── detect-bullrun-transitions-*.cjs            ← detector de señales bull run
            └── backtest-grid-long-v1-*.cjs                 ← experimento grid long (en desarrollo)
```

## Referencias

- Configuración óptima probada: `grid-configuracion-optima.md`
- Reglas de shift dinámico: `grid-shift-dinamico.md`
- Viabilidad histórica por mes: `grid-viabilidad.md`
- Script definitivo: `scripts/backtest-pilar1.cjs` (`--injection=N` para escenario con inyección)
