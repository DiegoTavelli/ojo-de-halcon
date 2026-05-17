# LABUSDT — Bomb | Activa desde 2026-05-02

> Estrategia: **Bomb** (SHORT de convicción máxima, sin SL, hold pasivo meses)
> Investigación completa: `docs/analisis-mercado/investigacion-tokens/LABUSDT/investigation-summary-2026-05-11.md`

---

## Estado de la posición

```
Par:        LABUSDT SHORT
Entry:      $2.4135  (promediada: entrada original $1.6376 + promedio $3.20)
Qty:        1296
Leverage:   7x  CROSS
Liq:        $6.6257
TP:         $0.50  — algoId: 3000001478527498 (TAKE_PROFIT_MARKET, MARK_PRICE)
SL:         ninguno — diseño Bomb
ATH:        ~$5.71 (11 mayo 2026, spike coordinado)
```

---

## Protocolo de monitoreo — "validá momentum / datos frescos / cómo lo ves"

Cuando Diego pide datos frescos sobre LABUSDT, ejecutar **siempre en este orden**:

### 1. Funding multi-exchange
```
BinanceCustomMultiExchangeFunding(LABUSDT)
```
Leer: divergencia KuCoin vs Bybit, nivel Bitget, nivel Gate. Comparar con tabla histórica abajo.

### 2. Net flow spot real
```
BinanceCustomMultiExchangeNetFlow(LABUSDT, limit=100)
```
Leer: neto comprador/vendedor en Gate y Bitget. Distribución activa = sell > buy.

### 3. Datos Binance (precio, RSI, OI, MACD)
```
BinanceCustomFuturesAnalyze(LABUSDT)
```
Leer: RSI 1h (>70 = spike artificial, <35 = agotamiento bajista), OI (si sube en spike = nuevos longs atrapados), MACD.

### 4. Spot OB presión
```
BinanceCustomMultiExchangeSpot(LABUSDT)
```
Leer: qué exchange tiene más volumen (= canal de distribución principal), bid/ask ratio.

### 5. Noticias (al inicio de sesión o si hay evento)
```
WebSearch: "ZachXBT LAB" | "LABUSDT Binance investigation" | "LAB token"
```

### Reporte estándar a generar

```
=== LABUSDT BOMB — snapshot ===

💰 Precio:    $X.XX  (entry $2.4135 | liq $6.6257 | buffer X%)

📡 FUNDING:
   KuCoin:  X.XXXX%   [soporte primario — crítico si cae <0.06%]
   Bitget:  X.XXXX%   [soporte secundario — crítico si cae <0.08%]
   Gate:    X.XXXX%   [canal distribución — funding alto = retail atrapado]
   Binance: X.XXXX%   [referencia — siempre neutro ~0.005%]
   Bybit:   X.XXXX%   [negativo = shorts cobrando = soporte soltado]
   Divergencia: X.XX% [>0.10% = coordinación activa]

📤 NET FLOW SPOT (últimos 100 trades):
   Gate:   buy $XXK | sell $XXK | net $XXK [🔴 distribución / 🟢 compra]
   Bitget: buy $XXK | sell $XXK | net $XXK
   Total:  net $XXK

📊 BINANCE:
   RSI 1h: XX  | MACD: positivo/negativo
   OI: $XXM    | Vol 24h: $XXXM
   Precio índice: $X.XX

🚨 ALERTAS ACTIVAS:
   [ninguna / lista de alertas si las hay]

📌 VEREDICTO: [distribuyendo / sosteniendo / soltando soporte / spike artificial]
```

---

## Mapa de roles por exchange

| Exchange | Rol | Señal de salida |
|----------|-----|----------------|
| KuCoin | Soporte perpetuos principal | Funding < 0.06% |
| Bitget | Soporte secundario + distribución | Funding < 0.08% |
| Gate | Canal principal de venta spot | Outflow achicando = terminaron |
| Binance | Piso artificial + legitimidad | Funding siempre ~0.005% |
| Bybit/OKX | Abandonaron la coordinación | Funding negativo = ya soltaron |

---

## Indicadores de colapso (en orden de importancia)

```
1. KuCoin funding < 0.06%          → soporte primario soltando
2. Bitget funding < 0.08%          → soporte secundario terminando
3. Gate spot outflow achicando      → distribución completa
4. Investigación formal Binance/Bitget → colapso vertical posible (-95% en 48h, precedente RAVE)
5. Wallets insider depositando a CEX on-chain
6. BNB flows Bitget 3 ↔ Bitget 35 → cero = ganancia extraída
```

---

## Mecanismo del pump (cómo operan los insiders)

**Ciclo intra-día detectado:**
1. Precio en rango de consolidación → distribución spot tranquila (Gate principal)
2. Justo antes/durante funding reset → spike artificial para quemar shorts + atrapar longs
3. Nuevos longs entran pagando funding alto → insiders cobran ese funding
4. Funding se desinfla rápido (en <1h) → precio vuelve al rango
5. Repetir — cada ciclo deja el piso un poco más alto (escalado gradual del pump)

**Distribución sin mover tokens on-chain:**
- Insider depositó LAB a Bitget en abril → Bitget actúa como contraparte interna
- Retail compra LAB con USDT → Bitget actualiza ledger interno, tokens no salen de BSC
- USDT fluye a insiders internamente → zero on-chain transfers a pesar de $22M+ vol diario
- Bitget cerró depósitos LAB → controla exactamente cuánto circula fuera

---

## Niveles clave

| Precio | Significado |
|--------|-------------|
| $6.6257 | Liquidación — único límite hard de la posición |
| $5.71 | ATH actual (spike 11 mayo) |
| $5.50 | Alerta — nuevo ATH, reevaluar tesis |
| $4.88 | Soporte reciente (consolidación 11 mayo) |
| $3.00 | Soporte técnico importante |
| $2.4135 | Entry promediada (breakeven) |
| $2.00 | Soporte crítico — ruptura = cascade posible |
| $0.50 | TP activo |

---

## Comparación histórica

| Token | ATH | Colapso | Tiempo | Catalizador |
|-------|-----|---------|--------|-------------|
| RAVEUSDT | $27.94 | -95% | 48h | Investigación Binance+Bitget formal |
| SIRENUSDT | $3.83 | -93% | semanas | Distribución gradual |
| LABUSDT | ~$5.71 | en curso | — | — |

---

## Historial de funding (referencia para comparar)

```
Fecha/hora (ART)    KuCoin    Bitget    Gate      Binance   Bybit
─────────────────────────────────────────────────────────────────
10-may 22:30        0.1510%   0.1296%   0.1217%   0.0218%   0.005%  ← pico máximo coordinado
11-may 04:00        0.1229%   0.0997%   0.0532%   0.009%    0.005%  ← mínimo madrugada
11-may sesión mañana -0.0275% 0.0505%   0.0260%   0.005%   -0.0152% ← KuCoin negativo
11-may spike 16UTC  -0.0250%  0.1182%   0.2259%   0.005%   -0.0325% ← spike recargó Gate/Bitget
11-may post-spike   -0.0242%  0.0176%   0.0297%   0.005%   -0.0325% ← desinfló en <1h
```

---

## Notas de sesión 2026-05-11

- ATH real confirmado ~$5.71 (spike coordinado al funding reset de 16:00 UTC)
- OI saltó de $104M → $110M durante el spike (+$6M longs nuevos atrapados)
- Patrón intra-día confirmado: spike en funding reset → distribución en rango → repetir
- Gate dominante como canal spot: 58% del volumen combinado, -$390K outflow 1h (pico)
- KuCoin giró negativo (-0.0275%) → soporte primario soltado parcialmente
- Muros de venta masivos en OB: $5.3 (1.33M LAB), $5.5 (894K), $5.4 (637K)
- Tornado Cash: 911 ETH depositados por wallets del equipo (fuente: Foresight News 7 mayo)
- ZachXBT: bounty $10K activo, posts de LAB eliminados de su X
- Tool nuevo disponible: `BinanceCustomMultiExchangeNetFlow` — net flow real Gate+Bitget
