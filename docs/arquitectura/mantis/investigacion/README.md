# Framework de Investigación — Mantis

Antes de cualquier decisión de entrada (Mantis o Bomb), ejecutar estas 4 capas en orden.
No saltear capas. El orden importa: si la Capa 0 o la Capa 4 dan rojo, el análisis técnico
de capas posteriores es irrelevante.

La meta de la investigación no es entender el proyecto — es responder una pregunta:
**¿Puede este token subir 50-100% más antes de caer, o el pump ya terminó?**

---

## Las 4 Capas

### CAPA 0 — Tokenomics (~10 min) ⭐ Ejecutar primero siempre

La estructura del token determina si el pump puede ser sostenido artificialmente.
Un token con el 80% en manos de insiders con +1000% de ganancia NO necesita
manipulación activa para ser peligroso — la presión vendedora es estructural.

**Qué buscar:**

| Pregunta | Fuentes | Señal roja |
|---|---|---|
| ¿Cuándo fue el TGE? | CoinGecko / CoinMarketCap | < 30 días → vesting reciente |
| ¿Cuál fue el precio de presale/launch? | Whitepaper / CryptoRank | Múltiplo > 10x en precio actual |
| ¿Qué % tienen equipo + investors? | Tokenomist / CoinGecko tokenomics | > 40% combinado |
| ¿Qué % está circulando hoy? | CoinGecko (circulating / total supply) | < 15% circulando |
| ¿Hay vesting activo? ¿Hasta cuándo? | tokenomist.ai / cryptorank.io/token-unlock | Vesting > 12 meses pendiente |
| ¿Próximo unlock grande? | CryptoRank unlock calendar | Unlock en < 30 días = riesgo extra |

**Semáforo Capa 0:**
- 🟢 Supply > 40% circulando, equipo+investors < 30%, TGE > 6 meses
- 🟡 Supply 15-40% circulando, concentrado pero vesting lento
- 🔴 Supply < 15% circulando + equipo controla > 50% + vesting activo → NO Mantis

**Ejemplo LAB:**
```
TGE: oct 2025 | Launch: $0.07 | Precio pump: $4.95 → +70x para insiders de presale
Equipo+investors: 50% del supply | Circulando: 7.65% | Vesting hasta 2027
→ ROJO absoluto. La caída es estructural, el timing es impredecible. Solo Bomb.
```

---

### CAPA 1 — Perfil del Pump (~5 min)

Entender la velocidad, magnitud y catalizador del pump.
Un pump gradual (semanas) indica acumulación organizada — distribución más lenta.
Un pump explosivo (< 24h) indica distribución rápida o FOMO puro.

**Qué buscar:**

| Pregunta | Fuentes | Señal |
|---|---|---|
| ¿Cuánto subió y en cuánto tiempo? | Binance velas 4h | < 24h y > 100% = agresivo, distribución rápida |
| ¿Listing reciente en exchange grande? | CoinGecko / CoinMarketCap | < 7 días → liquidez nueva, esperar |
| ¿Market cap? | CoinGecko | < $50M = manipulable, > $500M = necesita catalizador real |
| ¿Volumen concentrado o distribuido? | On-chain / Nansen | Pocos wallets = coordinado |
| ¿Unlock próximo de presale? | CryptoRank unlocks | SÍ = presión extra, más agresivo |

**Semáforo Capa 1:**
- 🟢 Pump sin listing reciente, micro cap, volumen concentrado, sin unlock próximo
- 🟡 Listing < 7 días o mid-cap — Mantis riesgoso, esperar
- 🔴 Listing reciente + mid/large cap + volumen distribuido → no shortear

**El patrón de días previos:** en general estos tokens vienen subiendo 2-5 días
antes de que se vuelvan obvios. El pump "del día" suele ser el último tramo,
no el primero. Verlos en Binance con +30-40% suele coincidir con el plateau o inicio de distribución.

---

### CAPA 2 — Narrativa y Contexto (~10 min)

Determina si hay una historia que justifique que compradores nuevos sigan entrando.
Si hay narrativa activa fuerte, el pump puede extenderse días aunque el técnico grite "vendido".

**Qué buscar:**

| Pregunta | Fuentes | Señal roja |
|---|---|---|
| ¿Hay narrativa de sector activa? | Crypto Twitter / noticias | AI, RWA, DePIN en bloom = pump puede continuar |
| ¿El equipo postea activamente? | Twitter oficial del proyecto | Silencio post-pump = distribución pura |
| ¿Hay call channels empujando el token? | Telegram / comunidades | SÍ = pump puede extenderse hasta que "salgan" |
| ¿Hay catalizador concreto próximo? | Blog proyecto / roadmap | Si se anuncia algo → el pump espera ese evento |

**Señal poderosa — Roadmap post-acusación:**
Si el equipo publica roadmap con fechas concretas DESPUÉS de recibir acusaciones
de manipulación → es señal de que están comprando tiempo para distribuir el resto,
no de que el proyecto está sano. Más específico el roadmap post-acusación = más sospechoso.

**Semáforo Capa 2:**
- 🟢 Sin narrativa de sector, equipo silencioso, sin call channels
- 🟡 Narrativa presente pero equipo activo — distribución más lenta
- 🔴 Narrativa de sector fuerte + call channels activos → no shortear aún

---

### CAPA 3 — Riesgo On-Chain (~5 min)

Verificación rápida de señales on-chain que confirman manipulación activa en curso.

**Qué buscar:**

| Señal | Tool | Umbral de alarma |
|---|---|---|
| Concentración de wallets | Bubblemaps / Nansen Token God Mode | Top 10 wallets > 50% = manipulable |
| Funding multi-exchange | `BinanceCustomMultiExchangeFunding` | Divergencia > 0.05% entre exchanges |
| Precio vs precio en exchanges | `BinanceCustomMultiExchangePrice` | Spread > 3% = soporte artificial en algún exchange |
| Depósitos a CEX | `BinanceCustomMultiChainWalletTracker` | Transferencias grandes a CEX = distribución activa |
| Funding sostenido | Binance API | > 0.15% por más de 4h = presión bajista mecánica |

**Patrones coordinados confirmados (casos reales):**
- Misma cantidad exacta en 3+ wallets simultáneamente → operación profesional coordinada (LAB: 3 wallets × 714,300 LAB exactos)
- Exchange como holder masivo del par → orderbook no es libre (LAB: Bitget con $1.2B en LAB)
- Funding divergente entre exchanges → uno absorbe ventas para no mover el precio en el principal (LAB: KuCoin 0.1168% vs Binance 0.005%)

**Semáforo Capa 3:**
- 🟢 Distribución razonable, funding bajo o negativo (ver Capa 4 si negativo), sin divergencia multi-ex
- 🟡 Concentración alta pero sin exchange cómplice identificado
- 🔴 Exchange cómplice + wallets coordinadas + funding divergente → manipulación activa confirmada

---

### CAPA 4 — Reputación e Investigadores On-Chain (~10 min) ⭐ La más poderosa

Si investigadores independientes ya expusieron el token, el colapso es prácticamente
inevitable. La pregunta no es "si cae" sino "cuándo" — y eso determina Mantis vs Bomb.

**Pipeline de búsqueda — en este orden:**

```
1. WebSearch:   "ZachXBT [TOKEN]"
2. WebSearch:   "SpecterAnalyst [TOKEN]"
3. WebSearch:   "EmberCN [TOKEN]"
4. WebSearch:   "[TOKEN] manipulation"
5. WebSearch:   "[TOKEN] Tornado Cash"
6. Binance Square: binance.com/en/square/search?query=[TOKEN]
7. CoinMarketCap AI: coinmarketcap.com/cmc-ai/[token]/latest-updates/
```

**Tabla de investigadores:**

| Investigador | Foco principal | Significado de cobertura |
|---|---|---|
| **ZachXBT** con nombre del founder | Manipulación CEX, bounties, founders | Señal más bajista disponible. Históricamente el token no recupera. |
| **ZachXBT** con wallets sospechosas | Coordinación de mercado | Alta probabilidad — monitorear respuesta del equipo |
| **SpecterAnalyst** | Supply concentrado, rol del CEX en el pump | Amplifica ZachXBT. Confirma coordinación exchange-equipo |
| **EmberCN** con wallet identificado | Profit tracking on-chain, insider wallets | Insider trading confirmado — distribución en curso |
| **Lookonchain** con flujo a CEX | Movimientos de whales, depósitos masivos | Smart money saliendo — pump en fase final |
| **Bubblemaps** concentración > 80% | Mapa visual de wallets | Token manipulable a voluntad — no hay mercado libre |

**Regla de amplificación (niveles de convicción):**
```
1 sleuth flaggea             → watchlist, esperar más señales → Mantis posible
2 sleuths coinciden          → Nivel 2, priorizar investigación → Bomb candidato
3+ sleuths o medios cubren   → Nivel 3, colapso garantizado → Bomb con máxima convicción
```

**Señales adicionales en Capa 4:**

```
□ ¿El equipo respondió las acusaciones?
  Respuesta con datos on-chain verificables → Nivel 1, esperar
  Silencio total → confirma manipulación (LAB: sin respuesta a ZachXBT)
  Borrado de redes → exit scam inminente

□ ¿Hay Tornado Cash?
  Cualquier cantidad → el equipo está borrando rastro → plan de salida activo
  (LAB: 911 ETH en Tornado Cash confirmados)

□ ¿Exchange como holder masivo?
  Si el exchange más activo en el par ES holder → orderbook no es real
  (LAB: Bitget con $1.2B en LAB → spoofing coordinado)

□ ¿Hay investigación formal (Binance, SEC, DOJ)?
  SÍ → colapso acelerado (RAVE: -98% en 48h tras investigación de Binance y Bitget)
```

**Semáforo Capa 4:**
- 🟢 Sin cobertura de investigadores → Mantis viable si capas 0-3 ok
- 🟡 1 sleuth sin nombre del founder → watchlist, esperar
- 🔴 ZachXBT con nombre + silencio equipo → Bomb automática, NO Mantis
- ⛔ Tornado Cash + exchange cómplice + ZachXBT → máxima convicción, hold meses

---

## Veredicto final — tabla de decisión

| Perfil resultante de las 4 capas | Estrategia |
|---|---|
| 🟢🟢🟢🟢 Pump orgánico, float razonable, sin investigadores, técnico sobreextendido | **Mantis** — entrada por agotamiento RSI |
| 🟢🟡🟢🟢 Listing reciente pero técnico claro y sin manipulación | **Esperar 48-72h** post-listing, luego Mantis |
| 🟡🟡🟡🟡 Señales mixtas, algo concentrado pero sin convicción | **Esperar ATH confirmado** → Bomb pequeño |
| 🔴🟢🔴🔴 ZachXBT + CEX cómplice + supply concentrado | **Bomb desde ATH** — sin Mantis |
| 🔴🔴🔴🔴 Todo rojo: Tornado Cash + silencio + exchange cómplice | **Bomb máxima convicción** — hold meses sin monitoreo |
| Cualquiera con funding negativo | **No operar** — quien shortea paga |
| Cualquiera con call channels activos + equipo posteando | **No operar** — distribución controlada en curso |

---

## Lo que Diego investiga — Lo que Claude investiga

La información más fresca (horas antes que los artículos) está en Twitter/X, Telegram
y Discord. Claude no accede en tiempo real. La división es:

**Claude ejecuta:**
- WebSearch con términos específicos (ZachXBT, SpecterAnalyst, manipulation)
- `BinanceCustomMultiExchangeFunding` — divergencia de funding
- `BinanceCustomMultiExchangePrice` — spread entre exchanges
- `BinanceCustomMultiChainWalletTracker` — depósitos a CEX
- Tokenomist / CryptoRank / CoinGecko a través de web

**Diego trae:**
- Capturas de Twitter: últimos tweets de ZachXBT, EmberCN sobre el token
- Capturas de la cuenta oficial del proyecto (¿silencio o activos?)
- Sentimiento de comunidad en X: "¿están comprando o huyendo?"
- Si hay Telegram del proyecto: ¿el equipo posteó en las últimas 24h?

**Guía de búsqueda que Claude emite cuando necesita info social:**

```
🔍 GUÍA [TOKEN] — ejecutar en orden

1. Twitter/X → "ZachXBT [TOKEN]" → traer texto + hora + views
2. Twitter/X → @[handle_oficial] → ¿último tweet cuándo? ¿responden?
3. Twitter/X → "$[TOKEN]" ordenado por Reciente → ¿comprando o huyendo?
4. Telegram oficial → ¿posteó el equipo en 24h? ¿hay preguntas de "¿qué pasa?"

Formato: texto exacto > descripción vaga | hora + views > solo "lo vi"
```
