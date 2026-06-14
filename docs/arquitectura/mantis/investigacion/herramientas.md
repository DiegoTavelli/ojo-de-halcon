# Herramientas de Investigación — Mantis

Qué herramienta usar en cada momento del pipeline. Ordenadas por utilidad práctica.

---

## Herramientas disponibles directamente (Claude las ejecuta)

| Herramienta | Qué dice | Cuándo usar |
|---|---|---|
| `BinanceCustomMultiExchangeFunding` | Funding rate en Binance, Bybit, OKX, KuCoin simultáneamente | Siempre — Capa 3. Divergencia > 0.05% = alarma |
| `BinanceCustomMultiExchangePrice` | Precio en múltiples exchanges | Capa 3. Spread > 3% = soporte artificial |
| `BinanceCustomMultiChainWalletTracker` | Depósitos de wallets a CEX en múltiples chains | Capa 3. Transfers masivos hacia CEX = distribución activa |
| `BinanceCustomFuturesAnalyze` | RSI 1h/4h, funding, velas, orderbook del par | Capa técnica. Siempre antes de cualquier entrada |
| WebSearch | ZachXBT, SpecterAnalyst, medios, Tornado Cash | Capa 4. La búsqueda más importante |

---

## Herramientas web gratuitas (Claude busca, Diego valida)

### Tokenomics y supply

| Herramienta | URL | Qué buscar |
|---|---|---|
| **CoinGecko** | coingecko.com/[token] | Circulating supply, total supply, tokenomics tab |
| **CoinMarketCap** | coinmarketcap.com/currencies/[token] | FDV, market cap, tokenomics |
| **Tokenomist** | tokenomist.ai/[token] | Unlock schedule, investor allocations, vesting calendar |
| **CryptoRank Unlocks** | cryptorank.io/token-unlock | Próximos unlocks con fecha y cantidad exacta |
| **CryptoRank Token** | cryptorank.io/currencies/[token] | Historial de funding rounds, price at round |

**La búsqueda más útil en Capa 0:**
```
CoinGecko → pestaña Tokenomics del token
→ Ver: quién tiene qué porcentaje del supply
→ Ver: vesting schedule
→ Calcular: precio_actual / precio_launch = múltiplo de ganancia de insiders
```

### On-chain y wallet analysis

| Herramienta | URL | Qué buscar |
|---|---|---|
| **Bubblemaps** | bubblemaps.io/app/[chain]/[contract] | Mapa visual de wallets — detecta clustering |
| **Nansen Token God Mode** | nansen.ai (de pago, pero tiene free tier) | Smart money holders, wallet actividad reciente |
| **Etherscan** | etherscan.io/token/[contract] | Holders, transfers recientes, deployer wallet |
| **BSCScan** | bscscan.com/token/[contract] | Mismo que Etherscan para BNB Chain |

**Cómo leer Bubblemaps:**
```
Galaxy distribuida: muchas burbujas pequeñas, sin conexiones → pump orgánico posible
Superclusters: burbujas grandes conectadas entre sí → wallets coordinadas → ALARMA

Umbral: si hay burbujas conectadas > 30% del supply total → manipulable a voluntad
```

### Investigadores y noticias

| Fuente | URL / Cómo acceder | Qué buscar |
|---|---|---|
| **Binance Square** | binance.com/en/square/search?query=[TOKEN] | Posts de sleuths y medios en casi-tiempo real |
| **CoinMarketCap AI** | coinmarketcap.com/cmc-ai/[token]/latest-updates/ | Resumen de novedades recientes |
| **WebSearch general** | Via Claude | "ZachXBT [TOKEN]", "[TOKEN] manipulation", "[TOKEN] Tornado Cash" |
| **Twitter/X (Diego)** | twitter.com/search?q=[TOKEN] | ZachXBT, SpecterAnalyst, EmberCN — los más frescos |

### Pump screeners (Detección inicial)

| Herramienta | URL | Uso |
|---|---|---|
| **WunderTrading Pump Screener** | wundertrading.com/en/pump-screener | Detecta pumps en tiempo real en Binance/Bybit/Hyperliquid |
| **Binance Futures UI** | Binance → Futuros → Ganancias del día | Vista manual — qué pairs subieron > 30% en 24h |

---

## Flujo completo de investigación — paso a paso con tools

```
PASO 1 — Detección (1 min)
  Diego ve token con +30% en Binance → me dice el símbolo
  Claude ejecuta: BinanceCustomFuturesAnalyze(symbol)
  → RSI 1h, RSI 4h, funding, velas 4h, pump%

PASO 2 — Capa 0 Tokenomics (10 min)
  Claude hace WebSearch: "coinmarketcap.com [TOKEN] tokenomics"
  Claude hace WebSearch: "tokenomist.ai [TOKEN]"
  → Supply circulante, equipo%, vesting schedule, precio de launch

PASO 3 — Capa 1 Perfil del pump (5 min)
  → Ya tenemos precio actual y velas del Paso 1
  Claude hace WebSearch: "[TOKEN] listing exchange date"
  → ¿Listing reciente? ¿Market cap? ¿Catalizador?

PASO 4 — Capa 3 On-chain rápido (5 min)
  Claude ejecuta: BinanceCustomMultiExchangeFunding(symbol)
  Claude ejecuta: BinanceCustomMultiExchangePrice(symbol)
  → Divergencia de funding, spread entre exchanges

PASO 5 — Capa 4 Reputación (10 min) — la más importante
  Claude hace WebSearch: "ZachXBT [TOKEN]"
  Claude hace WebSearch: "SpecterAnalyst [TOKEN]"
  Claude hace WebSearch: "[TOKEN] manipulation"
  Claude hace WebSearch: "[TOKEN] Tornado Cash"
  Claude accede: binance.com/en/square/search?query=[TOKEN]
  → ¿Hay investigadores? ¿Nivel 1/2/3?

PASO 6 — Capa 2 Narrativa (paralelo con Paso 5)
  Diego busca en Twitter: @[oficial], "$[TOKEN]", "ZachXBT [TOKEN]"
  → ¿Equipo activo? ¿Call channels? ¿Comunidad comprando o huyendo?
  Trae capturas o texto exacto

PASO 7 — Veredicto
  Con los 6 pasos completos → semáforo final → Mantis / Bomb / No operar
```

---

## Tiempos realistas por investigación

| Escenario | Tiempo total | Blocker |
|---|---|---|
| Token con ZachXBT en primeras búsquedas | 15-20 min | La Capa 4 aparece temprano — veredicto claro |
| Token sin cobertura — investigación completa | 30-40 min | Capa 0 (tokenomics) toma más tiempo |
| Token nuevo sin datos en CMC/Tokenomist | 45-60 min | Hay que ir a whitepaper y fuentes primarias |

---

## Lo que NO podemos automatizar (por ahora)

Estas cosas requieren ojos humanos o acceso a plataformas con auth:

- Twitter/X en tiempo real (necesita login)
- Telegram / Discord del proyecto
- Nansen completo (de pago)
- Bubblemaps para chains poco comunes (a veces no tiene el contrato)
- Conversaciones privadas o leaks (lo que a veces logra ZachXBT con bounties)

Por eso el modelo de trabajo es: Claude investiga lo que puede automatizar,
Diego cubre las fuentes sociales en tiempo real.
