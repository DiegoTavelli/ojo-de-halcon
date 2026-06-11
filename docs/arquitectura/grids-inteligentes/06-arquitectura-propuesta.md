# Arquitectura Propuesta — Grid Inteligente sobre IC Matrix
## Estado: diseño conceptual | Implementación: pendiente backtests H-Grid-1/2/3

---

## Principio de diseño

**No construir un grid independiente.** Construir un grid que usa la inteligencia que ya existe.

El IC Matrix ya tiene todos los ingredientes para ser la capa de decisión del grid:

| IC Matrix tiene | Uso en grid |
|---|---|
| `S1` (MACD 4h = BULL/BEAR/NEUTRAL) | Tipo de grid: long / short / neutral |
| `ADX14` (1h) | Fuerza de tendencia: grid ON/OFF |
| `CI14` (Choppiness Index) | Lateralización confirmada: grid neutral óptimo |
| `RSI 1h` | Gate de bias: zona 40-60 = neutral, extremos = evitar |
| `ATR 4h` | Espaciado dinámico del grid |
| `FetcherService` | Consume klines — reutilizable sin cambios |
| `BinanceCustomFuturesNewOrder` | Coloca órdenes LIMIT — base del grid |

**La inteligencia ya existe. El grid es el mecanismo de ejecución.**

---

## Arquitectura en tres capas (Triple Screen adaptado)

```
┌─────────────────────────────────────────────────────────────────┐
│  CAPA 0 — 4h (¿qué tipo de grid y con cuánto capital?)          │
│                                                                   │
│  S1 = BULL + ADX < 25 + CI > 61.8  → grid NEUTRAL (óptimo)     │
│  S1 = BULL + ADX > 25 + DI+ > DI-  → grid LONG (tendencia)     │
│  S1 = BEAR + ADX > 25 + DI- > DI+  → grid SHORT (tendencia)    │
│  S1 cualquiera + ADX > 40           → NO grid (explosivo)       │
│  S1 = BEAR + ADX > 25               → NO grid neutral           │
└─────────────────────────────────────────────────────────────────┘
                              ↓
┌─────────────────────────────────────────────────────────────────┐
│  CAPA 1 — 1h (parámetros del grid)                              │
│                                                                   │
│  ATR 4h → spacing = clamp(ATR_pct × 0.6, 1.0%, 4.0%)           │
│  BB(20,2) → límite superior e inferior del grid                  │
│  RSI 1h < 40 → aumentar bias long si grid LONG                  │
│  RSI 1h > 60 → aumentar bias short si grid SHORT                │
│  Funding > 0.03% → reducir capital grid long 50%                │
│  Funding > 0.05% → bloquear grid long completamente             │
└─────────────────────────────────────────────────────────────────┘
                              ↓
┌─────────────────────────────────────────────────────────────────┐
│  CAPA 2 — 15m (ejecución y monitoreo continuo)                  │
│                                                                   │
│  Órdenes LIMIT escalonadas vía BinanceCustomFuturesNewOrder      │
│  Monitor inventario: cuántos niveles llenados / unrealized PnL   │
│  Monitor funding: recalcular cada 4h antes del reset             │
│  Monitor ADX: si régimen cambia → rebuild o exit                 │
│  DGT trigger: precio rompe límite → exit o redeploy              │
│  WEL check: exposición total ≤ límite × balance                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## Decisión de tipo de grid — árbol de decisión

```
¿ADX > 40?
  SÍ → NO GRID. Esperar moderación.
  
¿ADX > 25?
  SÍ → tendencia presente.
    ¿DI+ > DI- y S1 = BULL?
      SÍ → GRID LONG
    ¿DI- > DI+ y S1 = BEAR?
      SÍ → GRID SHORT
    Señales conflictivas → NO GRID (ambigüedad = riesgo)

¿ADX < 20 y CI > 61.8?
  SÍ → GRID NEUTRAL (condición óptima)
  
¿ADX 20–25?
  GRID NEUTRAL tamaño reducido (30% del capital asignado normal)
```

---

## Espaciado y límites

### Spacing dinámico (ATR-adaptativo)

```typescript
const ATR_pct = ATR(14, timeframe_4h) / precio_actual * 100;
const spacing = clamp(ATR_pct * 0.6, 1.0, 4.0); // en %
const rebuild_threshold = 0.3; // reconstruir solo si spacing cambia ≥ 0.3%
```

| ATR% | Régimen | Spacing resultante |
|---|---|---|
| < 1.0% | Volatilidad muy baja | 1.0% (floor) |
| 1.0–2.0% | Normal | 1.0–1.2% |
| 2.0–3.0% | Alto | 1.2–1.8% |
| > 3.3% | Extremo | hasta 4.0% (cap) |

**No reconstruir si el cambio es < 0.3%** — evita thrashing costoso en comisiones.

### Límites del grid (Bollinger Bands)

```
Límite superior = BB(20, 2) upper band
Límite inferior = BB(20, 2) lower band
Centro del grid = BB(20, 2) middle (SMA 20)
```

BB squeeze (bandas convergiendo) → spacing más ajustado.
BB expansion → spacing más amplio. El spacing ATR-adaptativo captura esto automáticamente.

---

## Gestión de capital y riesgo

### Wallet Exposure Limit (WEL)

```
WEL_neutral = 0.50  ← máximo 50% del capital en grid neutral
WEL_long    = 0.35  ← máximo 35% en grid direccional (más riesgo)
WEL_short   = 0.35

Si exposicion_actual > WEL × balance:
  → No abrir nuevas órdenes en ese nivel
  → Mantener existentes
```

### Drawdown rolling

```
peak_balance = máximo balance alcanzado desde que empezó el grid
max_drawdown = 0.15  ← 15%

Si balance_actual < peak_balance × (1 - max_drawdown):
  → Cerrar todo el grid
  → Halt hasta que el régimen sea reanudable
```

### Capital por símbolo

```
Máximo 20% del capital Pilar 1 en un solo grid
30–40% del capital total en reserva (buffer de margin call)
No correr >3 alts simultáneos sin check de correlación con BTC
```

---

## Exit de régimen (DGT) — la regla que importa

Basado en arXiv 2506.11921 Dynamic Grid Trading:

```
UPSIDE BREAK (precio cruza límite superior del grid):
  → Grid long: redeploy en nuevo centro (captura tendencia alcista)
  → Grid neutral: halt + evaluar si abrir grid long
  → Profit de todos los round-trips realizados ✓

DOWNSIDE BREAK (precio cruza límite inferior del grid):
  → Grid long: STOP LOSS — cerrar todo el inventario
  → Grid short: redeploy en nuevo centro más abajo
  → Grid neutral: STOP LOSS — cerrar todo
```

**Esta asimetría es el corazón del sistema.** No es una mejora estética — es lo que convierte el grid en Kelly-positivo. Sin ella, f* = 0%.

### Cómo hubiera cambiado el caso SOL

```
Grid SOL generó +$30 en round-trips
Precio cruzó el límite inferior del grid
DGT trigger: cerrar todo inmediatamente
Pérdida: ~$5–$15 (lo que el inventario perdió hasta el límite)
Resultado neto: +$15 a +$25

Resultado real sin DGT: -$50
```

---

## Transición entre modos de grid

La transición no es instantánea — requiere verificación de dos condiciones:

```
NEUTRAL → LONG:
  Condición 1: ADX cruza >25 Y DI+ > DI- en 4h
  Condición 2: S1 = BULL en segunda lectura (evitar whipsaw)
  Acción: halt neutral, esperar que se cierren niveles en profit,
          redeploy como grid long con nuevo spacing y WEL reducido

LONG → NEUTRAL:
  Condición: ADX cae <20 por 2 períodos consecutivos de 4h
  Acción: cerrar posiciones de inventario long que estén en profit,
          mantener solo las que estén break-even o mayor

CUALQUIER → EXIT:
  Condición: ADX > 40 O downside break O drawdown > 15%
  Acción: cerrar todo, halt hasta nueva señal de régimen
```

---

## Componentes de implementación (NestJS)

```
scripts/motor/src/
└── grid/
    ├── grid.service.ts           ← coordinador principal
    ├── grid.types.ts             ← GridConfig, GridLevel, GridState
    ├── grid-regime.service.ts    ← ADX+DI+CI → tipo de grid
    ├── grid-orders.service.ts    ← colocar/cancelar órdenes LIMIT
    ├── grid-monitor.service.ts   ← monitoreo continuo inventario
    ├── grid-risk.service.ts      ← WEL, drawdown, funding check
    └── grid-dgt.service.ts       ← DGT exit/redeploy logic
```

**Dependencias que ya existen:**
- `FetcherService` → klines para ATR y RSI
- `BinanceCustomFuturesNewOrder` → coloca órdenes LIMIT
- `IcMatrixService.getS1()` → contexto de régimen 4h
- Cálculos ADX/CI/ATR → ya implementados en el motor

---

## Backtests requeridos antes de implementar

### H-Grid-1 — Impacto del exit de régimen (PRIORITARIO)

```
Hipótesis: agregar DGT stop al grid Pilar 1 actual habría reducido
           el drawdown sin sacrificar los round-trip profits.

Símbolos: SOL, ADA (activos Pilar 1 actuales)
Período: 2024–2026 (incluye el bear de Ene 2026)
Comparar: grid estático vs grid + DGT exit
Métrica clave: profit neto, max drawdown, tiempo en pérdida
```

### H-Grid-2 — Sensibilidad al ATR multiplier para spacing

```
Hipótesis: ATR × 0.6 es el multiplicador óptimo (similar a H20 para SL).
Probar: ATR × 0.4, 0.5, 0.6, 0.7, 0.8
Métrica: round-trips completados, fees pagados, profit neto
```

### H-Grid-3 — Impacto del funding rate en P&L

```
Hipótesis: en períodos de funding alto (>0.03%), el grid long pierde edge.
Datos: funding histórico BTC/SOL/ADA 2024–2026
Correlación: funding rate × profit neto del grid por período
Métrica: ¿cuántos puntos base de profit consume el funding?
```

---

## Principios que guían las decisiones de diseño

- **Wyckoff:** el mercado alterna entre acumulación y tendencia. El grid neutral opera en acumulación. El direccional opera en tendencia. El filtro ADX/S1 hace esa distinción.
- **Kelly:** sin exit de régimen, Kelly dice que no juegues. El DGT convierte el grid en Kelly-positivo.
- **Feynman:** "si ADX > 25, el grid neutral no opera". Una regla que requiere interpretación no es una regla.
- **Taleb:** el riesgo real no es la pérdida ordinaria — es la pérdida de inventario en tendencia sostenida. El WEL es la barbell aplicada al grid.
- **Seykota:** "ride your winners, cut your losers". El DGT sube con las tendencias alcistas, corta las bajistas. Es la misma filosofía aplicada a nivel de grid.

---

## Estado de implementación

| Fase | Estado |
|---|---|
| Investigación matemática (arXiv 2506.11921) | ✅ Completo (`04-fundamentos-matematicos.md`) |
| Investigación grids direccionales | ✅ Completo (`05-grids-direccionales.md`) |
| Arquitectura propuesta | ✅ Este documento |
| H-Grid-1 (backtest SOL/ADA con DGT exit) | ⏳ Pendiente |
| H-Grid-2 (sensibilidad ATR spacing) | ⏳ Pendiente |
| H-Grid-3 (funding rate impact) | ⏳ Pendiente |
| GridExecutorService (implementación NestJS) | 🔒 Bloqueado hasta backtests |

---

*Investigación: Diego Tavelli + Claude | 2026-06-11*
*Fuentes: arXiv 2506.11921, Passivbot, jordantete/grid_trading_bot, Jesse framework*
