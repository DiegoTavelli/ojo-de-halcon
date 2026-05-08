# Metodología de Investigación de Tokens

Investigamos para **decidir si operar y con qué estrategia** — no para entender el proyecto en abstracto.
El análisis técnico es la última capa, no la primera.

---

## Las 4 Capas (en orden obligatorio)

### CAPA 0 — Estructura del token (~10 min) ⭐ NUEVA — ejecutar SIEMPRE primero

Antes de analizar el pump, entender quién tiene los tokens y qué incentivos tienen.
Un token con el 50% en manos de insiders con +5,000% de ganancia NO necesita catalizador
para colapsar — la presión vendedora está garantizada por estructura.

```
□ ¿Es un token real (on-chain) o solo existe en futuros?
  → Solo futuros: sin holders reales, movimiento 100% especulativo
  → Token on-chain: tiene wallets, vesting, distribución — investigar

□ ¿Cuándo fue el TGE (Token Generation Event)?
  → <30 días: vesting reciente, insiders con posiciones frescas
  → >6 meses: parte del vesting ya circulando

□ ¿Cuál fue el precio de launch / presale?
  → Calcular: precio_actual / precio_launch = múltiplo de ganancia de insiders
  → Si múltiplo >10x: los de presale tienen incentivo enorme para vender en unlocks

□ Distribución del supply — buscar en CoinGecko / Tokenomist / whitepaper:
  → ¿Qué % tiene el equipo + investors + marketing?
    <30% combinado → distribución razonable
    30-50% → insiders dominantes, presión vendedora estructural
    >50% → token controlado por insiders → Bomb/Alpes candidato ideal

□ ¿Cuánto del supply está circulando hoy?
  → <15% circulando: precio fácilmente manipulable, reversa violenta probable
  → >50% circulando: mercado más orgánico, colapso más lento

□ ¿Hay vesting activo? ¿Hasta cuándo?
  → Buscar en tokenomist.ai/[token] o cryptorank.io/token-unlock
  → Si vesting llega hasta >12 meses: presión vendedora garantizada largo plazo
  → ¿Próximo unlock grande? → entrada antes del unlock = riesgo extra

□ ¿Hubo presale / whitelist / airdrop?
  → Presale con gran descuento → holders con +1000% esperando unlock
  → Airdrop masivo → muchos holders con costo $0 → venden ante cualquier pump
```

**Semáforo Capa 0:**
- 🟢 Equipo+investors <30%, >30% circulando, vesting casi completo → SHORT viable
- 🟡 Supply concentrado pero vesting lento → SHORT viable, colapso más gradual
- 🔴 Token <30 días de TGE + listing reciente → esperar, liquidez nueva puede sostener

**Ejemplo LAB (lección 2026-05-07):**
```
TGE: octubre 2025 | Launch: $0.07 | Precio pump: $4.95 → múltiplo +70x para presale
Equipo+investors+marketing: 50% del supply
Circulando: 7.65% (76M de 1B) — 92% bloqueado
Vesting: hasta 2027 → 18 meses más de presión vendedora
Conclusión: colapso inevitable por estructura, independiente del técnico
```

---

### CAPA 1 — Perfil del pump (~5 min)

```
□ ¿Cuánto subió y en cuánto tiempo?
  → <24h +100%: pump agresivo, distribución rápida
  → Semanas graduales: acumulación organizada, distribución más lenta

□ ¿Listing reciente en exchange grande? (Bitget, Bybit, OKX, Binance)
  → SÍ + <7 días: liquidez nueva entrando, pump puede sostenerse días
  → NO: pump más orgánico, reversión más predecible

□ ¿Market cap? (CoinGecko / CoinMarketCap)
  → <$50M micro cap: manipulable, reversiones violentas
  → $50M-$500M small cap: más predecible técnicamente
  → >$500M mid cap: necesita catalizador real para moverse

□ ¿El volumen es orgánico o concentrado?
  → Buscar en on-chain: pocos wallets con mucho volumen = coordinado
  → Volumen distribuido = FOMO orgánico

□ ¿Hay unlock de tokens próximo? (vesting de presale)
  → SÍ: presión vendedora adicional — shortear más agresivo
```

**Semáforo Capa 1:**
- 🟢 Pump sin listing reciente, micro cap, volumen concentrado → Mantis viable
- 🟡 Listing reciente <7 días → Mantis riesgoso, esperar más señales
- 🔴 Listing reciente + mid cap + volumen distribuido → no shortear

---

### CAPA 2 — Narrativa y comunidad (~10 min)

```
□ ¿Hay narrativa de sector activa?
  → AI, RWA, DePIN, Gaming, Meme — cada sector tiene ciclos distintos
  → Si el sector entero está en pump (ej. AI tokens todos subiendo)
    el token individual puede ignorar el técnico por días

□ ¿Twitter/X muestra comunidad genuina o bots/shills?
  → Pedir al usuario: capturas de últimos 10 tweets del proyecto oficial
  → Señales de comunidad genuina: debates técnicos, preguntas de uso
  → Señales de shill: solo "to the moon", reposts de precio, emojis

□ ¿Hay call channels activos empujando el token?
  → Call channels = grupos coordinados que compran y venden juntos
  → Si están activos: el pump puede extenderse artificialmente
  → Cuando el call channel "sale": caída violenta e inmediata

□ ¿El equipo postea activamente o silencio post-pump?
  → Equipo posteando durante el pump = narrativa sostenida
  → Silencio = pump sin respaldo, distribución pura
```

**Lo que pedimos al usuario cuando no tenemos acceso a Twitter:**

Claude no ve Twitter/X, Telegram ni Discord en tiempo real — esas fuentes tienen
la data más fresca (horas antes que los artículos web). El trader es los ojos ahí.

Cuando necesite data social, Claude emite una guía específica así:

```
🔍 GUÍA DE BÚSQUEDA — [TOKEN] — ejecutar en orden

PASO 1 — Investigadores on-chain (más crítico, 5 min)
  Twitter/X → buscar: "ZachXBT [TOKEN]"
  Twitter/X → buscar: "EmberCN [TOKEN]"
  Twitter/X → buscar: "Lookonchain [TOKEN]"

  Por cada resultado relevante traer:
  → Texto exacto del tweet (o captura)
  → Hora del tweet
  → Cantidad de views / RTs / likes
  → Replies más destacados (¿amplifica o defiende?)

PASO 2 — Cuenta oficial del proyecto
  Twitter/X → ir a @[handle_oficial]
  → ¿Cuándo fue el último tweet?
  → ¿Están respondiendo menciones o silencio total?
  → ¿El tono cambió antes/después del pump?

PASO 3 — Sentimiento de comunidad
  Twitter/X → buscar: "$[TOKEN]" ordenado por Reciente
  → ¿La gente está comprando, esperando rebote o saliendo?
  → ¿Hay influencers conocidos recomendándolo ahora?
  → ¿Hay posts de "estafados" o "exit scam"?

PASO 4 — Telegram / Discord (si tenés acceso)
  → Buscar el grupo oficial del token
  → ¿El equipo posteó en las últimas 24h?
  → ¿La comunidad pregunta por el precio o habla del producto?
  → ¿Hay mensajes borrados o usuarios baneados masivamente?

  Traeme capturas o texto de lo que ves — con eso completo el análisis.
```

**Por qué esto importa — la latencia de información:**

```
Twitter/X:  info aparece en minutos desde que pasa
Telegram:   info aparece en minutos
Artículos:  info aparece en horas (lo que yo puedo leer)
Análisis:   info aparece en días

→ Ejemplo LAB: ZachXBT tuiteó a las 12:42 AM del 8 mayo
  con 4,338 views. Yo me enteré horas después por artículos.
  El trader lo trajo directo → análisis completo en tiempo real.
  Esa diferencia puede ser la diferencia entre entrar en el momento
  ideal o cuando ya todos saben.
```

**Qué hacer con la info que traés:**

- Texto exacto del tweet > descripción vaga ("dice algo sobre manipulación")
- Hora y views > confirma si es viral o nicho todavía
- Replies > el sentimiento de la comunidad cripto especializada
- Capturas > mejor que texto si hay imágenes o gráficos en el tweet
- Silencio del equipo > tan importante como lo que dicen

**Semáforo Capa 2:**
- 🟢 Sin narrativa de sector, equipo silencioso, sin call channels → Mantis viable
- 🟡 Narrativa presente pero equipo activo → distribución más lenta
- 🔴 Narrativa de sector fuerte + call channels activos + equipo posteando → no shortear aún

---

### CAPA 3 — Riesgo estructural (~5 min)

```
□ ¿Concentración de wallets?
  → On-chain: si top 10 wallets tienen >50% del supply = manipulable
  → "73 wallet clusters coordinados" (SKYAI) = pump organizado

□ ¿Funding sostenido o spike puntual?
  → Funding >0.15% por más de 4h → presión vendedora mecánica
  → Funding que sube y baja → mercado indeciso

□ ¿El proyecto tiene producto real o solo roadmap?
  → Producto en producción: comunidad no vende en pánico
  → Solo roadmap: venden al primer signo de debilidad

□ ¿Supply control risk?
  → Pocos wallets pueden mover el precio a voluntad
  → Si se detecta: el pump y la caída son decisiones, no mercado
```

---

### CAPA 4 — Reputación e investigación (~10 min) ⭐ NUEVA — lección LAB 2026-05-08

La capa más poderosa para confirmar convicción en SHORT largo plazo.
Si investigadores on-chain ya denunciaron al proyecto, el colapso es prácticamente
inevitable — es cuestión de tiempo, no de "si".

```
□ ¿ZachXBT, EmberCN o Lookonchain ya investigaron el token?
  → Buscar: "ZachXBT [TOKEN]" | "EmberCN [TOKEN]" | "Lookonchain [TOKEN]"
  → ZachXBT con nombre del fundador = señal más bajista posible
  → EmberCN con wallet identificado = distribución coordinada confirmada
  → Si ninguno lo tocó aún → el pump puede estar en fase temprana

□ ¿Quién es el fundador? ¿Tiene historial?
  → Buscar nombre del founder en Twitter, LinkedIn, CrunchBase
  → Historial de proyectos anteriores fallidos = patrón serial
  → Founder anónimo sin doxxing = señal de exit scam potencial
  → Founder con nombre real pero sin respuesta a acusaciones = red flag grave
  → Ejemplo LAB: Vova Sadkov acusado por ZachXBT, leyó el mensaje y no respondió

□ ¿Algún exchange grande es holder masivo del token?
  → Buscar: "Bitget [TOKEN] holder" | "Bybit [TOKEN] supply"
  → Exchange como holder = puede manipular precio coordinado con el equipo
  → Ejemplo LAB: Bitget con $1.2B en LAB → spoofing de orderbook coordinado
  → Si el exchange más activo en el par ES holder → el orderbook no es real

□ ¿El equipo respondió a las acusaciones públicamente?
  → Respuesta detallada con datos on-chain → puede haber explicación legítima
  → Silencio total → confirma manipulación o incapacidad de refutar
  → Borrado de tweets / desaparición de redes → exit scam inminente
  → Ejemplo LAB: sin respuesta pública a ZachXBT → silencio = culpabilidad implícita

□ ¿Medios especializados ya lo categorizaron?
  → Buscar: "[TOKEN] pump dump" | "[TOKEN] manipulation" | "[TOKEN] ZachXBT"
  → CryptoTimes, CCN, Nulltx, CoinPedia: si ya titularon "collapse" o "manipulation"
    → el narrative shift ya ocurrió → institucionales no van a comprar
  → Ejemplo LAB: múltiples artículos "Lab Token Collapse Triggers Calls For Regulation"

□ ¿Hay investigación formal abierta?
  → Binance/Bybit/Bitget investigando = posible delisting futuro → colapso acelerado
  → Ejemplo RAVE: Binance y Bitget abrieron investigación → -98% inevitable
  → Regulador nacional mencionado → riesgo de freeze de wallets
```

**Semáforo Capa 4:**
- 🟢 ZachXBT lo denunció con nombre del founder + silencio del equipo → SHORT con máxima convicción
- 🟡 Wallet insider identificado pero equipo respondió → SHORT viable, colapso más lento
- 🔴 Sin investigación on-chain visible + equipo activo respondiendo → SHORT más riesgoso

**Tabla de señales por investigador:**

| Investigador | Qué significa si cubre el token |
|---|---|
| ZachXBT con nombre del founder | Manipulación confirmada al nivel más alto. Históricamente token no recupera. |
| ZachXBT con wallets sospechosas | Alta probabilidad de coordinación — monitorear respuesta del equipo |
| EmberCN con wallet identificado | Insider trading confirmado on-chain — distribución en curso |
| Lookonchain con flujo a exchanges | Smart money saliendo — pump en fase final |
| Bubblemaps con concentración >80% | Token manipulable a voluntad — no hay mercado libre |

**Ejemplo LAB (lección 2026-05-08):**
```
ZachXBT: acusó a Vova Sadkov (founder) por nombre → ofreció $10K de recompensa por evidencia
EmberCN: wallet insider $1.13M profit confirmado on-chain
Bitget:  holder masivo → orderbook no es real, es spoofing coordinado
Equipo:  silencio total ante acusaciones → no hay refutación posible
Medios:  "collapse triggers calls for regulation" en múltiples outlets

Conclusión: tesis SHORT con convicción máxima — colapso es cuestión de tiempo
```

---

## Veredicto para estrategia

| Perfil del token | Estrategia recomendada |
|---|---|
| ZachXBT denunció founder + silencio equipo | **Bomb** — máxima convicción, hold meses |
| Pump vacío, sin narrativa, micro cap | **Mantis** — entrada agresiva |
| Narrativa real pero funding >0.15% sostenido | **Mantis** — esperar RSI <45 antes de entrar |
| Listing reciente <7 días + narrativa activa | **Esperar** — puede sostenerse días |
| Call channels activos + equipo posteando | **No shortear** — distribución controlada |
| Mid cap + sector entero en pump | **No operar** — riesgo sistémico |
| ZachXBT con nombre + exchange holder masivo | **Bomb** — distribución coordinada, colapso lento pero seguro |

---

## Lección LAB (2026-05-07 + 2026-05-08)

**Sesión 07/05 — Lo que faltaba:** Capa 0 — estructura del token.
50% del supply en insiders con +6,000% de ganancia, 92% bloqueado, vesting hasta 2027.
Regla: ejecutar Capa 0 primero — si insiders tienen >10x, el colapso es estructural.

**Sesión 08/05 — Lo que faltaba:** Capa 4 — reputación e investigación.
ZachXBT acusó al founder (Vova Sadkov) por nombre con $10K de recompensa.
Bitget es holder masivo → el orderbook que veíamos era spoofing coordinado exchange-equipo.
Equipo en silencio total → sin capacidad de refutar.

**Resultado combinado:** con Capas 0 + 4 completas, la convicción en el SHORT es máxima
y el monitoreo diario es innecesario — el colapso está garantizado por estructura y reputación.
No necesitás "leer el momentum" cada hora cuando ZachXBT ya nombró al fundador.

**Regla derivada:** cuando Capa 4 da señal máxima (ZachXBT + silencio equipo) →
estrategia Bomb automática, hold pasivo, sin monitoreo activo. La tesis no cambia
a menos que el equipo refute con datos on-chain verificables.

---

## Lección SKYAI (2026-05-05)

**Lo que falló:** entramos en SHORT basados solo en técnico (RSI, funding, vol).
**Lo que faltaba:** Capa 1 y 2 — listing en Bitget reciente + 73 wallet clusters coordinados + narrativa AI activa con Binance AI Pro como viento de cola.

**Resultado:** el precio ignoró el técnico por horas adicionales porque había coordinación organizada sosteniendo el pump.

**Regla derivada:** si hay listing reciente en exchange grande (<7 días) → no activar Mantis hasta que pasen al menos 48-72h del listing. El flujo de nueva liquidez puede sostener precios técnicamente "imposibles".
