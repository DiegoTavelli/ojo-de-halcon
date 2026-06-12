# Smart Grid — Modelo de Funcionamiento

**Versión:** producción actual (junio 2026)  
**Capital base:** $1,000 USDC-M | Pool aislado por símbolo

---

## 1. Visión general

Un sistema de grids que coloca órdenes LIMIT en ambas direcciones alrededor de un precio central, capturando los vaivenes del mercado. La clave es que **solo opera cuando el régimen lo permite**: si el mercado está en tendencia fuerte, no abre.

```
POOL $1,000
    │
    ├── DOTUSDT  $150 → grid NEUTRAL (4 BUY + 4 SELL)
    ├── ATOMUSDT $150 → grid NEUTRAL
    ├── NEARUSDT $150 → IDLE (régimen NO_GRID)
    └── $550 reserva
```

---

## 2. Capa 0 — Detección de régimen (diaria)

Se corre a las 00:05 ART tras el cierre de vela diaria. Para cada símbolo calcula ADX(14), DI+, DI-, Choppiness Index(14) y un S1 (BULL/BEAR/NEUTRAL basado en SMA50).

```
ADX > 40              → NO_GRID   (tendencia extrema, no operar)
ADX > 25 + confirma   → TRENDING  (DI+ > DI- y S1=BULL, o DI- > DI+ y S1=BEAR)
ADX > 25 sin confirma → NO_GRID   (señal contradictoria)
ADX < 20 + CI > 61.8  → LATERAL   (consolidación pura)
ADX < 20              → GRIS_CLEAN
20 ≤ ADX ≤ 25         → GRIS_NOISY
```

**Grid válido en:** LATERAL, GRIS_CLEAN, GRIS_NOISY, TRENDING

---

## 3. Capa 1 — Construcción del grid

### 3a. Grid NEUTRAL (régimen lateral)

Se colocan órdenes simétricas alrededor del precio actual.

**Sizing del rango:**
```
halfRange = ATR(14,1D) × 5 × 0.80 / 2
```
Con DOT en $5.00 y ATR ≈ $0.35:
```
halfRange = 0.35 × 5 × 0.80 / 2 = $0.70  →  rango: $4.30 – $5.70  (±14%)
```

**Número de niveles:**
```
numLevels = floor(halfRange / price / spacingPct)
          = floor(0.70 / 5.00 / 0.02) = 7 niveles por lado
```

**Capital por nivel (WEL):**
```
notionalPerLevel = capitalUSD × leverage × wel / numLevels
                 = $150 × 5 × 0.80 / 7 = $85.7 por nivel
```

**Órdenes colocadas:**
```
BUY  -2% → $4.90  (qty = $85.7 / $4.90 = 17.5 tokens)
BUY  -4% → $4.80
BUY  -6% → $4.70
BUY  -8% → $4.60
...
SELL +2% → $5.10
SELL +4% → $5.20
SELL +6% → $5.30
...
```

Cada BUY fill genera un round-trip cuando se llena el SELL correspondiente (+2% más arriba). Profit por RT ≈ `qty × 0.02 - fees`.

### 3b. Grid TRENDING (régimen TRENDING)

Solo órdenes en una dirección:
- **TRENDING LONG:** solo BUY levels por debajo del precio (posición LONG, grid ride-up)
- **TRENDING SHORT:** solo SELL levels por encima del precio (posición SHORT, grid ride-down)

El sizing es idéntico pero con menos niveles activos. **No hay nivel opuesto** — el profit viene del movimiento direccional más los fills parciales de vuelta.

---

## 4. Capa 2 — Monitor horario

Corre cada hora (minuto 2). Para grids activos:

### 4a. Re-anchor (límites)
```
precio >= upperLimit  → REANCHOR_UP   → cierra grid → NEUTRAL_WAITING
precio <= lowerLimit  → REANCHOR_DOWN → cierra grid → NEUTRAL_WAITING
```

Después del re-anchor el sistema espera **2 velas diarias estables** (floor confirmation) antes de reabrir en el nuevo centro. Si pasan más de 5 días esperando, reabre igual.

### 4b. Stop dinámico (hourly)

Para grids NEUTRAL con BUY fills activos, calcula el precio de liquidación de Binance:

```
liqPrice = (totalQty × avgEntry − capitalUSD) / (totalQty × (1 − 0.004))
stop     = liqPrice × 1.10   ← 10% sobre liquidación
```

El stop **solo sube** (trailing up). Nunca se mueve hacia abajo. Se actualiza cada hora si el nuevo valor es mayor al actual.

### 4c. checkFills

Consulta trades desde Binance y empareja BUY/SELL:
- Para cada SELL, busca un BUY con `sellPrice/buyPrice` entre 1.01 y 1.05
- El mismo BUY no se puede usar dos veces
- Acumula PnL y roundTrips en el estado

---

## 5. Capa 3 — Máquina de estados por símbolo

```
         régimen OK             
IDLE ──────────────────> NEUTRAL_ACTIVE ─── HOLD (mismo régimen)
 ↑                           │
 │  UNPAUSED                 │ NO_GRID detectado
 │                           ↓
PAUSED <─────────────── PAUSED
 │
 │  (o TRENDING/otro)
 ↓
IDLE ──────────────> TRENDING_ACTIVE ─── HOLD (misma dirección)
                           │
                           │ dirección cambió
                           ↓
                          IDLE

NEUTRAL_ACTIVE ──> NEUTRAL_WAITING ──> NEUTRAL_ACTIVE
  (re-anchor)       (floor detection)    (floor confirmado)
```

**PAUSED** = NO_GRID activo, capital reservado sin órdenes. Vuelve a IDLE en cuanto el mercado se normaliza.

---

## 6. Pool de capital

```
Total:    $1,000
Máximo desplegado:  90% ($900)
Reserva mínima:     $100 siempre disponible
Capital por símbolo: $150 (Tier 1), $100 (Tier 2)
```

`allocate(symbol, amount)` falla si:
- El símbolo ya tiene capital asignado (no doble asignación)
- Quedaría disponible < $100
- Supera 90% del total

---

## 7. Símbolos activos (Tier 1)

| Símbolo | Capital | Leverage | Spacing | ATR mult | PnL backtest 6Y |
|---|---|---|---|---|---|
| DOTUSDT  | $150 | 5x | 2% | 5 | +$19,759 |
| ATOMUSDT | $150 | 5x | 2% | 5 | +$14,158 |
| NEARUSDT | $150 | 5x | 2% | 5 | +$13,796 |
| SUIUSDT  | $100 | 5x | 2% | 5 | +$11,443 |

WEL = 0.80 en todos → máximo notional real = capital × 5 × 0.80.

---

## 8. Ciclo completo de un grid NEUTRAL

```
Día 0:  Régimen LATERAL detectado
        Pool asigna $150 a DOTUSDT
        Grid construido: centro $5.00, ±14%, 7 niveles, spacing 2%
        14 órdenes colocadas en Binance (7 BUY + 7 SELL)

Día 3:  DOT cae a $4.90 → BUY -2% fill
        Stop dinámico calculado: liq ≈ $2.43 → stop ≈ $2.67
Día 5:  DOT sube a $5.10 → SELL +2% fill → ROUND-TRIP #1 ✓
        Profit: qty × $0.10 - fees ≈ +$1.70

Día 14: Régimen cambia a TRENDING
        closeGrid: cancela órdenes, cancela stop, libera $150 al pool
        Estado → IDLE

Día 15: Régimen LATERAL recuperado
        Nuevo grid en nuevo precio de mercado
```

---

## 9. Parámetros críticos no negociables

| Parámetro | Valor | Justificación |
|---|---|---|
| `spacingPct` | 2% | Óptimo sg-08: debajo del 1.5% los fees se comen el profit |
| `atrMult` | 5 | Rango cubre ±14-28% según símbolo, captura movimiento sin re-anchor excesivo |
| `wel` | 0.80 | WEL fijo: límita exposición total a 80% del margen notional |
| `buffer` stop | 1.10 | 10% sobre liqPrice: evita liquidación, acepta pérdida tolerable |
| `floorConfirmBars` | 2 | Evita reabrir en free-fall (valida con floor-detection.test.ts) |
| `floorMaxWaitDays` | 5 | Timeout máximo para no quedar en NEUTRAL_WAITING indefinido |
