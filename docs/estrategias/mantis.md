# Mantis — Short autónomo en pumps por agotamiento

> "La mantis es absolutamente inmóvil hasta que la presa llega al punto exacto."

Mantis es la estrategia de pump-exhaustion short del sistema. No persigue el pump —
espera el techo confirmado y ahí entra. La paciencia es el edge: el mayor riesgo de
un short en pump no es la dirección (eventual caída asegurada), es entrar antes de
que el pump haya terminado realmente.

**Estado:** Fases 3–5 operativas (scanner + entrada + TP Guard). Fase 1 (escáner masivo)
semi-manual. Fase 2 (análisis de techo) ejecutada por Claude con `BinanceCustomFuturesAnalyze`.

---

## Las 5 fases

```
FASE 1 — DETECCIÓN
  Scanner o análisis manual detecta pump activo: >30% en 4-8h, volumen alto, funding sube
  Tool: BinanceCustomFuturesAnalyze (rsi, funding, velas, pump%) por candidato
  Resultado: lista de candidatos con semáforo

FASE 2 — ANÁLISIS DE TECHO (¿es el techo real o una pausa?)
  Claude evalúa las señales de techo (ver tabla abajo)
  Si techo confirmado → pasar a Fase 3
  Si solo pausa → lanzar mantis-scanner y esperar

FASE 3 — SCANNER ACTIVO (esperar el momento exacto)
  mantis-scanner.cjs corre cada 1min
  Evalúa 4 condiciones técnicas de agotamiento
  Al detectar 4/4 → ALERT:MANTIS:ENTRY_SIGNAL → Claude entra

FASE 4 — ENTRADA + PROTECCIONES
  Claude ejecuta SHORT (LIMIT sobre precio actual o MARKET)
  SL estructural: sobre el pump high + 2-3% (ver regla crítica abajo)
  TP: split 60/40 si alta confianza | único -10-12% si media confianza
  pm2 delete mantis-XXXUSDT (scanner cumplió su rol)

FASE 5 — GESTIÓN ACTIVA
  tp-watcher.cjs corre cada 1min
  Al entrar en zona ≤8% del TP → ALERT:TP_ZONE → Claude reemplaza TP por TS
  ALERT:TP_HIT → tp-watcher termina, posición cerrada
  pm2 delete tp-watcher-XXXUSDT
```

---

## Señales de techo — tabla de decisión

### Techo confirmado (entrar)

| Señal | Valor | Por qué importa |
|---|---|---|
| RSI 4h (o RSI 1h proxy) | > 75 | Pump sobreextendido en timeframe estructural |
| 2+ velas rojas desde high | confirmado | Reversión iniciada, no solo pausa |
| Volumen en pico | cayendo | Agotamiento de compradores |
| Funding | > 0.05% | Longs atrapados arriba financian al short |
| Distancia al soporte | > 10% | Hay recorrido real para el trade |
| Pump total | > 50% desde inicio | Sobreextensión estructural justifica el short |

### Pausa (esperar — lanzar mantis-scanner)

| Señal | Indicación |
|---|---|
| Volumen aún creciendo en el high | El pump puede tener otra leg |
| Solo 1 vela roja | Demasiado pronto — puede rebotar |
| RSI 1h < 65 | No está sobreextendido en esa escala |
| Funding bajo o negativo | **No operar** — quien shortea paga (lección BIOUSDT) |
| Catalizador activo (tweet, listing, macro) | Pump puede continuar — esperar el enfriamiento |

### Señal parcial (3/4) — evaluar contexto

Si el scanner emite `ALERT:MANTIS:PARTIAL_SIGNAL`, Claude evalúa:
- Pump total >200% → la condición faltante puede no ser bloqueante
- La condición faltante es funding bajo → **no entrar** (regla absoluta)
- La condición faltante son 2 velas rojas → esperar 1-2 velas más y re-evaluar
- La condición faltante es RSI → analizar si hay soporte estructural cercano como buffer

---

## Regla crítica — SL estructural, nunca porcentual

```
SL = pump_high × 1.025  (sobre el pico + 2.5% buffer)

Por qué no % fijo desde entry:
  Un pump de 200% puede hacer un spike adicional del 5-10% antes de revertir.
  Con x7 leverage, un spike del 5% = 35% del margen. Duele pero no es fatal.
  Un SL porcentual te saca en ese spike — y después el precio cae como esperabas.

  Si el spike supera el pump_high + 2.5%: el análisis de techo estaba mal.
  → Salir con pérdida limitada es correcto.

  Si el spike no llega al SL: el precio cae, el trade funciona.
  → La experiencia con BUSDT (+133%) y TAGUSDT (+109%) validó esto.

TAGUSDT validación directa:
  SL estructural sobre el high → precio hizo micro-spike → no tocó el SL → bajó −12%
  Con SL porcentual fijo hubiera sido un stop-out en el ruido.
```

---

## Arquitectura PM2 — instancias paralelas

El Ingeniero construyó los scripts para ser dinámicos. No hay nada que editar en
`ecosystem.config.cjs` — los procesos Mantis son efímeros, se lanzan inline:

```bash
# Fase 3: lanzar scanner (precio aún sin entrada)
pm2 start scripts/monitor/mantis-scanner.cjs \
  --name "mantis-XXXUSDT" --no-autorestart \
  -- --symbol=XXXUSDT --pump-high=X.XXX

# Fase 5: lanzar tp-watcher (después de confirmar entrada)
pm2 start scripts/monitor/tp-watcher.cjs \
  --name "tp-watcher-XXXUSDT" --no-autorestart \
  -- --symbol=XXXUSDT --tp=X.XXX --entry=X.XXX --algo-id=XXXXXXXXXX --side=SHORT

# Ver estado completo
pm2 status

# Cerrar scanner cuando ya entró (su rol terminó)
pm2 delete mantis-XXXUSDT

# Cerrar tp-watcher cuando posición cerrada
pm2 delete tp-watcher-XXXUSDT
```

**Estado PM2 con dos operaciones Mantis activas en paralelo:**

```
┌────┬───────────────────────┬──────────┬──────┬───────────┐
│ id │ name                  │ mode     │ ↺    │ status    │
├────┼───────────────────────┼──────────┼──────┼───────────┤
│ 0  │ motor                 │ fork     │ 5    │ online    │
│ 1  │ detector-SOLUSDT      │ fork     │ 1    │ online    │  ← Pilar 2 SMC+BB
│ 2  │ mantis-XXXUSDT        │ fork     │ 0    │ online    │  ← esperando techo
│ 3  │ mantis-JJJUSDT        │ fork     │ 0    │ online    │  ← esperando techo
│ 4  │ tp-watcher-TAGUSDT    │ fork     │ 0    │ online    │  ← posición abierta
└────┴───────────────────────┴──────────┴──────┴───────────┘
```

**Un solo Claude Code Monitor para ambos scanners:**
```
pm2 logs --raw | grep "ALERT:MANTIS"
Patrón Monitor: ALERT:MANTIS:ENTRY_SIGNAL|ALERT:MANTIS:PARTIAL_SIGNAL
```

---

## Flujo de activación completo

### Comando de activación

```
"Activá Mantis en [SÍMBOLO] — pump_high=[X]"
```

### Lo que hace Claude paso a paso

```
1. BinanceCustomFuturesAnalyze(symbol)
   → Confirmar pump activo: RSI 1h/4h, funding, velas, pump%

2. Evaluar Fase 2 (análisis de techo):
   → 4/4 condiciones presentes → ir directo a Fase 4 (entrada ya)
   → Señales mixtas → lanzar scanner (Fase 3)

3. Si scanner:
   pm2 start scripts/monitor/mantis-scanner.cjs \
     --name "mantis-XXXUSDT" --no-autorestart \
     -- --symbol=XXXUSDT --pump-high=X
   Configurar Monitor: ALERT:MANTIS:ENTRY_SIGNAL|ALERT:MANTIS:PARTIAL_SIGNAL

4. Al recibir ALERT:MANTIS:ENTRY_SIGNAL:
   a. Ejecutar SHORT:
      BinanceCustomFuturesNewOrder(symbol, MARKET o LIMIT, SHORT, qty, leverage, ISOLATED)
   b. Calcular SL estructural: pump_high × 1.025
   c. Colocar SL:
      BinanceCustomFuturesAlgoOrder(STOP_MARKET, triggerPrice=SL, closePosition=true)
   d. Colocar TP según confianza:
      Alta (4/4 + pump>100%): split 60/40 — TP1 -10%, TP2 -20%
      Media (3/4 o pump 30-100%): único -10% a -12%
      BinanceCustomFuturesAlgoOrder(TAKE_PROFIT_MARKET, triggerPrice=TP)
   e. pm2 delete mantis-XXXUSDT
   f. pm2 start tp-watcher con params del trade
   g. Configurar Monitor: ALERT:TP_ZONE|ALERT:TP_HIT

5. Al recibir ALERT:TP_ZONE (via tp-watcher):
   → Ver protocolo en docs/estrategias/operador.md → Módulo 1 TP Guard
```

---

## Sizing por confianza — referencia rápida

| Confianza | Pump % | RSI 1h | Funding | Margen | Leverage | Riesgo real |
|---|---|---|---|---|---|---|
| Alta | > 100% | > 78 | > 0.05% | $20 | x7 | ~$21 (SL 15%) |
| Media | 30–100% | 70–78 | > 0.03% | $15 | x7 | ~$16 |
| No operar | cualquiera | cualquiera | ≤ 0% | — | — | — |

**Funding negativo = regla absoluta de no-entrada.** Sin excepción. (Lección BIOUSDT: -$40)

---

## Lecciones que originaron Mantis

**BUSDT — 1 mayo 2026 (cerrada −$21.47)**
- Pump +133% antes de la entrada. RSI 4h 89.4, funding +0.10%.
- Entrada SHORT avg $0.31081 (5 fills: $0.3104/$0.3109), 922 unidades | 17:33–17:39 UTC.
- Cierre MANUAL $0.3341 | 2-mayo 02:35 UTC | PnL realizado: **−$21.47**.
- Motivo: el SL estructural fue removido manualmente. El precio subió +7.5% desde la entrada antes de que el trader cerrara a mano.
- Con Mantis (motor NestJS): el SL se coloca por código inmediatamente después de confirmar entrada y no puede removerse desde el motor. Si el SL hubiera estado en pump_high × 1.025, la pérdida máxima era controlada y predefinida — no dependía de la decisión emocional del momento.

**TAGUSDT — 1 mayo 2026 (operación activa)**
- Pump +109% antes de la entrada. Funding +0.10%.
- Entrada SHORT a $0.0009496. PnL actual +12.7%, dist TP 10%.
- Mantis-scanner en ese momento emitiría PARTIAL (3/4 — falta 2 velas rojas cuando arrancó la sesión).
- Con setup completo hubiera sido ENTRY_SIGNAL: RSI 1h ~80, funding +0.10%, volumen cayendo.

**BIOUSDT — fecha anterior (posición cerrada con pérdida)**
- Funding negativo al entrar en SHORT → quien shortea paga → trade en contra desde el inicio.
- Pérdida: -$40.
- Mantis nunca entra con funding negativo. Codificado como regla absoluta.

---

## Scripts del sistema Mantis

| Script | Fase | Propósito |
|---|---|---|
| `scripts/monitor/mantis-scanner.cjs` | 3 — Pre-entrada | Vigila techo, alerta cuando condiciones alineadas |
| `scripts/monitor/tp-watcher.cjs` | 5 — Post-entrada | Vigila proximidad al TP, swap TP→TS en zona |

---

## Hoja de ruta — Mantis completo

- [x] **Fase 3 (scanner)** — `mantis-scanner.cjs` operativo
- [x] **Fase 5 (TP Guard)** — `tp-watcher.cjs` operativo
- [x] **Regla SL estructural** — documentada. TAGUSDT: validada (SL no tocado, precio bajó −12%). BUSDT: SL removido manualmente → pérdida −$21.47. El motor NestJS resuelve esto por diseño.
- [ ] **Fase 1 automatizada** — script `mantis-market-scan.cjs` que escana N pares por volumen/pump% y filtra candidatos. Hoy: manual via BinanceCustomFuturesAnalyze por candidato.
- [~] **Fase 4 — confirmación siempre requerida** — Claude evalúa el snapshot enriquecido (rsi_4h, btc_bias_4h, oi_delta_1h, depth_ratio, candles_15m_last5, btc_change_1h) y decide; Diego no necesita estar presente, pero la entrada nunca es autónoma sin Claude en el loop
- [ ] **SL trailing post-rebote** — mover SL a BE cuando PnL > 8% (Módulo 2 del Operador). Pendiente OK de Diego.
