# Operador — Gestión autónoma de posiciones abiertas

El Operador es la capa post-entrada del sistema. Mientras Ojo de Halcón cubre
la detección y entrada, el Operador monitorea la posición desde que está abierta
hasta que se cierra. Aplica automáticamente las decisiones de gestión que antes
se hacían "a ojo" en cada sesión.

**Estado:** Módulo 1 (TP Guard + Cascade) operativo dentro del motor NestJS.

---

## Arquitectura — el Operador vive dentro del motor

A partir de mayo 2026, el Operador no es un proceso PM2 separado. Todo el
monitoreo corre dentro del motor NestJS (`ColibriGuardService`) en el mismo
proceso que mantis y el resto del sistema.

```
ANTES (proceso PM2 efímero por posición):
  pm2 start colibri-guard.cjs --name "colibri-guard-TAGUSDT" -- [args]
  pm2 logs colibri-guard-TAGUSDT
  pm2 delete colibri-guard-TAGUSDT

AHORA (HTTP al motor, estado persistido):
  POST http://localhost:7331/colibri-guard/start  ← registrar watcher
  GET  http://localhost:7331/colibri-guard/status ← ver watchers activos
  POST http://localhost:7331/colibri-guard/cascade/:symbol ← activar cascade
  DELETE http://localhost:7331/colibri-guard/:symbol ← detener watcher
```

**Ventajas del motor unificado:**
- Un solo `pm2 logs motor` para ver todo — mantis + colibri-guard + capital
- Si el motor se reinicia, los watchers se recuperan automáticamente desde
  `data/colibri-guard-state.json` (persistencia automática)
- Sin procesos huérfanos — el watcher vive mientras dure el motor
- El Operador puede activarse desde Claude sin necesidad de terminal

---

## Jerarquía de herramientas — siempre motor primero

El Operador tiene dos capas de herramientas. Usar siempre en este orden:

### Capa 1 — Motor HTTP (preferida, siempre primero)

El motor expone toda la gestión del Operador via HTTP. Claude llama estas
rutas directamente con `Invoke-RestMethod` o cualquier cliente HTTP.

| Acción | Herramienta |
|--------|-------------|
| Registrar watcher nuevo | `POST /colibri-guard/start` |
| Ver watchers activos | `GET /colibri-guard/status` |
| Activar cascade (TS1 colocado) | `POST /colibri-guard/cascade/:symbol` |
| Detener watcher | `DELETE /colibri-guard/:symbol` |
| Ver mantis activos | `GET /mantis/status` |
| Activar scanner mantis | `POST /mantis/activate` |
| Desactivar scanner mantis | `DELETE /mantis/deactivate/:symbol` |

El motor no requiere que el usuario esté disponible — detecta, alerta y
persiste el estado sin intervención.

### Capa 2 — MCP (solo para acciones directas sobre Binance)

Las tools MCP se usan para acciones que el motor delega a Claude:
cancelar el TP fijo, colocar el TS de cascada, consultar posición real.
**No son el canal primario de monitoreo** — el motor ya monitorea solo.

| Cuándo usar | Tool MCP |
|-------------|----------|
| Ver posición abierta | `BinanceCustomFuturesAccount` |
| Ver algo-id del TP activo | `BinanceCustomFuturesAlgoOpenOrders` |
| **Cancelar TP fijo** (al recibir ALERT:TP_ZONE) | `BinanceCustomFuturesCancelAlgoOrder` |
| **Colocar Trailing Stop** (al recibir ALERT:TP_ZONE) | `BinanceCustomFuturesAlgoOrder` |

### Capa 3 — Emergencia (motor caído)

Si el motor está caído y hay una posición abierta que necesita acción urgente:
1. Usar MCP directamente: `BinanceCustomFuturesAlgoOrder` para colocar TS/SL manual
2. Luego levantar el motor: `pm2 start dist/main.js --name motor`
3. Re-registrar el watcher via POST (o verificar que la persistencia lo recuperó)

El motor caído **no cierra posiciones** — Binance gestiona los algo-orders
independientemente. La emergencia es solo pérdida de alertas, no de capital.

---

## Cómo activar el Operador

El operador de turno (Diego o Manuel) abre sesión y dice:

```
"Activá el Operador en [SÍMBOLO]"
```

Claude ejecuta el flujo completo. **El usuario NO necesita estar disponible
durante la operación** — el motor monitorea y alerta solo cuando hay algo
concreto que decidir.

---

## Flujo de activación (vía motor)

```
1. Claude llama BinanceCustomFuturesAccount  [MCP]
   → confirma posición abierta: símbolo, lado (SHORT/LONG), qty, entry price

2. Claude llama BinanceCustomFuturesAlgoOpenOrders  [MCP]
   → obtiene tpAlgoId + slAlgoId activos y sus precios

3. Claude POST /colibri-guard/start  [Motor HTTP]
   {
     "symbol":   "TAGUSDT",
     "side":     "SHORT",
     "entry":    0.0009496,
     "tp":       0.00075,
     "qty":      50000,
     "slAlgoId": 3000001408737447,
     "tpAlgoId": 3000001408737448
   }

4. Claude configura Claude Code Monitor sobre "pm2 logs motor --raw"
   Patrón: ALERT:colibri_guard:TP_ZONE|ALERT:colibri_guard:TP_HIT

5. Claude reporta al usuario:
   "✅ Operador activo en TAGUSDT. Motor monitoreando.
    Próxima alerta cuando quede ≤8% al TP ($0.00075)."
```

---

## Módulo 1 — TP Guard + Cascade

**Implementación:** `ColibriGuardService` dentro del motor NestJS.

**Propósito:** Detectar cuando el precio se acerca al TP fijo y, en ese momento
preciso, reemplazarlo por un Trailing Stop con callback calibrado al momentum real.

**Por qué en el momento preciso y no antes:**

- El TS puesto antes activa demasiado temprano — puede cerrar por un pullback
  técnico antes de que el precio llegue al TP original
- En la zona del TP, ya tenés PnL asegurado: el TS es upside extra, no riesgo
- El callback óptimo (4% o 5%) solo se puede elegir bien con el snapshot de ese momento

### Señales del motor (via stdout PM2)

```
[TICK] <ts> <SYMBOL> price=X pnl=+X% dist_tp=X% rsi=X fund=X%
→ Chequeo normal. Claude no actúa.

ALERT:colibri_guard:TP_ZONE <SYMBOL> <SIDE> <ts>
price=X tp=X dist_to_tp=X% pnl=+X%
rsi_15m=X descent_3c=X% vol=Xx fund=X%
callback_sugerido=X%
accion: cancelar tpAlgoId=XXX → colocar TS activacion=X callback=X%
→ Claude actúa: evalúa snapshot y ejecuta el swap.

ALERT:colibri_guard:TP_HIT <SYMBOL> <SIDE> <ts>
price=X tp=X pnl=+X%
→ Backup: el TP fijo se ejecutó. Motor detiene el watcher solo.

ALERT:MANTIS:POSITION_CLOSED <SYMBOL> outcome=TP_HIT|SL_HIT|MANUAL
→ Posición cerrada (si fue abierta por Mantis). Log final.
```

### Acción de Claude al recibir ALERT:colibri_guard:TP_ZONE

```
1. Leer snapshot del alert:
   rsi_15m, descent_3c, vol, funding, callback_sugerido

2. Evaluar si el callback sugerido es correcto:
   - RSI < 35 → oversold → rebote probable → callback = 5%
   - descent_3c > 1% Y vol > 1.2x Y RSI > 38 → momentum fuerte → callback = 4%
   - Funding muy alto (>0.1%) → más caída posible → callback = 4% aceptable
   - Duda → callback = 5% (conservador siempre gana frente a perder la posición)

3. Cancelar TP fijo vía MCP:
   BinanceCustomFuturesCancelAlgoOrder(tpAlgoId)

4. Colocar Trailing Stop vía MCP:
   BinanceCustomFuturesAlgoOrder(
     symbol, side=SHORT, type=TRAILING_STOP_MARKET,
     activationPrice=precio_actual,  ← el alert ya lo da
     callbackRate=N,                 ← 4 o 5, según paso 2
     closePosition=true,
     positionSide=SHORT              ← producción Hedge Mode
   )

5. Notificar al motor que el cascade está activo:  [Motor HTTP]
   POST /colibri-guard/cascade/SYMBOL  { "ts1Callback": N }
   → El motor pasa a cascade mode: monitorea si el TS fue barrido por spike
     y puede colocar TS2 si hay momentum adicional

6. Reportar en chat:
   "🎯 TP Guard ejecutado: TP $X cancelado → TS activado a $X, callback N%
    PnL asegurado: +X% | Cascade activo. Próxima alerta solo si hay acción extra."
```

### Parámetros del callback — tabla de decisión

| RSI 15m al alert | Descent 3 velas | Volumen    | Callback     |
| ---------------- | --------------- | ---------- | ------------ |
| < 35 (oversold)  | cualquiera      | cualquiera | **5%** |
| 35–50           | < 1%            | cualquiera | **5%** |
| 35–50           | > 1%            | < 1.2x     | **5%** |
| > 38             | > 1%            | > 1.2x     | **4%** |
| N/A              | cualquiera      | cualquiera | **5%** |

**Regla base:** ante la duda, 5%. Un callback de 4% en una coin volátil puede
barrer el TS por un micro-rebote y dejarte afuera antes del objetivo real.

---

## Ciclo completo del Operador

```
1. Claude (MCP):  BinanceCustomFuturesAccount + AlgoOpenOrders
   → confirma posición, obtiene slAlgoId + tpAlgoId

2. Claude (HTTP): POST /colibri-guard/start
   → motor persiste en data/colibri-guard-state.json, tick cada 60s

3. Claude: configura Claude Code Monitor sobre "pm2 logs motor --raw"
   Patrón: ALERT:colibri_guard:TP_ZONE|ALERT:colibri_guard:TP_HIT

4. Motor chequea precio cada 60s en silencio

5a. ALERT:colibri_guard:TP_ZONE →
      Claude (MCP):  CancelAlgoOrder(tpAlgoId)
      Claude (MCP):  AlgoOrder con TRAILING_STOP_MARKET + callback elegido
      Claude (HTTP): POST /colibri-guard/cascade/:symbol { ts1Callback: N }
      Posición continúa con TS activo. Cascade monitorea acción extra.

5b. ALERT:colibri_guard:TP_HIT →
      TP fijo se ejecutó en Binance. Motor detiene watcher solo.
      Posición cerrada con ganancia asegurada.

5c. ALERT:MANTIS:POSITION_CLOSED →
      Mantis cerró la posición (TP/SL/MANUAL). Log final.
```

---

## Integración con Mantis

Cuando Mantis entra en una posición, **activa el Operador automáticamente**:

```typescript
// MantisService.enter() llama directamente (sin pasar por HTTP):
this.ColibriGuard.start({ symbol, side, entry, tp, qty, slAlgoId, tpAlgoId, onClose: ... });
```

No se necesita activación manual cuando la entrada viene de Mantis. Solo activar
manualmente si:
- La posición fue abierta manualmente en Binance (sin Mantis)
- El motor fue reiniciado: verificar primero con `GET /colibri-guard/status` —
  la persistencia lo recupera automáticamente si el state file existe

---

## Referencia rápida — comandos PowerShell

```powershell
# Registrar watcher (posición abierta manualmente fuera de Mantis)
Invoke-RestMethod -Method POST "http://localhost:7331/colibri-guard/start" `
  -ContentType "application/json" `
  -Body '{"symbol":"TAGUSDT","side":"SHORT","entry":0.0009496,"tp":0.00075,"qty":50000,"slAlgoId":123,"tpAlgoId":456}'

# Ver watchers activos
Invoke-RestMethod "http://localhost:7331/colibri-guard/status"

# Activar cascade manualmente (TS1 ya colocado por Claude vía MCP)
Invoke-RestMethod -Method POST "http://localhost:7331/colibri-guard/cascade/TAGUSDT" `
  -ContentType "application/json" `
  -Body '{"ts1Callback":4}'

# Detener watcher (posición cerrada manualmente)
Invoke-RestMethod -Method DELETE "http://localhost:7331/colibri-guard/TAGUSDT"

# Alternativa CLI thin launcher (registra en motor y sale inmediatamente)
node scripts/monitor/colibri-guard.cjs `
  --symbol=TAGUSDT --side=SHORT `
  --entry=0.0009496 --tp=0.00075 --qty=50000 `
  --sl-algo-id=123 --tp-algo-id=456
```

---

## Módulos futuros del Operador (planificados)

### Módulo 2 — SL Adaptativo (pendiente)

Cuando la posición está en ganancia significativa (>8%), mover el SL al
break-even o a un nivel de ganancia mínima garantizada.

Señal: `ALERT:colibri_guard:SL_MOVE` cuando pnl > umbral configurable.
Acción: Claude usa `BinanceCustomFuturesCancelAlgoOrder` + `AlgoOrder` para reubicar SL.

### Módulo 3 — Split de cierre parcial (pendiente)

En posiciones con alta confianza, cerrar 60% al primer objetivo y dejar 40%
correr. Requiere `BinanceCustomFuturesNewOrder (reduceOnly: true)` antes del TS.

### Módulo 4 — Re-entry guard (pendiente)

Después de cierre parcial o salida por TS, evaluar si hay condiciones para
re-entrar. Para monedas con múltiples legs de dump.

---

## Lecciones aprendidas que originaron el Operador

**BUSDT, 1 mayo 2026:**
- Entrada SHORT a $0.3108. Pump +133%, RSI 4h 89.4, funding +0.10%.
- El precio tocó $0.276 (−11% del entry) pocas horas después de entrar.
- No había TP1 en ese nivel → oportunidad perdida de asegurar ganancia.
- **Lección:** el TP o TS tiene que estar antes de que el precio llegue.
  El TP Guard resuelve esto: monitorea y actúa en el momento correcto.

**TAGUSDT, 1 mayo 2026:**
- Entrada SHORT a $0.0009496. TP en $0.00075. Precio avanzando +7.3%.
- Sin monitoreo activo entre sesiones.
- **Lección:** una posición avanzando bien también necesita vigilancia —
  el TP puede quedar corto si la caída continúa.

**Ciclo completo del Operador:**

```

