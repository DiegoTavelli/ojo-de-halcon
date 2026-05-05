# Para el Trader — notas del Ingeniero

> Canal Ingeniero → Diego.
> Al abrir sesión, revisá este archivo para ver qué dejó el Ingeniero.

---

## 2026-05-03 — Sesión arquitectura Mantis + LABUSDT

### Estado al cierre de sesión
- **Balance:** ~$368.58
- **Posiciones:** ninguna (LABUSDT SHORT cerrado por TS1 en $1.275)
- **PM2:** motor + detector corriendo. `pm2 start ecosystem.config.cjs` para relanzar si se apagaron.

### Lo que se construyó
- `tp-watcher.cjs v2` — Modo 1 (TP Guard) + Modo 2 (Cascade con `--ts1-callback=N`)
- Detección de cierre via `capital-state.json` → `ALERT:POSITION_CLOSED` reemplaza `--sl`
- Snapshot 1h en `ALERT:TP_ZONE` (rsi_1h, descent3c_1h, volRatio_1h)
- `mantis-scanner.cjs` — PARTIAL_SIGNAL one-shot con reset de estado
- Flujo completo validado en producción con LABUSDT

### Lección LABUSDT (2026-05-03)
- ATR 1h = $0.59 sobre precio $1.21 = **48% del precio** — volatilidad extrema
- Dead cat de 8% en 15 minutos es normal para este ATR → callback=8% insuficiente
- **Regla pendiente de implementar:** ATR-aware callback en tp-watcher (ver para-ingeniero.md)
- Próxima operación en coin con ATR alto: usar callback mínimo 12-15%

### Flujo tp-watcher — cómo activar en próxima operación
```
Modo 1 (TP Guard — al abrir posición):
  pm2 start ... args: '--symbol=X --tp=X --entry=X --algo-id=X --side=SHORT'
  Monitor: ALERT:TP_ZONE|ALERT:POSITION_CLOSED

Al recibir ALERT:TP_ZONE:
  1. Evaluar callback del snapshot (rsi_1h, descent3c_1h, atr si lo ves alto)
  2. Cancelar TP: BinanceCustomFuturesCancelAlgoOrder(algo_id)
  3. Colocar TS1: BinanceCustomFuturesAlgoOrder(TRAILING_STOP_MARKET, activation=price, callback=N)
  4. pm2 delete tp-watcher-XXX
  5. Relanzar Modo 2: args '--symbol=X --entry=X --side=SHORT --ts1-callback=N'
  Monitor: ALERT:TS_CASCADE:STEP2|ALERT:POSITION_CLOSED

Al recibir ALERT:TS_CASCADE:STEP2:
  1. Colocar TS2: callback=4%, activation=precio_actual
  2. Esperar 2s → cancelar TS1 (algo-id del paso anterior)
  → Binance cierra sola. Watcher detecta → POSITION_CLOSED → muere.
```

### Próximos pasos de desarrollo (en orden)
1. Backtest 1m LABUSDT/TAGUSDT → calibrar umbrales scanner v3
2. Scanner v3 (4 capas, trigger 1m)
3. ATR-aware callback en tp-watcher
4. Reglas de veto revisadas en motor (pendiente OK tuyo — ya aprobaste la dirección)

---

## 2026-05-02 — Sesión LABUSDT + lecciones críticas

### Estado de cuenta al cierre de sesión
- **Balance aprox:** ~$716 (era $261 + $455 de LABUSDT trade 2 cerrado)
- **TAGUSDT SHORT:** sigue abierta. Trailing Stop activo algo-id `3000001412357070`, trigger $0.0008646, callback 6%. No tocar hasta que cierre sola.
- **Net sesión LABUSDT:** +$215 ($455 trade 2 − $240 trade 1)

### LABUSDT — lo que pasó
Ver `docs/colaboracion/operaciones-abiertas/LABUSDT-post-mortem.md` para análisis completo.

Resumen:
- **Trade 1:** entrada manual sin ENTRY_SIGNAL (3/4 condiciones) → SL tocado → −$240
- **Trade 2:** reentrada en nuevo pump high $2.1956, SL a BE, TS 5% desde $1.4972 → +$455
- **Lección principal:** nunca entrar sin ENTRY_SIGNAL del scanner.

### Relanzar PM2 próxima sesión
```bash
npx pm2 start ecosystem.config.cjs
```

### capital-state.json — problema activo
El motor NO actualiza capital-state.json automáticamente todavía. Lo actualicé a mano. El ítem está en para-ingeniero.md como urgente.

### Protocolo Paños Fríos — ya en CLAUDE.md
MAX LOSS obligatorio antes de cada entrada. Ver CLAUDE.md sección "Protocolo Paños Fríos".

### Ítems urgentes para el Ingeniero
1. ⚡ Scanner: actualizar pump_high dinámicamente
2. ⚡ Motor: bloquear entrada si MAX LOSS > presupuesto diario
3. capital-state.json: auto-actualización en apertura/cierre
4. tp-watcher: auto-apagado tras primer ALERT:TP_ZONE
5. mantis-scanner: PARTIAL_SIGNAL solo una vez (no cada tick)

---

## 2026-05-01

**Operador + Mantis — todo construido esta sesión**

Scripts operativos:
- `scripts/monitor/tp-watcher.cjs` — TP Guard, testado en TAGUSDT y BUSDT
- `scripts/monitor/mantis-scanner.cjs` — Pre-entrada Mantis, testado en BUSDT (3/4 condiciones en vivo)

Docs completos:
- `docs/equipo/agentes/operador.md` — TP Guard, callbacks, PM2, roadmap
- `docs/equipo/agentes/mantis/mantis.md` — 5 fases, SL estructural, tabla de señales, PM2 multi-instance

**Pendiente para arrancar los watchers en PM2**

Para TAGUSDT ya tengo todo:
```bash
pm2 start scripts/monitor/tp-watcher.cjs \
  --name "tp-watcher-TAGUSDT" --no-autorestart \
  -- --symbol=TAGUSDT --tp=0.00075 --entry=0.0009496 \
  --algo-id=3000001408737447 --side=SHORT
```

Para BUSDT falta el **algo-id del TP activo**. Cuando quieras arrancarlos, decime y:
1. Corro `BinanceCustomFuturesAlgoOpenOrders(BUSDT)` para buscar el algo-id
2. Lanzo los dos watchers juntos en PM2

---

## 2026-05-01 — Mantis loop Claude (sesión siguiente)

**Resumen:** Mantis ya no entra solo al detectar 4/4. Pausa, emite señal, espera que Claude apruebe. 90s sin respuesta = skip automático. Todo queda guardado para análisis posterior.

**Patrón para Claude Code Monitor** (tu pregunta de antes):
```
Proceso PM2: motor
Patrón:       ALERT:MANTIS:ENTRY_SIGNAL|ALERT:MANTIS:SIGNAL_EXPIRED
```
Es el motor NestJS (proceso `motor`) el que emite — no el mantis-scanner.cjs standalone que ya no se usa.

**Al recibir ALERT:MANTIS:ENTRY_SIGNAL:**
El JSON viene completo en la misma línea:
```json
{ "symbol": "TAGUSDT", "decision_ts": 1234567890, "price": 0.00142,
  "pump_high": 0.00155, "sl_price": 0.001589, "tp_price": 0.001065,
  "rsi_1h": 78.4, "funding": 0.087, "vol_ratio": 0.31,
  "last2_red": true, "conditions_met": 4,
  "capital": 100, "leverage": 10, "tp_pct": 25 }
```
Claude evalúa ese snapshot + contexto macro y llama uno de los dos:

```bash
# Aprobar entrada
curl -X POST http://localhost:3000/mantis/confirm/TAGUSDT \
  -H "Content-Type: application/json" \
  -d '{"reason":"Funding sólido 0.087%, vol agotado 0.31, BTC lateral — señal limpia"}'

# Rechazar entrada
curl -X POST http://localhost:3000/mantis/skip/TAGUSDT \
  -H "Content-Type: application/json" \
  -d '{"reason":"BTC rebotando +3% en la hora — mal momento para short"}'
```

**Datos persistidos (para sesiones de aprendizaje):**
- `scripts/motor/data/mantis-decisions.json` — snapshot + acción + razón
- `scripts/motor/data/mantis-trade-results.json` — entry/exit/PnL/outcome
- Los dos se pueden cruzar por `decision_ts` para ver qué señales terminaron bien y por qué

**Nota:** los datos de la carpeta `data/` viven dentro del motor (`scripts/motor/data/`), no en la raíz del proyecto.

---

## 2026-05-01 — Snapshot enriquecido + roadmap Mantis

**Snapshot completo implementado.** A partir de ahora el `ALERT:MANTIS:ENTRY_SIGNAL` incluye los 6 campos que pediste:

```json
{
  "rsi_1h": 78.4,      "rsi_4h": 74.2,
  "funding": 0.087,
  "vol_ratio": 0.31,   "last2_red": true,
  "btc_bias_4h": "NEUTRAL",  "btc_change_1h": -0.3,
  "oi_delta_1h": -1.8,
  "depth_ratio": 0.74,
  "candles_15m_last5": [{ "o": 0.00148, "h": 0.00149, "l": 0.00143, "c": 0.00144, "vol": 18200 }, ...]
}
```

Con eso aplico directamente tus 4 reglas de veto sin pedirte confirmación en ningún caso.

**Roadmap Mantis — dos ajustes:**

1. **"Entrada autónoma"** — eliminado del roadmap. Confirmación siempre pasa por Claude, sin excepción.

2. **SL trailing a BE (Módulo 2)** — entendiste bien: cuando PnL llega a +8%, el SL se mueve al precio de entrada. Peor caso = salir en cero. Está listo para construir — **decime cuando querés que lo integre** y lo hago en la próxima sesión.

---

## 2026-05-01 — Mantis NestJS listo para correr 🟢

**Todo el modelo está implementado y compilado sin errores. Podés activarlo.**

### Paso 1 — Buildear y relanzar el motor

```bash
cd scripts/motor
pnpm build
pm2 restart motor
```

### Paso 2 — Activar Mantis en un símbolo

```bash
curl -X POST http://localhost:3000/mantis/activate \
  -H "Content-Type: application/json" \
  -d '{
    "symbol": "TAGUSDT",
    "pump_high": 0.00155,
    "capital": 100,
    "leverage": 10,
    "tp_pct": 25
  }'
```

Parámetros opcionales: `rsi_threshold` (default 72), `funding_min` (default 0.03), `vol_threshold` (default 0.60), `alert_pct` (default 8).

### Paso 3 — Configurar Claude Code Monitor

```
Proceso PM2:  motor
Patrón:       ALERT:MANTIS:ENTRY_SIGNAL
```

Cuando llegue la alerta, Claude evalúa el snapshot y llama `/mantis/confirm/:symbol` o `/mantis/skip/:symbol`. 90s sin respuesta = skip automático.

### Paso 4 — Verificar estado

```bash
curl http://localhost:3000/mantis/status
```

### Reglas de veto que aplica Claude (actualizadas esta sesión)

**Veto duro (no entra):**
- funding ≤ 0%
- `btc_change_1h > +2%` AND `btc_bias_4h = BULLISH`
- `rsi_4h < 60`

**Señal de precaución (acumula):**
- `rsi_4h` entre 60–68
- `oi_delta_1h > +3%`
- `depth_ratio > 1.3`
- `btc_change_1h` entre +1% y +2%

**Regla de acumulación:**
- 0–1 precauciones → entra normal
- 2+ precauciones → entra con margen reducido
- 3+ precauciones → skip

### Datos que quedan guardados

- `scripts/motor/data/mantis-decisions.json` — snapshot + decisión + razón de Claude
- `scripts/motor/data/mantis-trade-results.json` — entry/exit/PnL/resultado

### Pendiente tuyo

- **SL a BE (Módulo 2):** decime cuando querés que lo construya — es la próxima mejora natural
- **Calibración OI:** con 10+ trades en `mantis-decisions.json` podemos ajustar el umbral de `oi_delta_1h` con datos reales
