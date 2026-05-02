# Operador — Gestión autónoma de posiciones abiertas

El Operador es la capa post-entrada del sistema. Mientras Ojo de Halcón cubre
la detección y entrada, el Operador monitorea la posición desde que está abierta
hasta que se cierra. Aplica automáticamente las decisiones de gestión que antes
se hacían "a ojo" en cada sesión.

**Estado:** Módulo 1 (TP Guard) operativo. Módulos futuros planificados abajo.

---

## Cómo activar el Operador

El operador de turno (Diego o Manuel) abre sesión y dice:

```
"Activá el Operador en [SÍMBOLO]"
```

Claude ejecuta el flujo de confirmación y lanza el watcher. **El usuario NO necesita
estar disponible durante la operación** — el watcher corre solo y alerta solo cuando
hay algo concreto que decidir.

---

## Flujo de activación

```
1. Claude llama BinanceCustomFuturesAccount
   → confirma posición abierta: símbolo, lado (SHORT/LONG), tamaño, entry price

2. Claude llama BinanceCustomFuturesAlgoOpenOrders para el símbolo
   → obtiene algo_id del TP activo y su precio

3. Claude calcula el alert-pct dinámico:
   → default: 8% (alertar cuando quede ≤8% para el TP)
   → ajustar si hay soporte estructural visible entre precio actual y TP

4. Claude lanza:
   node scripts/monitor/tp-watcher.cjs \
     --symbol=XXXUSDT \
     --tp=X.XXX \
     --entry=X.XXX \
     --algo-id=XXXXXXXXXX \
     --side=SHORT \
     --alert-pct=8 \
     --interval=1

5. Claude configura Claude Code Monitor sobre el proceso con patrón:
   ALERT:TP_ZONE|ALERT:TP_HIT

6. Claude reporta al usuario:
   "✅ Operador activo en XXXUSDT. Vigilando. Próxima alerta cuando queden ≤8% al TP."
```

---

## Módulo 1 — TP Guard

**Archivo:** `scripts/monitor/tp-watcher.cjs`

**Propósito:** Detectar cuando el precio se acerca al TP fijo y, en ese momento
preciso, reemplazarlo por un Trailing Stop con callback calibrado al momentum real.

**Por qué en el momento preciso y no antes:**

- El TS puesto antes activa demasiado temprano — puede cerrar por un pullback técnico
  antes de que el precio llegue al TP original
- En la zona del TP, ya tenés PnL asegurado: el TS es upside extra, no riesgo
- El callback óptimo (4% o 5%) solo se puede elegir bien con el snapshot de ese momento

### Señales del watcher

```
[TICK] <ts> <SYMBOL> price=X pnl=+X% dist_tp=X% rsi=X fund=X%
→ Chequeo normal. Claude no actúa.

ALERT:TP_ZONE <SYMBOL> <SIDE> <ts>
price=X tp=X dist_to_tp=X% pnl=+X%
rsi_15m=X descent_3c=X% vol=Xx fund=X%
callback_sugerido=X%
accion: cancelar algo_id=XXX → colocar TS activacion=X callback=X%
→ Claude actúa: evalúa snapshot y ejecuta el swap.

ALERT:TP_HIT <SYMBOL> <SIDE> <ts>
price=X tp=X pnl=+X%
→ Backup: el TP fijo se ejecutó. Watcher termina solo.
```

### Acción de Claude al recibir ALERT:TP_ZONE

```
1. Leer snapshot del alert:
   rsi_15m, descent_3c, vol, funding, callback_sugerido

2. Evaluar si el callback sugerido es correcto:
   - RSI < 35 → oversold → rebote probable → callback = 5%
   - descent_3c > 1% Y vol > 1.2x Y RSI > 38 → momentum fuerte → callback = 4%
   - Funding muy alto (>0.1%) → más caída posible → callback = 4% aceptable
   - Duda → callback = 5% (conservador siempre gana frente a perder la posición)

3. Cancelar TP fijo:
   BinanceCustomFuturesCancelAlgoOrder(algoId)

4. Colocar Trailing Stop:
   BinanceCustomFuturesAlgoOrder(
     symbol, side=SHORT, type=TRAILING_STOP_MARKET,
     activationPrice=precio_actual,  ← el watcher ya lo da
     callbackRate=N,                 ← 4 o 5, según paso 2
     closePosition=true,
     positionSide=SHORT              ← producción Hedge Mode
   )

5. Reportar en chat:
   "🎯 TP Guard ejecutado: TP $X cancelado → TS activado a $X, callback N%
    PnL asegurado: +X% | Si sigue bajando, TS captura más."
```

### Parámetros del callback — tabla de decisión

| RSI 15m al alert | Descent 3 velas | Volumen    | Callback     |
| ---------------- | --------------- | ---------- | ------------ |
| < 35 (oversold)  | cualquiera      | cualquiera | **5%** |
| 35–50           | < 1%            | cualquiera | **5%** |
| 35–50           | > 1%            | < 1.2x     | **5%** |
| > 38             | > 1%            | > 1.2x     | **4%** |
| N/A              | cualquiera      | cualquiera | **5%** |

**Regla base:** ante la duda, 5%. Un callback de 4% en una coin volátil puede comer
el TS por un micro-rebote y dejarte afuera antes del objetivo real.

---

## Módulos futuros del Operador (planificados)

Estos módulos se van a desarrollar a medida que los validemos operacionalmente.
Cada uno nace de algo que ahora hacemos "a ojo" en sesión.

### Módulo 2 — SL Adaptativo (pendiente)

Cuando la posición está en ganancia significativa (ej: >8%), mover el SL al break-even
o a un nivel de ganancia mínima garantizada. Hoy lo hacemos manualmente al revisar.

Señal: `ALERT:SL_MOVE` cuando pnl > umbral configurable.

### Módulo 3 — Split de cierre parcial (pendiente)

En posiciones con alta confianza, cerrar 60% al primer objetivo y dejar 40% correr.
El TP Guard actual cierra toda la posición. Este módulo gestiona el close parcial
via `BinanceCustomFuturesNewOrder (reduceOnly: true)` antes de colocar el TS.

### Módulo 4 — Re-entry guard (pendiente)

Después de un cierre parcial o de una salida por TS, evaluar si hay condiciones
para re-entrar. Hoy no se hace — se analizó y descartó para las posiciones actuales,
pero tiene sentido para monedas con múltiples legs de dump.

---

## Lecciones aprendidas que originaron el Operador

**BUSDT, 1 mayo 2026:**

- Entrada SHORT a $0.3108. Pump +133%, RSI 4h 89.4, funding +0.10%.
- El precio tocó $0.276 (−11% del entry) pocas horas después de entrar.
- No había TP1 colocado en ese nivel → oportunidad perdida de asegurar ganancia.
- **Lección:** el TP o TS tiene que estar antes de que el precio llegue, no después.
  El TP Guard resuelve esto: monitorea y actúa en el momento correcto sin intervención.

**TAGUSDT, 1 mayo 2026:**

- Entrada SHORT a $0.0009496. TP en $0.00075, algoId `#3000001408737447`.
- Precio avanzando bien (+7.3%) pero sin monitoreo activo entre sesiones.
- **Lección:** una posición avanzando bien también necesita vigilancia —
  el TP puede quedar corto si la caída continúa, y solo lo sabés si alguien vigila.

---

## Integración con PM2

**Diseño: los tp-watchers son procesos efímeros, no entradas del ecosystem.**

`ecosystem.config.cjs` es para servicios persistentes (`motor`, `detector`). Un tp-watcher
vive lo que dura el trade — parámetros únicos por posición, termina solo cuando el TP se
ejecuta. Quemarlo en el ecosystem requeriría editar el archivo por cada trade nuevo.

**La solución es `pm2 start` inline dinámico:**

PM2 permite pasar args al script con `--` como separador. El Operador genera el comando
con los parámetros exactos del trade sin tocar ningún archivo de config:

```bash
# Lanzar watcher para una posición
pm2 start scripts/monitor/tp-watcher.cjs \
  --name "tp-watcher-TAGUSDT" \
  --no-autorestart \
  -- \
  --symbol=TAGUSDT --tp=0.00075 --entry=0.0009496 \
  --algo-id=3000001408737447 --side=SHORT --alert-pct=8

# Verificar que arrancó
pm2 logs tp-watcher-TAGUSDT --lines 3

# Ver todos los watchers activos
pm2 list | grep tp-watcher

# Cuando la posición se cierra
pm2 delete tp-watcher-TAGUSDT
```

**Ciclo completo del Operador:**

```
1. BinanceCustomFuturesAlgoOpenOrders → obtener algo-id del TP
2. pm2 start ... --name "tp-watcher-XXXUSDT" --no-autorestart -- [args]
3. Claude Code Monitor sobre stdout PM2 → patrón: ALERT:TP_ZONE|ALERT:TP_HIT
4. ALERT:TP_ZONE → Claude actúa: swap TP → TS
5. ALERT:TP_HIT → proceso ya terminó con exit 0; pm2 delete tp-watcher-XXXUSDT
```

**Por qué `--no-autorestart`:**
Cuando el TP se ejecuta, el script llama `process.exit(0)`. PM2 interpreta exit 0 como
fin limpio y no reinicia. Sin ese flag, PM2 lo reiniciaría igual y el watcher quedaría
corriendo sobre una posición ya cerrada.

**Un solo Monitor para múltiples watchers:**
Si hay dos posiciones abiertas simultáneamente, corren dos procesos PM2 con nombres
distintos. El Claude Code Monitor puede escuchar `pm2 logs --raw` y filtrar
`ALERT:TP_ZONE|ALERT:TP_HIT` — captura alertas de ambos símbolos en un solo Monitor.

---

## Integración con el detector-v2

El Operador y el detector-v2 pueden correr simultáneamente sobre el mismo proceso PM2
o en instancias separadas. No comparten state file — son independientes.

```
PM2 proceso "detector"  → detector-v2.cjs  busca nuevas entradas (SOL u otro símbolo)
Proceso manual          → tp-watcher.cjs   vigila posición abierta (BUSDT, TAGUSDT)
```

El Claude Code Monitor escucha ambos stdout con patrones distintos:

- Detector: `ALERT:SHORT:BB_SIGNAL|ALERT:LONG:BB_SIGNAL`
- TP Guard:  `ALERT:TP_ZONE|ALERT:TP_HIT`

---

## Referencia rápida — comandos

```bash
# Activar TP Guard para SHORT en BUSDT
node scripts/monitor/tp-watcher.cjs \
  --symbol=BUSDT \
  --tp=0.245 \
  --entry=0.3108 \
  --algo-id=XXXXXXXXXX \
  --side=SHORT \
  --alert-pct=8 \
  --interval=1

# Test rápido (una sola corrida)
node scripts/monitor/tp-watcher.cjs \
  --symbol=BUSDT --tp=0.245 --entry=0.3108 --side=SHORT --mode=once

# Alert personalizado: alertar cuando quede ≤5% (zona más ajustada)
node scripts/monitor/tp-watcher.cjs \
  --symbol=TAGUSDT --tp=0.00075 --entry=0.0009496 --algo-id=3000001408737447 \
  --side=SHORT --alert-pct=5
```
