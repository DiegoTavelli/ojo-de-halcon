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

FASE 3 — SCANNER ACTIVO (esperar el momento exacto) — v2
  mantis-scanner.cjs corre cada 30s (configurable)
  Score ponderado 0-10 con buffer temporal (últimos N ticks en memoria)
  score ≥7 → ALERT:MANTIS:ENTRY_SIGNAL → Claude entra
  score 5-6 → ALERT:MANTIS:PARTIAL_SIGNAL → Claude evalúa

FASE 4 — ENTRADA + PROTECCIONES
  Claude ejecuta SHORT (LIMIT sobre precio actual o MARKET)
  SL estructural: sobre el pump high + 2-3% (ver regla crítica abajo)
  TP único: entry × 0.88 (−12%) alta confianza | entry × 0.90 (−10%) media confianza
  El TS captura la cola cuando llega ALERT:TP_ZONE (split 60/40 pendiente de ingeniería)
  pm2 delete mantis-XXXUSDT (scanner cumplió su rol)

FASE 5 — GESTIÓN ACTIVA
  colibri-guard.cjs corre cada 1min
  Al entrar en zona ≤8% del TP → ALERT:TP_ZONE → Claude reemplaza TP por TS
  ALERT:TP_HIT → colibri-guard termina, posición cerrada
  pm2 delete colibri-guard-XXXUSDT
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

### Señal parcial (score 5-6) — evaluar contexto

Si el scanner emite `ALERT:MANTIS:PARTIAL_SIGNAL`, el mensaje indica qué puntos faltan (con el costo en pts).
Claude evalúa:
- Lo que falta es **funding** (-2pts) → **no entrar** (regla absoluta)
- Lo que falta es **divergencia** (-3pts) → esperar más ticks a que el buffer confirme
- Lo que falta es **vol_slope** (-2pts) → puede justificarse si pump >200% con RSI >80
- Lo que falta son **2 velas rojas** (-1pt) → esperar 1-2 velas más y re-evaluar
- Lo que falta es **peak_zone** (-2pts) → precio ya colapsó, la oportunidad óptima pasó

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
`ecosystem.config.cjs` — los procesos Mantis son efímeros, se lanzan inline.

⚠️ **Windows (workaround pm2):** la sintaxis `-- --args` no pasa args al script en Windows.
Usar ecosistema config temporal via PowerShell:

```powershell
# Fase 3: lanzar scanner
$cfg = @"
module.exports = { apps: [{ name: 'mantis-XXXUSDT',
  script: 'D:/PROGRAMACION/binance bot/binance-mcp/scripts/monitor/mantis-scanner.cjs',
  args: '--symbol=XXXUSDT --pump-high=X.XXX --c0-min-funding=0.18',
  cwd: 'D:/PROGRAMACION/binance bot/binance-mcp/scripts/monitor'
}] };
"@
$cfg | Out-File "$env:TEMP\mantis-xxx.config.cjs" -Encoding ascii
pm2 start "$env:TEMP\mantis-xxx.config.cjs"

# Fase 5: lanzar colibri-guard
$cfg = @"
module.exports = { apps: [{ name: 'colibri-guard-XXXUSDT',
  script: 'D:/PROGRAMACION/binance bot/binance-mcp/scripts/monitor/colibri-guard.cjs',
  args: '--symbol=XXXUSDT --tp=X.XXXX --entry=X.XXXX --algo-id=XXXXXXXXXXXXXXXX --side=SHORT',
  cwd: 'D:/PROGRAMACION/binance bot/binance-mcp/scripts/monitor'
}] };
"@
$cfg | Out-File "$env:TEMP\colibri-guard-xxx.config.cjs" -Encoding ascii
pm2 start "$env:TEMP\colibri-guard-xxx.config.cjs"
```

```bash
# Ver estado, cerrar procesos
pm2 status
pm2 delete mantis-XXXUSDT
pm2 delete colibri-guard-XXXUSDT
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
│ 4  │ colibri-guard-TAGUSDT    │ fork     │ 0    │ online    │  ← posición abierta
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
   a. Verificar sl_dist ANTES de ejecutar:
      sl_dist = (pump_high × 1.025 - precio_actual) / precio_actual
      > 20% → no entrar | 15-20% → reducir leverage a x5 | < 15% → x7 normal
   b. Ejecutar SHORT:
      BinanceCustomFuturesNewOrder(symbol, MARKET, SHORT, qty, leverage, ISOLATED)
   c. Calcular SL estructural: pump_high × 1.025
   d. Colocar SL:
      BinanceCustomFuturesAlgoOrder(STOP_MARKET, triggerPrice=SL, closePosition=true)
   e. Colocar TP único (closePosition: true cierra toda la posición — no existe 60/40):
      Alta confianza (pump >100%): TP = entry × 0.88  (−12%)
      Media confianza (pump 30-100%): TP = entry × 0.90  (−10%)
      BinanceCustomFuturesAlgoOrder(TAKE_PROFIT_MARKET, triggerPrice=TP, closePosition=true)
      El TS que activa colibri-guard captura la cola cuando reemplaza al TP.
   f. pm2 delete mantis-XXXUSDT
   g. pm2 start colibri-guard en Modo 1 (TP Guard):
      args: '--symbol=X --tp=X --entry=X --algo-id=X --side=SHORT'
   h. Configurar Monitor: ALERT:TP_ZONE|ALERT:TP_HIT|ALERT:POSITION_CLOSED

5. Al recibir ALERT:TP_ZONE (colibri-guard Modo 1):
   a. Evaluar callback_sugerido del snapshot (rsi_1h, descent3c_1h, volRatio_1h)
   b. Cancelar TP fijo: BinanceCustomFuturesCancelAlgoOrder(algo_id)
   c. Colocar TS1: BinanceCustomFuturesAlgoOrder(TRAILING_STOP_MARKET, activation=price, callback=N)
   d. Guardar ts1_algo_id
   e. pm2 delete colibri-guard-XXXUSDT
   f. pm2 start colibri-guard en Modo 2 (Cascade):
      args: '--symbol=X --entry=X --side=SHORT --ts1-callback=N'
   g. Monitor sigue con: ALERT:TS_CASCADE:STEP2|ALERT:POSITION_CLOSED

6. Al recibir ALERT:TS_CASCADE:STEP2 (colibri-guard Modo 2):
   a. Colocar TS2: BinanceCustomFuturesAlgoOrder(TRAILING_STOP_MARKET, activation=price, callback=4%)
   b. Esperar 2s
   c. Cancelar TS1: BinanceCustomFuturesCancelAlgoOrder(ts1_algo_id)
   → Posición cierra sola cuando TS2 se activa. Watcher detecta via capital-state → POSITION_CLOSED.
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
| `scripts/monitor/mantis-scanner.cjs` | 3 — Pre-entrada | Score ponderado 0-10 con buffer 30s. Alerta ENTRY/PARTIAL |
| `scripts/monitor/colibri-guard.cjs` | 5 — Post-entrada | Vigila proximidad al TP, swap TP→TS en zona |
| `scripts/backtesting/mantis/mantis-backtest.cjs` | Análisis | Backtest histórico del scanner sobre datos reales de Binance |

---

## Scanner v2 — Arquitectura y parámetros

**Cambios vs v1:**
- Polling 30s (v1: 1min) — más granularidad cerca del techo
- Buffer circular en memoria: últimos 20 ticks (~10min a 30s)
- Score ponderado 0–10 vs semáforo binario 4/4
- Divergencia bajista real (precio plano/arriba + RSI bajando) requiere ≥3 ticks en buffer
- Veto absoluto si funding negativo (score=0 instantáneo)

**Score máximo: 10 puntos**

| Condición | Pts | Método |
|---|---|---|
| Divergencia bajista RSI 1h | 3 | Buffer ≥3 ticks: precio ≥-2% del pico, RSI bajó ≥2pts vs 3 ticks atrás. Fallback (buffer <3): RSI > 72 → 1pt |
| Precio en zona de techo | 2 | price ≥ pump_high × 0.92 |
| Funding positivo | 2 | funding > 0.03% (configurable). Negativo = veto total |
| Pendiente de volumen | 2 | ≥3/5 ticks con vol declinante. Fallback: ratio < 0.70 |
| 2 velas 15m rojas | 1 | 2 últimas velas 15m cerradas rojas |

**Comportamiento del buffer:**
- Los primeros 3 ticks (90s): fallback sin divergencia (score máximo ≈7)
- Desde tick 4: divergencia activa — score completo disponible
- Desde tick 10+: vol_slope estable — señales más confiables

**CLI completo:**
```bash
# Activación estándar
pm2 start scripts/monitor/mantis-scanner.cjs \
  --name "mantis-XXXUSDT" --no-autorestart \
  -- --symbol=XXXUSDT --pump-high=X.XXX

# Con parámetros ajustados (pump menor, umbrales más bajos)
pm2 start scripts/monitor/mantis-scanner.cjs \
  --name "mantis-XXXUSDT" --no-autorestart \
  -- --symbol=XXXUSDT --pump-high=X.XXX \
     --score-entry=6 --score-partial=4 --funding-min=0.01

# Test rápido (1 tick, sin loop)
node scripts/monitor/mantis-scanner.cjs \
  --symbol=XXXUSDT --pump-high=X.XXX --mode=once
```

**Backtest:**
```bash
# Backtest básico (últimos 7 días)
node scripts/backtesting/mantis/mantis-backtest.cjs \
  --symbol=LABUSDT --pump-high=3.456

# Backtest con rango y CSV export
node scripts/backtesting/mantis/mantis-backtest.cjs \
  --symbol=LABUSDT --pump-high=3.456 \
  --start=2026-04-28 --end=2026-05-02 \
  --csv=public/pilar2/mantis-LABUSDT-backtest.csv
```

---

## Mantis v3 — Diseño de próxima iteración

La v2 opera en resolución 15m. El principal gap: el momento exacto de entrada requiere
validación en 1m — resolución que el scanner actual no tiene. Mantis v3 agrega capas de
1m para el trigger y la gestión, manteniendo el score 15m como contexto.

El diseño se construyó destilando la lógica operativa real de Diego: qué mira, en qué
orden, y qué lo hace entrar o salir.

### Arquitectura de 4 capas

```
┌────────────────────────────────────────────────────────────────┐
│  CAPA 0 — Contexto 15m  [ejecuta cada 15m]                     │
│                                                                 │
│  Score Mantis v2 ≥ 5  →  activa modo WATCH                     │
│  SKIP si precio subió >30% en las últimas 4h:                  │
│    pump ya evidente → activar WATCH directamente               │
│    (no esperar confirmación 15m — la oportunidad no espera)    │
└────────────────────────────────────────────────────────────────┘
           ↓ cuando WATCH activo
┌────────────────────────────────────────────────────────────────┐
│  CAPA 1 — Distribución 1m  [ejecuta cada vela 1m cerrada]      │
│                                                                 │
│  Detecta zona de distribución (acumulación de vendedores):     │
│  · lower_highs:   3 highs 1m descendentes consecutivos         │
│  · vol_balance:   vol promedio velas rojas > vol verdes        │
│    (ventana 8 velas 1m)                                        │
│  · weak_greens:   velas verdes cierran bajo su midpoint        │
│    midpoint = (high + low) / 2                                 │
│  · tight_range:   (max_high - min_low) últimas 8 velas < 1.5%  │
│    del precio actual                                           │
│                                                                 │
│  ≥ 2 condiciones  →  DISTRIBUCIÓN DETECTADA  →  activa Capa 2  │
└────────────────────────────────────────────────────────────────┘
           ↓ cuando distribución activa
┌────────────────────────────────────────────────────────────────┐
│  CAPA 2 — Trigger 1m  [ejecuta cada cierre de vela 1m]         │
│                                                                 │
│  Detecta UNO de estos 3 patrones de entrada:                   │
│                                                                 │
│  A) LATERAL + QUIEBRE                                          │
│     precio rompe bajo el low de las últimas 8 velas 1m         │
│     + volumen ≥ 1.2× promedio en esa vela                      │
│                                                                 │
│  B) PRUEBA SIN FUERZA (wick de rechazo)                        │
│     precio sube, toca dynamic_high (max rolling 4 velas 1m)    │
│     y cierra >0.5% por debajo del high de la vela              │
│     + volumen en el high < promedio (mecha, no cuerpo)         │
│                                                                 │
│  C) VELA CONFIRMATORIA                                         │
│     vela roja con cuerpo > 60% del rango total (high−low)      │
│     + volumen ≥ 1.3× promedio                                  │
│                                                                 │
│  SCORE CONFIRMATORIO (suma pts, no bloquea el patrón):         │
│  +1  martillo invertido en las últimas 3 velas 1m              │
│      (upper_wick ≥ 2×body, lower_wick ≤ 0.3×body,             │
│       body ≤ 30% del rango — señal de rechazo en el techo)     │
│  +1  MACD 1m histograma gira negativo en este cierre           │
│  +1  funding > 0.05% (sobrecompra acelerada)                   │
│                                                                 │
│  ENTRADA:  patrón A/B/C  +  score_confirmatorio ≥ 1            │
│  ALERTA:   patrón A/B/C  +  score_confirmatorio = 0            │
│            → Claude evalúa snapshot, decide en <30s            │
│                                                                 │
│  Nota sobre martillos: 2–3 martillos invertidos consecutivos   │
│  en zona de distribución son señal fuerte de rechazo repetido. │
│  No se usan como trigger único — suman al contexto.            │
└────────────────────────────────────────────────────────────────┘
           ↓ entrada ejecutada
┌────────────────────────────────────────────────────────────────┐
│  CAPA 3 — Gestión post-entrada 1m                              │
│                                                                 │
│  SL estructural (sin cambios vs v2):                           │
│  SL = dynamic_high × 1.025                                     │
│  dynamic_high = max de las últimas 4 velas 1m (rolling)        │
│                                                                 │
│  TP: soporte estructural 1h más cercano por debajo del entry   │
│  (no % fijo — donde hay demanda real según estructura)         │
│  Calculado por Claude al momento de la entrada                 │
│                                                                 │
│  MOVER SL A BREAKEVEN — trigger estructural:                   │
│  Condición: precio forma lower_high confirmado en 1m           │
│    → sube desde mínimo reciente                                │
│    → no supera el high anterior (= compradores sin fuerza)     │
│    → vuelve a bajar (= doble onda bajista iniciada)            │
│  Acción: mover SL al precio de entry                           │
│  Lógica: el mercado mismo confirma que la tendencia continúa  │
│  — breakeven estructural es más robusto que % arbitrario       │
│                                                                 │
│  TS CASCADE — protocolo de salida progresiva:                  │
│  PASO 1: cuando ganancia ≥ 40% del recorrido entry→TP          │
│    → cancelar TP fijo                                          │
│    → activar TS1: activation=precio_actual, callback=6%        │
│    → guardar ts1_algo_id                                       │
│                                                                 │
│  PASO 2: cuando precio está 1% antes de que TS1 cierre         │
│    (ganancia_actual ≈ ganancia_ts1_maxima × 0.90)              │
│    → activar TS2: activation=precio_actual, callback=4%        │
│      (callback más ajustado — ya en zona de ganancia sólida)   │
│    → esperar 2s (Binance procesa)                              │
│    → cancelar TS1                                              │
│  Resultado: precio sigue bajando → TS2 sigue trailing          │
│             precio rebota → TS2 cierra con ganancia asegurada  │
│             precio vuela  → TS2 actúa como SL en profit        │
│                                                                 │
│  SALIDA DE EMERGENCIA (emocional → técnico):                   │
│  vol opuesto (compra) > 2× promedio 1m                         │
│  → no esperar TS ni SL → MARKET out                            │
│  Regla: con umbral explícito es disciplina, no miedo           │
│                                                                 │
│  SEGUIMIENTO POST-SALIDA:                                      │
│  Si el precio rebota y vuelve a zona de entrada con señal:     │
│  evaluar re-entrada (nuevo ciclo Capa 1 → Capa 2)              │
└────────────────────────────────────────────────────────────────┘
```

### Lección BUSDT aplicada al TS cascade

La operación BUSDT llevaba +70–80% del movimiento esperado. No había regla de "ya
ganaste suficiente, protegé". El precio rebotó, cruzó el SL y la operación cerró a
−$21.47 en vez de +$15–20.

El TS cascade resuelve esto: al 40% del recorrido se activa TS1 y se elimina el TP
fijo. El trade ya no puede cerrar en pérdida desde ese punto (salvo gap extremo). Si el
precio sigue bajando, TS2 bloquea el profit acumulado con 4% de margen.

### Contexto que el motor provee a Claude (sin llamadas MCP)

Cada `ALERT:MANTIS:*` incluye este snapshot en el stdout:
```
{
  symbol, precio_actual, entry, distancia_sl_pct, distancia_tp_pct,
  ganancia_actual_pct, tiempo_en_posicion_min,
  vol_1m_ultimas10: [...],   // para validar salida emergencia
  macd_histograma_1m,        // positivo/negativo/girando
  funding_actual,
  ts_activos: [{ id, activation, callback }],  // si los hay
  lower_highs_detectados: bool,  // capa 1 distribucion
  patron_entrada: 'A'|'B'|'C',   // trigger que generó la alerta
  score_confirmatorio: number
}
```
Claude no necesita llamar a Binance para tomar decisiones de gestión — el motor
lo provee todo. Las llamadas MCP quedan para urgencias (falla del motor, validación
independiente) o consultas del trader fuera del flujo automatizado.

### Estado del desarrollo

v3 está documentada y lista para construir. El orden de implementación:
1. Capa 1m en `mantis-scanner.cjs` (capa 1 + capa 2)
2. Backtest 1m sobre LABUSDT para validar umbrales
3. Capa 3 en `colibri-guard.cjs` (TS cascade + breakeven estructural + salida emergencia)

---

## Hoja de ruta — Mantis completo

- [x] **Fase 3 (scanner v1)** — `mantis-scanner.cjs` — semáforo 4/4
- [x] **Fase 3 (scanner v2)** — score ponderado 0-10, buffer 30s, divergencia bajista real
- [x] **Fase 5 (TP Guard)** — `colibri-guard.cjs` operativo
- [x] **Regla SL estructural** — documentada. TAGUSDT: validada. BUSDT: SL removido manualmente → −$21.47. Motor NestJS previene esto.
- [x] **Backtest histórico** — `scripts/backtesting/mantis/mantis-backtest.cjs` — valida señales contra datos reales Binance
- [x] **Mantis v3 diseñado** — arquitectura 4 capas documentada arriba. TS cascade + breakeven estructural + trigger 1m.
- [x] **colibri-guard v2** — TS Cascade (ALERT:TS_CASCADE:STEP2) + detección cierre via capital-state + snapshot 1h + PARTIAL_SIGNAL one-shot
- [x] **colibri-guard: POSITION_CLOSED** — detecta SL/TS/TP/cierre manual via capital-state.json. Reemplaza --sl y auto-shutdown.
- [x] **colibri-guard: funding endpoint** — `/fapi/v1/premiumIndex` + `lastFundingRate` (ya implementado en v1)
- [x] **mantis-scanner: PARTIAL_SIGNAL one-shot** — emite solo al entrar en zona 3/4, resetea al salir
- [ ] **Fase 1 automatizada** — `mantis-market-scan.cjs` escanea pares por pump% >30% en 4h y filtra candidatos. Hoy: manual.
- [ ] **Scanner v3 — capa 1m** — capa 1 (distribución) + capa 2 (trigger A/B/C + martillo/MACD/funding) en `mantis-scanner.cjs`
- [ ] **Backtest 1m** — validar umbrales de capas 1 y 2 sobre datos históricos antes de construir scanner v3
- [ ] **colibri-guard v2 — breakeven estructural** — lower_high confirmado en 1m → SL a entry
- [ ] **colibri-guard v2 — salida emergencia** — vol compra > 2× avg → MARKET out
