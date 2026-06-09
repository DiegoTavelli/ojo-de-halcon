# RSI State Persistence — IC Matrix
**Fecha:** 2026-06-08  
**Estado:** Mesa de trabajo — diseño previo a implementación

---

## Diagnóstico: qué está pasando ahora

### Problema 1 — Tarjeta "congelada"
El motor hace tick cada 60 segundos. Entre ticks no hay ningún evento. La UI hace polling HTTP cada 5s, pero los datos solo cambian cada 60s. Para el trader, la tarjeta parece frozen entre minutos.

**Root cause:** no hay WebSocket push. El frontend pregunta; el motor no notifica.

### Problema 2 — Pico RSI no capturado
ETH llegó a RSI=69.2 en una vela. La siguiente vela cerró en RSI=58.8 (caída de 10.2pp).  
Condición de producción: `currentRsi >= 60 && currentRsi < prevRsi` → falla porque 58.8 < 60.  

El campo `m1RsiExtreme` del SwingState ya existe para trackear el máximo RSI visto, pero **solo se actualiza dentro de la fase `WAITING_M1`** y no se usa para detectar M1 retroactivamente. El pico queda invisible para el sistema.

### Problema 3 — RSI se recalcula desde cero en cada tick
Cada tick fetcha 60 velas desde Binance y corre el loop de Wilder completo.  
Con 26 símbolos = 26 API calls/min innecesariamente.  
El estado de Wilder (`ag`, `al`) podría persistirse y actualizarse con 1 sola vela nueva.

### Problema 4 — Sin historial RSI para visualización
No hay array de RSI acumulado por ventana. La UI solo recibe `currentRsi` y `prevRsi` (2 puntos). No se puede dibujar ningún mini-chart del comportamiento RSI desde que abrió la ventana.

### Problema 5 — pending.json no es compatible con Mongoose sin cambios
El diseño actual puede adaptarse, pero `rsiHistory` y `peakRsi` hay que agregarlos ahora para que la migración sea mecánica (sin cambios de lógica).

---

## Lo que el código ya tiene bien

| Cosa | Estado | Archivo |
|------|--------|---------|
| `m1RsiExtreme` tracking | ✅ existe, pero scope limitado | `failure-swing-entry.service.ts` |
| `lastTickRsi` / `lastTickPrevRsi` para UI | ✅ funciona | mismo |
| Wilder incremental `ag`/`al` en memoria | ✅ calcula bien | `failure-swing-entry.service.ts:64` |
| `pending.json` serializado por símbolo | ✅ estructura buena | `entry-executor.service.ts` |
| `matrix_history_v1` JSONL por día | ✅ base sólida | `matrix-history.ts` |

---

## Puntos de ataque (en orden de prioridad)

### Punto 1 — Persistir estado Wilder (incremental RSI)

**Objetivo:** eliminar el fetch de 60 velas en cada tick.  
**Cómo:**  
- Agregar `wilderAg: number` y `wilderAl: number` al `SwingState` persistido en `pending.json`
- En el primer tick: fetch 60 velas → seed del estado Wilder → guardar en SwingState
- En ticks siguientes: fetch solo la última vela cerrada → actualizar Wilder incrementalmente
- En recovery (motor reinicia): si el SwingState tiene `wilderAg > 0`, usarlo; sino, refetch completo

**Impacto:** de 60 API calls/min a ~2 calls/min (solo las velas 1h/4h para Lupa ya existentes).

---

### Punto 2 — Ring buffer RSI por ventana activa

**Objetivo:** tener historial RSI para sparkline en UI y para detectar picos perdidos.  
**Cómo:**  
- Agregar `rsiHistory: number[]` al SwingState (máximo 60 entradas → ~4 horas de ventana en 15m)
- Cada tick hace `push(currentRsi)` y si `length > 60` hace `shift()`
- **Para Mongoose:** serializar como string CSV en `pending.json` — `"72.1,70.3,68.8,..."` → `split(',').map(Number)` al leer
- En recovery: re-seed desde Binance para los últimos N ticks antes del reinicio

**Impacto:** permite mini-chart RSI en la tarjeta. También permite detectar picos retrospectivos.

---

### Punto 3 — peakRsi incondicional

**Objetivo:** nunca perder el pico máximo RSI visto en la ventana, independientemente de la fase.  
**Cómo:**
```typescript
// Al inicio de checkSwing(), antes de cualquier lógica de fase:
if (direction === 'SHORT') {
  state.swingState.peakRsi = Math.max(state.swingState.peakRsi ?? 0, currentRsi);
  state.swingState.peakRsiAt = currentRsi === state.swingState.peakRsi ? Date.now() : state.swingState.peakRsiAt;
} else {
  state.swingState.peakRsi = Math.min(state.swingState.peakRsi ?? 100, currentRsi);
}
```
- **Persistir** `peakRsi` y `peakRsiAt` en `pending.json`
- Exponer en endpoint `/ic-matrix/status` junto al resto del swingState
- **Uso en Lupa:** si `peakRsi >= 69` (SHORT), el score de RSI height debería calcularse desde el pico visto, no desde el RSI actual

---

### Punto 4 — Missed M1 Recovery Gate

**Objetivo:** si RSI estuvo en zona M1 pero cayó abruptamente, no ignorarlo.  
**Condición:** `peakRsi >= M1_THRESHOLD && currentRsi < M1_THRESHOLD && currentRsi < peakRsi`  
**Acción:** sintetizar M1 con `m1Rsi = peakRsi` y `m1Price` del tick en que ocurrió

Esto es lo que el usuario llama "activar capa Lupa en ese momento exacto entendiendo el pico anterior".

**Importante:** antes de implementar, backtestear el impacto (ver Pendiente 2 en `docs/auditoria/pendientes-backtest-produccion.md`). La decisión de producción depende del resultado del backtest.

---

### Punto 5 — WebSocket push (NestJS Gateway)

**Objetivo:** eliminar la sensación de tarjeta congelada. El motor notifica; el frontend escucha.  
**Cómo:**
- Agregar `@WebSocketGateway({ cors: true })` en el motor NestJS
- En cada tick de `checkSwing()`, emitir `rsi:update` con:
  ```typescript
  { symbol, currentRsi, prevRsi, peakRsi, phase, rsiHistory: [...últimos N], updatedAt }
  ```
- Frontend: reemplazar el `setInterval` de 5s por `socket.on('rsi:update', ...)`
- **Compatibilidad:** el polling HTTP sigue como fallback. WebSocket es additive.

**Impacto en UX:** latencia de actualización pasa de ~5s (polling) a <200ms (push en mismo tick).

---

### Punto 6 — Mini-chart RSI en tarjeta UI

**Objetivo:** el trader ve el RSI graficado desde que la ventana está activa.  
**Depende de:** Punto 2 (rsiHistory) y Punto 5 (WebSocket o al menos más datos en polling).  
**Cómo:**
- En la tarjeta de ETH, debajo de la barra de progreso `Faltan X.Xpp → 60`:
  - Sparkline de ~120×40px con los N últimos RSI values del `rsiHistory`
  - Línea horizontal en 60 (threshold SHORT) o 40 (threshold LONG)
  - Punto rojo/verde marcando el `peakRsi`
- Librería: `recharts` `<LineChart>` minimal (ya en el proyecto probablemente), o canvas puro si no está instalada

---

## Diseño del SwingState extendido (compatible Mongoose)

```typescript
interface SwingStatePersisted {
  // Ya existente
  phase: string;
  m1Rsi: number;
  m1Price: number;
  m1High: number;
  pullbackRsi: number;
  pullbackPrice: number;
  lupaScore: number;
  enterOnM1: boolean;
  lupaCapitalRatio: number;

  // NUEVO — Punto 1
  wilderAg?: number;          // Wilder avg gain (incremental RSI)
  wilderAl?: number;          // Wilder avg loss

  // NUEVO — Punto 3
  peakRsi?: number;           // max RSI visto (SHORT) / min RSI visto (LONG)
  peakRsiAt?: number;         // timestamp del pico

  // NUEVO — Punto 2
  rsiHistory?: string;        // CSV "72.1,70.3,..." para JSON; array en Mongoose
  rsiHistoryStartAt?: number; // timestamp del primer entry en rsiHistory

  // NUEVO — metadata para Mongoose
  windowOpenedAt?: number;    // = startedAt de la ventana
}
```

**MongoDB time-series schema (futuro):**
```js
{
  metadata: { symbol: "ETHUSDT", windowId: "MTX-20260608-ETH-SHORT-..." },
  timestamp: ISODate,
  rsi: 58.8,
  rsiPeak: 69.2,
  phase: "WAITING_M1",
  close: 1695.40
}
// colección separada para outcomes (immutable time-series no permite updates)
{
  windowId: "MTX-20260608-ETH-SHORT-...",
  outcome: "INVALIDATED",
  reason: "FRESH_GATE",
  closedAt: ISODate
}
```

---

## Orden de implementación recomendado

1. **Punto 3 + Punto 1** — `peakRsi` incondicional + Wilder incremental. Son cambios solo en `failure-swing-entry.service.ts`. Sin cambios de UI. Impacto inmediato en detección.

2. **Punto 2** — Ring buffer `rsiHistory`. Requiere ajustar la serialización en `entry-executor.service.ts`. Sin cambios de UI aún.

3. **Punto 6** — Mini-chart en UI. Pequeño componente React. Requiere Punto 2 para tener datos.

4. **Punto 5** — WebSocket. Opcional pero alto impacto visual. Puede hacerse después.

5. **Punto 4** — Missed M1 Recovery. SOLO después de backtestear el impacto (Pendiente 2).

---

## Lo que no tocar

- La lógica de scoring Lupa v3 — ya validada y alineada con producción
- El framework de backtesting — los cambios de detección van primero a un test file
- El `matrix_history_v1` JSONL schema — ya es la base correcta

---

*Próxima acción: confirmar orden de implementación con el trader, luego ejecutar punto por punto.*
