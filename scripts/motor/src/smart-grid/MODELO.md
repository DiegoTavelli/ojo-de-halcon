# Smart Grid — Modelo de Funcionamiento

**Versión:** producción testnet (junio 2026)
**Capital testnet:** $100 USDC-M | Pool aislado por símbolo
**Última validación en vivo:** 2026-06-12 — BNB grid abierto, primer ciclo activo

---

## 1. Visión general

Sistema de grids que coloca órdenes LIMIT en ambas direcciones alrededor de un precio central,
capturando los vaivenes del mercado. **Solo opera cuando el régimen lo permite**: si el mercado
está en tendencia fuerte, no abre.

Opera exclusivamente sobre **USDC-M perpetuos** (cuenta separada de USDT-M donde corre IC Matrix).
Los cambios de configuración en USDC-M no afectan IC Matrix.

```
POOL $100 USDC-M
    │
    ├── BNBUSDT   $6 → NEUTRAL_ACTIVE (8 órdenes en Binance ✓)
    ├── FILUSDT   $6 → IDLE (notional insuficiente — ver sección 10)
    └── resto     IDLE (régimen NO_GRID o TRENDING)
```

---

## 2. Infraestructura USDC-M — Descubrimientos en live

### 2a. Separación USDT-M / USDC-M

Los contratos USDC-M (BNBUSDC, DOTUSDC, etc.) corren en el **mismo endpoint fapi.binance.com**
que los USDT-M, pero son cuentas marginales separadas. Un cambio en position mode de USDC-M
**no afecta** los USDT-M donde opera IC Matrix.

### 2b. One-way mode obligatorio

El grid neutral pre-coloca SELL arriba y BUY abajo simultáneamente. En **Hedge Mode** esto
falla porque los SELL pre-colocados se interpretan como reduce-only (error -2022) — no hay
posición LONG abierta aún al momento de colocarlos.

**Solución:** USDC-M debe estar en **Posición Unilateral (One-way)**. El cambio se hace en
Binance → Trade → Coin-M Futures → engranaje → Modo de Posición.

### 2c. Comportamiento en one-way mode

Con one-way, el grid es **bidireccional**:
- Precio baja primero → BUY fill → SHORT round trip (SELL → BUY) o LONG round trip (BUY → SELL)
- Precio sube primero → SELL fill → abre SHORT position → cuando BUY se llena cierra el SHORT

Ambas direcciones capturan el mismo spread (spacing × qty). El profit es simétrico.
Esto es consistente con el backtesting que también capturaba oscilaciones en ambas direcciones.

### 2d. Notional mínimo por orden

Binance USDC-M exige **mínimo $5 de notional por orden** (precio × qty). La fórmula:

```
notionalPerLevel = capitalUSD × leverage × wel / numLevels
```

Con $6 capital y más de 4 niveles por lado, el notional baja de $5. Símbolos con ATR alto
(más niveles) y capital pequeño pueden fallar sistemáticamente. Ver sección 10.

---

## 3. Capa 0 — Detección de régimen (diaria)

Se corre a las **00:05 ART** tras el cierre de vela diaria (03:05 UTC). Para cada símbolo
calcula ADX(14), DI+, DI-, Choppiness Index(14) y SMA50.

```
ADX > 40              → NO_GRID   (tendencia extrema, no operar)
ADX > 25 + confirma   → TRENDING  (DI+ > DI- y S1=BULL, o DI- > DI+ y S1=BEAR)
ADX > 25 sin confirma → NO_GRID   (señal contradictoria)
ADX < 20 + CI > 61.8  → LATERAL   (consolidación pura)
ADX < 20              → GRIS_CLEAN
20 ≤ ADX ≤ 25         → GRIS_NOISY
```

**Grid válido en:** LATERAL, GRIS_CLEAN, GRIS_NOISY, TRENDING

**Importante:** el scan manual vía `POST /smart-grid/scan` usa la vela del día en curso
(incompleta). Solo usarlo para recuperación inicial o diagnóstico. En producción continua
dejar correr el cron automático.

---

## 4. Capa 1 — Construcción del grid

### 4a. Pre-flight antes de allocar capital

El executor valida:
1. `symbolExists()` — confirma que el contrato USDC-M existe en Binance (ATOMUSDT no existe)
2. `capitalPool.allocate()` — verifica que hay capital disponible
3. ATR mínimo (`minAtrPct = 1.5%`) — mercado no demasiado quieto

Si cualquiera falla → `SKIP_*` sin tocar el pool.

### 4b. Grid NEUTRAL (régimen lateral)

Se colocan órdenes simétricas alrededor del precio actual.

**Sizing del rango:**
```
halfRange   = ATR(14,1D) × 5 × 0.80 / 2
numLevels   = floor(halfRange / price / spacingPct)   ← por lado
notionalPerLevel = capitalUSD × leverage × wel / numLevels
qty por nivel    = notionalPerLevel / precio_del_nivel
```

**Ejemplo BNB en vivo (2026-06-12):**
```
ATR ≈ $24.1  →  halfRange = $48.2  →  numLevels = floor(48.2/603/0.02) = 4 por lado
notionalPerLevel = $6 × 5 × 0.8 / 4 = $6.00  (pasa el mínimo de $5)
8 órdenes totales: BUY@592/580/568/555 + SELL@616/628/640/652
```

### 4c. Grid TRENDING (régimen TRENDING)

Solo órdenes en una dirección:
- **LONG:** solo BUY levels por debajo del precio
- **SHORT:** solo SELL levels por encima del precio

El profit viene del movimiento direccional más los fills de vuelta.

### 4d. Rollback si openGrid falla

`openGrid()` retorna el número de órdenes colocadas exitosamente. Si retorna 0:
```
capitalPool.release(symbol)
gridState.set → { state: 'IDLE', config: null, levels: [] }
```
No queda estado sucio ni capital allocado sin órdenes reales en Binance.

---

## 5. Capa 2 — Monitor cada 15 minutos

Corre en los minutos :02, :17, :32, :47 de cada hora. Para grids activos:

### 5a. Re-anchor (límites del rango)

```
precio >= upperLimit  → REANCHOR_UP   → closeGrid → NEUTRAL_WAITING
precio <= lowerLimit  → REANCHOR_DOWN → closeGrid → NEUTRAL_WAITING
```

Después del re-anchor espera **2 velas diarias estables** antes de reabrir. Si pasan
más de 5 días esperando, reabre igual en el precio actual.

### 5b. Stop dinámico

Consulta la **posición real en Binance** (`/fapi/v2/positionRisk`). Si hay posición abierta:

```
liqPrice = (positionAmt × entryPrice − isolatedMargin) / (positionAmt × (1 − 0.004))
stopPrice = liqPrice × 1.10   ← 10% sobre liquidación (validado en sg-15)
```

Coloca `STOP_MARKET` con `closePosition: true` → cierra **toda la posición** automáticamente.
El stop **solo sube** (trailing up, nunca se mueve hacia abajo).

**Nota de diseño:** el stop usa la posición real de Binance, no el flag `filled` local
(ese flag nunca se actualiza en el flujo actual). Esto lo hace robusto ante reinicios del motor.

### 5c. checkFills — pairing cross-window

Consulta `GET /fapi/v1/userTrades` desde el cursor `fillsLastTs`. Algoritmo:

```
pool = unpairedFills (de ciclos anteriores) + newFills (ciclo actual)
buys  = pool.filter(side=BUY)
sells = pool.filter(side=SELL)

para cada SELL:
  buscar BUY donde sellPrice/buyPrice ∈ [1.01, 1.05]  (spacing 2%, tolerancia ±)
  si encuentra → round trip detectado → replenish → log profit
  si no → agregar a unpairedFills para el próximo ciclo
```

Los fills sin pareja se persisten en el estado y se intentan parear en el siguiente ciclo.
Fills con más de 7 días se descartan automáticamente.

### 5d. replenishLevel

Cuando un round trip se detecta, se recolocan ambos niveles:
```
BUY  en buyPrice   (mismo precio que el original)
SELL en sellPrice  (mismo precio que el original)
```
El grid queda disponible para la próxima oscilación en el mismo rango.

---

## 6. Capa 3 — Máquina de estados por símbolo

```
         régimen OK + capital disponible
IDLE ─────────────────────────────────> NEUTRAL_ACTIVE ─── HOLD (mismo régimen)
 ↑                                           │
 │  UNPAUSED                                 │ NO_GRID detectado
 │                                           ↓
PAUSED <──────────────────────────────── PAUSED
 │
 │ otro régimen
 ↓
IDLE ──────────────────> TRENDING_ACTIVE ─── HOLD (misma dirección)
                               │
                               │ dirección cambió
                               ↓
                              IDLE

NEUTRAL_ACTIVE ──> NEUTRAL_WAITING ──> NEUTRAL_ACTIVE
  (re-anchor)       (espera floor)      (floor confirmado o timeout)
```

**PAUSED** = NO_GRID activo, capital reservado sin órdenes.

---

## 7. Pool de capital

```
totalUSD:       $100  (testnet)
minReserveUSD:  $6    (siempre disponible antes de abrir)
maxDeployedPct: 97%
```

`allocate(symbol, amount)` falla si:
- El símbolo ya tiene capital asignado (no doble asignación)
- Quedaría disponible < $6
- Supera 97% del total

---

## 8. Símbolos activos

### Tier 1 — Claros (>$3,000 PnL backtesting 2020-2026)

| Símbolo  | Capital | Habilitado | Nota |
|---|---|---|---|
| DOTUSDT  | $7 | ✓ | |
| NEARUSDT | $7 | ✓ | |
| AVAXUSDT | $7 | ✓ | |
| ATOMUSDT | $7 | ✗ | Sin contrato USDC-M en Binance |
| RUNEUSDT | $7 | ✓ | |
| SOLUSDT  | $7 | ✓ | |
| ETHUSDT  | $7 | ✓ | |

### Tier 2 — Buenos ($2,000–3,000 PnL)

| Símbolo   | Capital | Habilitado | Nota |
|---|---|---|---|
| FILUSDT   | $6 | ✓ | Falla por notional (ver sección 10) |
| LINKUSDT  | $6 | ✓ | |
| CRVUSDT   | $6 | ✓ | |
| XRPUSDT   | $6 | ✓ | |
| AAVEUSDT  | $6 | ✓ | |
| UNIUSDT   | $6 | ✓ | |
| BNBUSDT   | $6 | ✓ | Primer grid live ✓ |
| LTCUSDT   | $6 | ✓ | |

### Tier 3 — Deshabilitados (pending validación Tier 1+2)
DOGEUSDT, BCHUSDT, OPUSDT, INJUSDT, LDOUSDT, WIFUSDT, FETUSDT, TIAUSDT,
ARBUSDT, WLDUSDT, PENDLEUSDT, STRKUSDT, SUIUSDT, ENAUSDT, APTUSDT, 1000PEPEUSDT, SEIUSDT, JUPUSDT

WEL = 0.80 en todos los símbolos.

---

## 9. Ciclo completo de un grid NEUTRAL

```
00:05 ART:  Régimen GRIS_NOISY detectado (BNB)
            symbolExists() → BNBUSDC existe ✓
            Pool asigna $6 a BNBUSDT
            Grid construido: centro $603, 4 niveles por lado, spacing 2%
            8 órdenes colocadas en Binance (orderId persistido en estado)

Hora 1-N:   Monitor cada 15min:
              checkFills → sin fills aún
              updateDynamicStop → sin posición abierta → return
              checkActiveLimits → precio dentro del rango

Día N (BNB toca $592):
              BUY@592 fill → SHORT position cerrada o LONG abierta
              Monitor detecta fill via userTrades
              Si round trip (SELL@616 ya llenado previamente) → profit + replenish
              Si fill sin pareja → unpairedFills[BUY@592] para el próximo ciclo
              updateDynamicStop → posición LONG abierta → coloca STOP_MARKET

Régimen cambia a TRENDING:
              closeGrid: cancela órdenes, cancela stop, libera $6 al pool
              appendEpisode: registro histórico con PnL, roundTrips, daysActive
              Estado → IDLE
```

---

## 10. Limitación conocida — Notional mínimo

Binance exige $5 por orden. Con capital pequeño y ATR alto (muchos niveles), el
notional por nivel cae por debajo del mínimo.

**Fórmula para estimar viabilidad:**
```
notionalPerLevel = capitalUSD × leverage × wel / numLevels ≥ 5
→ numLevels ≤ capitalUSD × leverage × wel / 5
→ con $6: máximo 4.8 niveles por lado → ok si ATR es moderado
```

**FILUSDT** falla sistemáticamente: ATR alto (~9% del precio) → 9 niveles por lado →
notional $1.33 < $5. Necesitaría ~$23 de capital para abrir.

El sistema skippea silenciosamente los niveles con notional < $5 y hace rollback
si todos fallan (`OPEN_FAILED_NO_ORDERS`).

---

## 11. Parámetros críticos no negociables

| Parámetro | Valor | Justificación |
|---|---|---|
| `spacingPct` | 2% | Óptimo sg-08: debajo de 1.5% los fees se comen el profit |
| `atrMult` | 5 | Rango cubre ±14-28% según símbolo |
| `wel` | 0.80 | Validado en sg-16 (0.60 era subóptimo en sg-10/11) |
| `leverage` | 5x | Consistente con Pilar 1 — exposición controlada |
| `buffer` stop | 1.10 | 10% sobre liqPrice — validado en sg-15: 44 liq evitadas |
| `floorConfirmBars` | 2 | Evita reabrir en free-fall |
| `floorMaxWaitDays` | 5 | Timeout máximo NEUTRAL_WAITING |
| `minAtrPct` | 1.5% | No abrir si mercado demasiado quieto |

---

## 12. Estado de validación en producción (junio 2026)

| Componente | Estado | Detalle |
|---|---|---|
| Pool / allocation / rollback | ✅ Validado | Probado con FIL (rollback) y BNB (allocate) |
| openGrid en Binance | ✅ Validado | BNB: 8 órdenes reales con orderId |
| One-way mode | ✅ Validado | Cambiado manualmente, -2022 resuelto |
| Tick size dinámico | ✅ Validado | Cache por símbolo desde exchangeInfo |
| Notional mínimo $5 | ✅ Validado | FIL skippeado correctamente |
| symbolExists() | ✅ Validado | ATOM detectado como inexistente |
| Monitor 15min | ✅ Corriendo | Sin fills aún para dispararlo |
| checkFills + replenish | ⚠️ Pendiente | Código correcto, sin fill real todavía |
| Stop dinámico | ⚠️ Pendiente | Usa posición real de Binance, sin posición abierta aún |
| Re-anchor | ⚠️ Pendiente | Sin tocar límites todavía |
| Daily scan 00:05 ART | ⚠️ Pendiente | Primera ejecución real esta noche |
| FILUSDT | ❌ No operable | Notional insuficiente con $6 capital |
