# Colibrí Guard — Gestión post-entrada

## Estado: ACTIVO (pressure-1m activo, demás mecanismos desactivados con 999)

Archivos:
- `scripts/motor/src/colibri-guard/colibri-guard.service.ts` — orquestador principal
- `scripts/motor/src/colibri-guard/mechanisms/be-entry.mechanism.ts` — breakeven lock
- `scripts/motor/src/colibri-guard/mechanisms/danger-check.mechanism.ts` — danger check
- `scripts/motor/src/colibri-guard/services/pressure-1m.service.ts` — loop activo

---

## Responsabilidad

ColibriGuard es la capa que vive DESPUÉS de que la posición se abrió. Su función: monitorear el estado del trade y cerrar cuando corresponde, SIN intervención del usuario.

```
Trade abierto → ColibriGuard.start(config)
  ↓ loop cada 60s:
    - verificar si Binance cerró por TP/SL
    - correr mecanismos activos
    - pressure-1m evalúa flujo de órdenes
  ↓ cierre:
    ColibriGuard.stop() → notifica analytics → limpia estado
```

---

## Persistencia de estado

El guard serializa su estado a JSON en disco antes de cada operación crítica. Si el motor se reinicia mientras hay una posición abierta, el guard la restaura automáticamente al arrancar.

```
logs/colibri-guard-state.json
→ array de PersistedState (uno por posición abierta)
→ se restaura en onModuleInit()
```

En los logs al arrancar: `[ColibriGuard] Restaurados N colibri-guard(s) desde estado persistido`

---

## Mecanismos — estructura general

Cada mecanismo recibe el estado actual del trade y decide si actuar.

### BE Entry — Breakeven lock

**Estado actual: DESACTIVADO (trigger_pct: 999)**

Mueve el SL a `entry + floor_pct` cuando el precio gana `trigger_pct` sin leverage.

```json
"break_even_lock": { "trigger_pct": 999, "floor_pct": 999 }
```

**Por qué desactivado:** mientras se valida pressure-1m, se evita la interferencia entre mecanismos. Si el price action es bueno, pressure-1m no actúa y el TP fijo captura la ganancia. Si el trade se deteriora, pressure-1m sale antes del SL.

**Cuándo reactivar:** cuando haya evidencia de que los trades "llegan a BE pero luego se revierten antes del TP" — indicaría que el BE lock salvaría PnL que pressure-1m no está capturando.

### Danger Check

**Estado actual: DESACTIVADO (trigger_pct: 999)**

Cuando la pérdida supera `trigger_pct`, activa un análisis SMC+pressure rápido para decidir si cerrar antes del SL.

```json
"danger_check": { "trigger_pct": 999, "pressure_failsafe_pct": 999 }
```

### Profit Lock

**Estado actual: DESACTIVADO (trigger_pct: 999)**

Mueve el SL a `entry + floor_pct × distancia_entry_tp` cuando el precio gana `trigger_pct`. Similar a BE pero proporcional a la distancia al TP.

```json
"profit_lock": { "trigger_pct": 999, "floor_pct": 999 }
```

---

## Pressure-1m — el mecanismo activo

Se inicia en el mismo momento que se abre la posición (`startInternal()`).

```typescript
// Secuencia en startInternal():
state.pressureActive = true;
this.persistState();
void this.pressure1m.start({
  symbol, direction, entryPrice,
  onExit: (reason) => {
    process.stdout.write(`ALERT:COLIBRI:PRESSURE_EXIT sym=${symbol} ${reason}\n`);
    void this.executeClose(symbol, state, reason, 'PRESSURE_EXIT');
  },
});
```

Ver [pressure-1m.md](pressure-1m.md) para detalle completo de las 4 condiciones.

---

## Flujo de cierre

### Por TP/SL (Binance cierra automáticamente)

```
Guard detecta que la posición ya no existe en Binance
→ determina outcome (TP_HIT / SL_HIT) comparando exit_price con tp/sl
→ llama onClose callback
→ ColibriService actualiza el trade log con resultado final
→ Guard se detiene para ese símbolo
```

### Por Pressure-1m

```
Pressure detecta score ≥ threshold
→ llama onExit(reason)
→ Guard ejecuta BinanceCustomFuturesNewOrder MARKET (cierre inmediato)
→ emite ALERT:COLIBRI:PRESSURE_EXIT a stdout
→ outcome: 'PRESSURE_EXIT'
```

### Manual (endpoint HTTP)

```
POST /colibri/close/:symbol
→ Guard ejecuta cierre MARKET
→ outcome: 'MANUAL'
```

---

## Configuración en colibri-params.json

Todos los parámetros se leen del JSON en caliente — no requieren restart:

```json
{
  "SUIUSDT": {
    "break_even_lock":   { "trigger_pct": 999, "floor_pct": 999 },
    "profit_lock":       { "trigger_pct": 999, "floor_pct": 999 },
    "danger_check":      { "trigger_pct": 999, "pressure_failsafe_pct": 999 },
    "pressure_1m": {
      "exit_score_threshold": 5,
      "cvd_adverse_threshold": -0.8,
      "no_progress_minutes": 15,
      "no_progress_min_move_pct": 0.2,
      "use_5m_filter": true,
      "consecutive_exit_candles": 3
    }
  }
}
```

**Activar BE lock en producción:** cambiar `trigger_pct` de 999 a un valor real (ej. 0.5). El motor lo leerá en el siguiente ciclo sin restart.

---

## Logs en producción

```
# Apertura
[ColibriGuard] SUIUSDT SHORT iniciado — entry=3.847 tp=3.808 sl=3.885
[Pressure1m] SUIUSDT — baseline1m=84231 baseline5m=612400 mode=ACTIVE

# Tick normal (cada 60s, silencioso si wouldExit=false)
{"t":5,"dir":"bear","net":-0.45,"vol":142000,"vsBase":1.68,"exitScore":0.8,"wouldExit":false}

# Pre-warning (exitScore ≥ 70% del threshold)
[Pressure1m] ⚠ SUIUSDT score=3.6/5 — acercándose al umbral de salida

# Cierre por pressure
ALERT:COLIBRI:PRESSURE_EXIT sym=SUIUSDT condA-reversal: 5m bear body=0.61 vol5m=2.1x cvd=-1.2

# Cierre por TP (Binance)
[ColibriGuard] SUIUSDT — TP_HIT detectado (exit=3.808)
```
