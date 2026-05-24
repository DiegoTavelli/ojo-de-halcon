# ðŸ”ï¸ Alpes â€” SHORT en Techo de Pump/Dump

Estrategia de posiciÃ³n larga (dÃ­as/semanas) que entra en SHORT cerca del ATH de tokens
con perfil pump/dump confirmado. Usa la detecciÃ³n tÃ©cnica de Mantis como herramienta,
pero opera en timeframe y lÃ³gica completamente distintos.

**Mantis:** entra en el agotamiento del pump, sale en horas/dÃ­as, capital activo.
**Alpes:** entra en el techo del pump, hold semanas, capital pasivo con SL sobre ATH.

---

## Dos variantes segÃºn el patrÃ³n del token

### ðŸ”ï¸ Alpes Largo â€” pump de dÃ­as (LAB, SIREN, RAVE)

Token con algo detrÃ¡s (narrativa, producto, equipo activo). El pump dura 2-5 dÃ­as,
hay mÃºltiples picos intermedios, el colapso es gradual con rebotes.

- Detector: Mantis scanner â€” tiene tiempo de capturar el agotamiento
- Hold: semanas
- Ejemplo: LAB, SIREN, RAVE

### âš¡ Alpes RÃ¡pido â€” diente de sierra (MOODENG, PNUT)

Meme puro sin producto. El pump explota en horas post-listing y hace pico el dÃ­a 2-3.
No hay tiempo para esperar el scanner â€” hay que reaccionar con alerta manual.

- Detector: alerta de precio en Binance app (+150% desde listing)
- Hold: dÃ­as (colapso mÃ¡s rÃ¡pido que en Largo)
- Ejemplo: MOODENGUSDT, PNUTUSDT

---

## Filtro de token â€” cuÃ¡l variante aplicar

```
Â¿Tiene producto real / equipo pÃºblico / narrativa de sector?
  SÃ â†’ Alpes Largo (mÃ¡s tiempo, mÃ¡s anÃ¡lisis, Mantis detecta)
  NO â†’ Alpes RÃ¡pido (meme puro, reacciÃ³n en horas, alerta manual)

SeÃ±ales de meme puro (candidato Alpes RÃ¡pido):
  â–¡ Nombre absurdo (animal, meme de internet, chiste viral)
  â–¡ Sin whitepaper tÃ©cnico real
  â–¡ Equipo anÃ³nimo sin historial
  â–¡ Sin cÃ³digo en GitHub o repo vacÃ­o
  â–¡ Comunidad 100% especulativa ("to the moon", solo emojis)
  â–¡ Listing sorpresivo en Binance/Bybit sin previo aviso
```

---

## ALPES LARGO â€” Flujo completo

### FASE 0 â€” Watchlist previa (dÃ­as antes del pump)

Identificar el token ANTES de que explote:

```
â–¡ Supply concentrado (top wallets >60%)
â–¡ Catalizador de fecha fija anunciado (listing, app, partnership)
â–¡ Narrativa de moda sin diferenciador real (AI, RWA, meme)
â–¡ Sin producto maduro en producciÃ³n
â–¡ Founders con historial dudoso o anÃ³nimos
```

â†’ Agregarlo a `docs/analisis-mercado/investigacion-tokens/watchlist-pump-dump.md`
â†’ Poner alerta de precio en Binance para cuando empiece a moverse

---

### FASE 1 â€” DetecciÃ³n del pump (+50% o mÃ¡s)

Token empieza a explotar. Aplicar las 3 capas completas:

```
Capa 1: Â¿Listing reciente <7 dÃ­as?  â†’ esperar 48-72h antes de evaluar ATH
Capa 2: Â¿Call channels activos?     â†’ no entrar, distribuciÃ³n controlada aÃºn
Capa 3: Â¿Funding sostenido >0.08%? â†’ seÃ±al positiva para el short
```

Si Capa 1 o 2 tienen seÃ±al roja â†’ observar pero no entrar todavÃ­a.

---

### FASE 2 â€” ConfirmaciÃ³n de ATH (la pieza clave)

Usar Mantis como detector tÃ©cnico, pero esperar que se cumplan
**al menos 4 de estas 6 seÃ±ales** antes de entrar:

```
â–¡ Catalizador ya ejecutado (app lanzada, listing live, anuncio publicado)
â–¡ Volumen de la vela del pico = mÃ¡ximo histÃ³rico del token
â–¡ Funding >0.10% por 3+ perÃ­odos consecutivos (8h cada uno)
â–¡ Insider selling on-chain detectado (EmberCN, ZachXBT, Lookonchain)
â–¡ RSI 1h >80 en el pico
â–¡ CaÃ­da inmediata post-pico >15% en menos de 4h (confirma que ese fue el techo)
```

Si 4+ seÃ±ales â†’ ese es el ATH del movimiento. Momento de entrada.

**La seÃ±al mÃ¡s poderosa:** la Ãºltima â€” caÃ­da >15% post-pico confirma que el mercado
ya rechazÃ³ ese nivel. Entrar en el primer rebote despuÃ©s de esa caÃ­da.

---

### FASE 3 â€” Entrada

```
Tipo:      SHORT MARKET o LIMIT en zona del primer rebote post-ATH
Capital:   $100 margen por operaciÃ³n (fijo)
Leverage:  3x â€” el tiempo es el edge, no el apalancamiento
SL:        ATH Ã— 1.025 (inamovible â€” nunca porcentual desde entry)
TP:        entry Ã— 0.30 (âˆ’70% desde entrada, basado en patrÃ³n histÃ³rico)
           Ajustar si hay soporte fuerte visible antes
```

**Ejemplo LAB (retrospectiva):**
```
ATH:    $3.83  (2 mayo 2026)
Entry:  $3.70  (primer rebote post-dump inicial)
SL:     $3.83 Ã— 1.025 = $3.926
TP:     $3.70 Ã— 0.30  = $1.11
Margen: $100 Ã— 3x = $300 notional
Qty:    ~81 LAB
Ganancia al TP: 81 Ã— ($3.70 - $1.11) = ~$210 (+210% sobre margen)
Funding 4 semanas: ~$8 (tolerable)
```

---

### FASE 4 â€” Hold pasivo

```
Sin mirarlo diariamente.
Sin mover el SL.
Sin mover el TP.
El colapso viene solo â€” el patrÃ³n histÃ³rico lo confirma.
```

Si el precio rebota 20-30% en el camino â†’ normal (patrÃ³n SIREN/RAVE).
No cerrar en los rebotes intermedios.

**La Ãºnica excepciÃ³n para cerrar antes del TP:**
Noticia de catalizador nuevo real (listing en Binance, partnership tier-1 confirmado).
En ese caso evaluar con las 3 capas si la tesis cambiÃ³.

---

## ALPES RÃPIDO â€” Flujo completo

### FASE 0 â€” Detectar listing nuevo en Binance

```
Fuente: @BinanceAlerts en Twitter / Binance Announcements
SeÃ±al:  nuevo listing de token meme en Binance Futures
AcciÃ³n: verificar que es meme puro (filtro arriba)
        poner alerta en Binance app al +150% desde precio de listing
```

---

### FASE 1 â€” Alerta suena (+150% en horas)

```
AcciÃ³n inmediata â€” validar en 5 minutos con BinanceCustomFuturesAnalyze:
  â–¡ RSI 1h >78
  â–¡ Funding >0.08%
  â–¡ Vol 15m cayendo vs vela del pico
  â–¡ 2+ velas 15m rojas desde el pico

Si 3 de 4 â†’ entrada inmediata sin esperar Mantis score
```

---

### FASE 2 â€” Entrada

```
Tipo:      SHORT MARKET
Capital:   $100 margen (fijo)
Leverage:  3x
SL:        pico_detectado Ã— 1.025
TP:        entry Ã— 0.40 (âˆ’60% â€” colapso mÃ¡s rÃ¡pido en memes puros)
```

**Ejemplo MOODENG (referencia):**
```
Listing Binance â†’ pump +200% en 48h
Alerta suena â†’ RSI 82, funding 0.09%, velas rojas
Entry ~$0.045
SL:  $0.046
TP:  $0.018  (âˆ’60%)
Hold: 3-7 dÃ­as
```

---

### FASE 3 â€” Hold corto

```
Memes puros colapsan mÃ¡s rÃ¡pido â€” no necesitan semanas.
Monitorear cada 2 dÃ­as, no cada hora.
Si no llega al TP en 2 semanas â†’ evaluar cierre manual.
```

---

## ParÃ¡metros comparados

| Variable | Alpes Largo | Alpes RÃ¡pido |
|---|---|---|
| Token tipo | Narrativa/producto | Meme puro |
| Detector | Mantis scanner | Alerta manual +150% |
| SeÃ±ales requeridas | 4 de 6 | 3 de 4 |
| Capital | $100 margen | $100 margen |
| Leverage | 3x | 3x |
| SL | ATH Ã— 1.025 | pico Ã— 1.025 |
| TP | âˆ’70% desde entry | âˆ’60% desde entry |
| Hold esperado | Semanas | DÃ­as |
| Capas 1/2/3 | Obligatorio | Solo Capa 1 (listing check) |

---

## Casos de referencia

| Token | Variante | ATH/Pico | Entry ideal | TP | Resultado |
|---|---|---|---|---|---|
| RAVEUSDT | Largo | $27.94 | ~$25 | $8 | âˆ’95% â†’ TP âœ… |
| SIRENUSDT | Largo | $3.83 | ~$3.50 | $1.05 | âˆ’93% â†’ TP âœ… |
| LABUSDT | Largo | $4.588 (pump2) | $2.4135 promediada | $0.20 | En curso (sesiÃ³n 2026-05-06) |
| MOODENGUSDT | RÃ¡pido | pico 48h | post-pico | âˆ’60% | referencia |
| PNUTUSDT | RÃ¡pido | pico 48h | post-pico | âˆ’60% | referencia |

### âš ï¸ LecciÃ³n crÃ­tica LAB â€” segundo pump (2026-05-06)

LAB tuvo DOS ciclos de pump. El primero fue $0.20 â†’ $3.83 (pump1, 2 mayo).
El segundo fue $1.39 â†’ $4.588 (pump2, 5-6 mayo) â€” inesperado, con catalizador real (app lanzada).

```
QuÃ© pasÃ³:
  - Entry original: $1.6376 (subÃ³ptima, en rebote â€” no en ATH)
  - Segundo pump elevÃ³ precio a $4.588 â†’ posiciÃ³n bajo agua severa
  - Se promediÃ³ a $2.4135 con capital Pilar 1 (violaciÃ³n de protocolo)
  - Liq final: $6.6625 (margen cross de toda la cuenta)

Lecciones:
  1. En Alpes Largo con producto real â†’ puede haber segundo pump con catalizador nuevo
  2. Entrar en rebote (no en ATH) â†’ margen de error muy pequeÃ±o si hay segundo pump
  3. No promediar con capital Pilar 1 â†’ mezcla de pilares = pÃ©rdida de estructura
  4. SeÃ±al de distribuciÃ³n activa â‰  colapso inmediato â†’ puede durar dÃ­as
  5. Funding alto (0.22%) sostenido = presiÃ³n acumulada, pero no timing exacto

Regla reforzada: Alpes solo se entra CERCA DEL ATH CONFIRMADO, nunca en el rebote.
Si la posiciÃ³n va contra, el protocolo no contempla promediar â€” solo agregar margen hasta
alejar la liq, o cerrar con pÃ©rdida limitada.
```

---

## Diferencia con Mantis

| | Mantis | Alpes Largo | Alpes RÃ¡pido |
|---|---|---|---|
| Objetivo | Agotamiento tÃ©cnico | Techo confirmado | Listing pump |
| Timeframe | Horas / 1-2 dÃ­as | Semanas | DÃ­as |
| Capital | Variable por score | $100 fijo | $100 fijo |
| Leverage | 7x | 3x | 3x |
| GestiÃ³n | Activa (watcher) | Pasiva | Semi-pasiva |
| Detector | Scanner autÃ³nomo | Mantis manual + 6 seÃ±ales | Alerta precio |

---

## Lo que usa de Mantis

- `BinanceCustomFuturesAnalyze` â†’ RSI, funding, velas, orderbook
- Concepto de SL estructural sobre el pump_high
- Score de seÃ±ales como referencia (no espera â‰¥7 automÃ¡tico)

Lo que NO usa: el scanner autÃ³nomo, el motor NestJS, el colibri-guard.
Alpes es manual y pasivo por diseÃ±o.

---

## Seguimiento pasivo â€” alertas estructurales

Una vez identificado el candidato (pump confirmado, en watchlist), no hay que mirarlo a diario.
En cambio, poner 3 alertas de precio en Binance app y avisar a Claude cuando suene alguna.

### CÃ³mo calcular las alertas

```
Tomar el pico detectado como referencia (no el precio actual):

  ALERTA â†‘ PUMP CONTINÃšA  = pico Ã— 1.13   â†’ nuevo ATH, pump no terminÃ³, esperar mÃ¡s
  ALERTA â†“ TECHO POSIBLE  = pico Ã— 0.84   â†’ caÃ­da -16%, posible confirmaciÃ³n de ATH
  ALERTA â†“ COLAPSO INICIO = pico Ã— 0.67   â†’ caÃ­da -33%, colapso en curso, evaluar entrada
```

### QuÃ© hacer cuando suena cada alerta

| Alerta | AcciÃ³n |
|---|---|
| â†‘ Pump continÃºa | Avisar a Claude â€” reevaluar si el pico anterior fue el ATH o si hay uno nuevo |
| â†“ Techo posible | Avisar a Claude â€” analizar las 6 seÃ±ales de confirmaciÃ³n de ATH |
| â†“ Colapso inicio | Avisar a Claude â€” evaluar entrada Alpes si no se entrÃ³ antes |

### Ejemplo FHEUSDT (2026-05-05)

```
Pico detectado: $0.0371

  â†‘ $0.0420  â†’ pump continÃºa, nuevo ATH
  â†“ $0.0310  â†’ techo posible, analizar seÃ±ales
  â†“ $0.0250  â†’ colapso iniciado, evaluar entrada SHORT
```

**Regla:** no hacer nada hasta que suene una alerta. Cuando suena â†’ avisar a Claude con el sÃ­mbolo y cuÃ¡l alerta sonÃ³.

---

## Ãšltima actualizaciÃ³n: 2026-05-05

