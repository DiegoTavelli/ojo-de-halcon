# 🏔️ Alpes — SHORT en Techo de Pump/Dump

Estrategia de posición larga (días/semanas) que entra en SHORT cerca del ATH de tokens
con perfil pump/dump confirmado. Usa la detección técnica de Mantis como herramienta,
pero opera en timeframe y lógica completamente distintos.

**Mantis:** entra en el agotamiento del pump, sale en horas/días, capital activo.
**Alpes:** entra en el techo del pump, hold semanas, capital pasivo con SL sobre ATH.

---

## Dos variantes según el patrón del token

### 🏔️ Alpes Largo — pump de días (LAB, SIREN, RAVE)

Token con algo detrás (narrativa, producto, equipo activo). El pump dura 2-5 días,
hay múltiples picos intermedios, el colapso es gradual con rebotes.

- Detector: Mantis scanner — tiene tiempo de capturar el agotamiento
- Hold: semanas
- Ejemplo: LAB, SIREN, RAVE

### ⚡ Alpes Rápido — diente de sierra (MOODENG, PNUT)

Meme puro sin producto. El pump explota en horas post-listing y hace pico el día 2-3.
No hay tiempo para esperar el scanner — hay que reaccionar con alerta manual.

- Detector: alerta de precio en Binance app (+150% desde listing)
- Hold: días (colapso más rápido que en Largo)
- Ejemplo: MOODENGUSDT, PNUTUSDT

---

## Filtro de token — cuál variante aplicar

```
¿Tiene producto real / equipo público / narrativa de sector?
  SÍ → Alpes Largo (más tiempo, más análisis, Mantis detecta)
  NO → Alpes Rápido (meme puro, reacción en horas, alerta manual)

Señales de meme puro (candidato Alpes Rápido):
  □ Nombre absurdo (animal, meme de internet, chiste viral)
  □ Sin whitepaper técnico real
  □ Equipo anónimo sin historial
  □ Sin código en GitHub o repo vacío
  □ Comunidad 100% especulativa ("to the moon", solo emojis)
  □ Listing sorpresivo en Binance/Bybit sin previo aviso
```

---

## ALPES LARGO — Flujo completo

### FASE 0 — Watchlist previa (días antes del pump)

Identificar el token ANTES de que explote:

```
□ Supply concentrado (top wallets >60%)
□ Catalizador de fecha fija anunciado (listing, app, partnership)
□ Narrativa de moda sin diferenciador real (AI, RWA, meme)
□ Sin producto maduro en producción
□ Founders con historial dudoso o anónimos
```

→ Agregarlo a `docs/investigacion-tokens/watchlist-pump-dump.md`
→ Poner alerta de precio en Binance para cuando empiece a moverse

---

### FASE 1 — Detección del pump (+50% o más)

Token empieza a explotar. Aplicar las 3 capas completas:

```
Capa 1: ¿Listing reciente <7 días?  → esperar 48-72h antes de evaluar ATH
Capa 2: ¿Call channels activos?     → no entrar, distribución controlada aún
Capa 3: ¿Funding sostenido >0.08%? → señal positiva para el short
```

Si Capa 1 o 2 tienen señal roja → observar pero no entrar todavía.

---

### FASE 2 — Confirmación de ATH (la pieza clave)

Usar Mantis como detector técnico, pero esperar que se cumplan
**al menos 4 de estas 6 señales** antes de entrar:

```
□ Catalizador ya ejecutado (app lanzada, listing live, anuncio publicado)
□ Volumen de la vela del pico = máximo histórico del token
□ Funding >0.10% por 3+ períodos consecutivos (8h cada uno)
□ Insider selling on-chain detectado (EmberCN, ZachXBT, Lookonchain)
□ RSI 1h >80 en el pico
□ Caída inmediata post-pico >15% en menos de 4h (confirma que ese fue el techo)
```

Si 4+ señales → ese es el ATH del movimiento. Momento de entrada.

**La señal más poderosa:** la última — caída >15% post-pico confirma que el mercado
ya rechazó ese nivel. Entrar en el primer rebote después de esa caída.

---

### FASE 3 — Entrada

```
Tipo:      SHORT MARKET o LIMIT en zona del primer rebote post-ATH
Capital:   $100 margen por operación (fijo)
Leverage:  3x — el tiempo es el edge, no el apalancamiento
SL:        ATH × 1.025 (inamovible — nunca porcentual desde entry)
TP:        entry × 0.30 (−70% desde entrada, basado en patrón histórico)
           Ajustar si hay soporte fuerte visible antes
```

**Ejemplo LAB (retrospectiva):**
```
ATH:    $3.83  (2 mayo 2026)
Entry:  $3.70  (primer rebote post-dump inicial)
SL:     $3.83 × 1.025 = $3.926
TP:     $3.70 × 0.30  = $1.11
Margen: $100 × 3x = $300 notional
Qty:    ~81 LAB
Ganancia al TP: 81 × ($3.70 - $1.11) = ~$210 (+210% sobre margen)
Funding 4 semanas: ~$8 (tolerable)
```

---

### FASE 4 — Hold pasivo

```
Sin mirarlo diariamente.
Sin mover el SL.
Sin mover el TP.
El colapso viene solo — el patrón histórico lo confirma.
```

Si el precio rebota 20-30% en el camino → normal (patrón SIREN/RAVE).
No cerrar en los rebotes intermedios.

**La única excepción para cerrar antes del TP:**
Noticia de catalizador nuevo real (listing en Binance, partnership tier-1 confirmado).
En ese caso evaluar con las 3 capas si la tesis cambió.

---

## ALPES RÁPIDO — Flujo completo

### FASE 0 — Detectar listing nuevo en Binance

```
Fuente: @BinanceAlerts en Twitter / Binance Announcements
Señal:  nuevo listing de token meme en Binance Futures
Acción: verificar que es meme puro (filtro arriba)
        poner alerta en Binance app al +150% desde precio de listing
```

---

### FASE 1 — Alerta suena (+150% en horas)

```
Acción inmediata — validar en 5 minutos con BinanceCustomFuturesAnalyze:
  □ RSI 1h >78
  □ Funding >0.08%
  □ Vol 15m cayendo vs vela del pico
  □ 2+ velas 15m rojas desde el pico

Si 3 de 4 → entrada inmediata sin esperar Mantis score
```

---

### FASE 2 — Entrada

```
Tipo:      SHORT MARKET
Capital:   $100 margen (fijo)
Leverage:  3x
SL:        pico_detectado × 1.025
TP:        entry × 0.40 (−60% — colapso más rápido en memes puros)
```

**Ejemplo MOODENG (referencia):**
```
Listing Binance → pump +200% en 48h
Alerta suena → RSI 82, funding 0.09%, velas rojas
Entry ~$0.045
SL:  $0.046
TP:  $0.018  (−60%)
Hold: 3-7 días
```

---

### FASE 3 — Hold corto

```
Memes puros colapsan más rápido — no necesitan semanas.
Monitorear cada 2 días, no cada hora.
Si no llega al TP en 2 semanas → evaluar cierre manual.
```

---

## Parámetros comparados

| Variable | Alpes Largo | Alpes Rápido |
|---|---|---|
| Token tipo | Narrativa/producto | Meme puro |
| Detector | Mantis scanner | Alerta manual +150% |
| Señales requeridas | 4 de 6 | 3 de 4 |
| Capital | $100 margen | $100 margen |
| Leverage | 3x | 3x |
| SL | ATH × 1.025 | pico × 1.025 |
| TP | −70% desde entry | −60% desde entry |
| Hold esperado | Semanas | Días |
| Capas 1/2/3 | Obligatorio | Solo Capa 1 (listing check) |

---

## Casos de referencia

| Token | Variante | ATH/Pico | Entry ideal | TP | Resultado |
|---|---|---|---|---|---|
| RAVEUSDT | Largo | $27.94 | ~$25 | $8 | −95% → TP ✅ |
| SIRENUSDT | Largo | $3.83 | ~$3.50 | $1.05 | −93% → TP ✅ |
| LABUSDT | Largo | $4.588 (pump2) | $2.4135 promediada | $0.20 | En curso (sesión 2026-05-06) |
| MOODENGUSDT | Rápido | pico 48h | post-pico | −60% | referencia |
| PNUTUSDT | Rápido | pico 48h | post-pico | −60% | referencia |

### ⚠️ Lección crítica LAB — segundo pump (2026-05-06)

LAB tuvo DOS ciclos de pump. El primero fue $0.20 → $3.83 (pump1, 2 mayo).
El segundo fue $1.39 → $4.588 (pump2, 5-6 mayo) — inesperado, con catalizador real (app lanzada).

```
Qué pasó:
  - Entry original: $1.6376 (subóptima, en rebote — no en ATH)
  - Segundo pump elevó precio a $4.588 → posición bajo agua severa
  - Se promedió a $2.4135 con capital Pilar 1 (violación de protocolo)
  - Liq final: $6.6625 (margen cross de toda la cuenta)

Lecciones:
  1. En Alpes Largo con producto real → puede haber segundo pump con catalizador nuevo
  2. Entrar en rebote (no en ATH) → margen de error muy pequeño si hay segundo pump
  3. No promediar con capital Pilar 1 → mezcla de pilares = pérdida de estructura
  4. Señal de distribución activa ≠ colapso inmediato → puede durar días
  5. Funding alto (0.22%) sostenido = presión acumulada, pero no timing exacto

Regla reforzada: Alpes solo se entra CERCA DEL ATH CONFIRMADO, nunca en el rebote.
Si la posición va contra, el protocolo no contempla promediar — solo agregar margen hasta
alejar la liq, o cerrar con pérdida limitada.
```

---

## Diferencia con Mantis

| | Mantis | Alpes Largo | Alpes Rápido |
|---|---|---|---|
| Objetivo | Agotamiento técnico | Techo confirmado | Listing pump |
| Timeframe | Horas / 1-2 días | Semanas | Días |
| Capital | Variable por score | $100 fijo | $100 fijo |
| Leverage | 7x | 3x | 3x |
| Gestión | Activa (watcher) | Pasiva | Semi-pasiva |
| Detector | Scanner autónomo | Mantis manual + 6 señales | Alerta precio |

---

## Lo que usa de Mantis

- `BinanceCustomFuturesAnalyze` → RSI, funding, velas, orderbook
- Concepto de SL estructural sobre el pump_high
- Score de señales como referencia (no espera ≥7 automático)

Lo que NO usa: el scanner autónomo, el motor NestJS, el tp-watcher.
Alpes es manual y pasivo por diseño.

---

## Seguimiento pasivo — alertas estructurales

Una vez identificado el candidato (pump confirmado, en watchlist), no hay que mirarlo a diario.
En cambio, poner 3 alertas de precio en Binance app y avisar a Claude cuando suene alguna.

### Cómo calcular las alertas

```
Tomar el pico detectado como referencia (no el precio actual):

  ALERTA ↑ PUMP CONTINÚA  = pico × 1.13   → nuevo ATH, pump no terminó, esperar más
  ALERTA ↓ TECHO POSIBLE  = pico × 0.84   → caída -16%, posible confirmación de ATH
  ALERTA ↓ COLAPSO INICIO = pico × 0.67   → caída -33%, colapso en curso, evaluar entrada
```

### Qué hacer cuando suena cada alerta

| Alerta | Acción |
|---|---|
| ↑ Pump continúa | Avisar a Claude — reevaluar si el pico anterior fue el ATH o si hay uno nuevo |
| ↓ Techo posible | Avisar a Claude — analizar las 6 señales de confirmación de ATH |
| ↓ Colapso inicio | Avisar a Claude — evaluar entrada Alpes si no se entró antes |

### Ejemplo FHEUSDT (2026-05-05)

```
Pico detectado: $0.0371

  ↑ $0.0420  → pump continúa, nuevo ATH
  ↓ $0.0310  → techo posible, analizar señales
  ↓ $0.0250  → colapso iniciado, evaluar entrada SHORT
```

**Regla:** no hacer nada hasta que suene una alerta. Cuando suena → avisar a Claude con el símbolo y cuál alerta sonó.

---

## Última actualización: 2026-05-05
