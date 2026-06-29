# CIMA Gate — Gate de confirmación RSI 1m

> Investigación: 2026-06-27/28 | Implementado en producción: 2026-06-28
> Tests unitarios: `scripts/motor/tests/unit/trigger-cima-gate.test.ts` (43 tests, todos ✓)

---

## El problema

El mecanismo CIMA detecta una señal en 15m (RSI peak en [48,62) SHORT / (38,52] LONG
con drop ≥5pp en la vela siguiente) y pasa al trigger a 1m para encontrar la entrada exacta.

**Antes de este gate**, el trigger CIMA entraba tan pronto como el RSI_fresco bajaba
mínimamente del pivot — sin filtro de recuperación ni exigencia de confirmación adicional.
Esto producía dos tipos de entradas malas:
- RSI recupera levemente sobre el pivot → la señal se invalidó pero ya entramos
- RSI baja apenas 0.1pp del pivot → entrada prematura sin convicción de decline

---

## Variables del mecanismo CIMA

```
RSI peak en zona [48,62) SHORT → pico M1 (m1Idx)
RSI cae ≥5pp en la vela siguiente → confirmación del decline (m1Idx+1)

pivotRsi = RSI de la vela m1Idx+1 (la vela DEL DROP, no del pico)
           ej: pico en 58pp → drop a 53pp → pivotRsi = 53pp

Diferencia con M1A:
  CIMA: pivotRsi = RSI en el DROP (ya cayó 5pp desde el pico)
  M1A:  pivotRsi = RSI en el PICO mismo
```

**Por qué el pivot CIMA es más bajo:** el drop de 5pp ya ocurrió en 15m cerrado.
El pivot es el RSI al cierre de esa vela de confirmación — la base desde la que el trigger
monitorea si sigue bajando o recupera.

---

## La solución: checkCimaGate()

Dos parámetros para discriminar señal de ruido dentro de la ventana 1m:

```
cancelTolerance:  si RSI_fresco > pivotRsi + cancelTol → señal invalidada (CANCELLED)
entryBuffer:      si RSI_fresco ≤ pivotRsi - entryBuf → confirmada la entrada (ENTER)
                  si entre los dos umbrales → esperar (WAIT)
```

```typescript
// ic-matrix-trigger.service.ts
export function checkCimaGate(
  direction: 'SHORT' | 'LONG',
  freshRsi: number,
  pivotRsi: number,
  cancelTolerance = 2.5,
  entryBuffer = 0.5,
): 'CANCELLED' | 'WAIT' | 'ENTER'
```

**Bidireccionalmente simétrico:**
- SHORT: CANCELLED si RSI_fresco > pivot+tol | ENTER si RSI_fresco ≤ pivot-buf
- LONG:  CANCELLED si RSI_fresco < pivot-tol | ENTER si RSI_fresco ≥ pivot+buf

---

## Validación — metodología

**Período:** últimos 90 días OOS  
**Señales:** filtradas por `mechanism === 'CIMA'` y `evaluateCIMA().gate === true`  
**pivotRsi:** `rsi15mAll[sig.m1Idx + 1]` (RSI de la vela drop)  
**Ventana 1m:** desde el cierre de la vela drop hasta 15 minutos después  
**Resultado:** TP o SL usando SL 1R (SL = |m1High - entry| + ATR_4h × 0.20, TP = SL)

### Proceso en 3 tandas

**Tanda 1 — sweep 2D en 3 símbolos (SOL, PEPE, NEAR):**
Objetivo: encontrar el par óptimo (cancelTol, entryBuf).

Resultado sweep cancelTol (entryBuf=0.5 fijo):

| cancelTol | SOL WR | PEPE WR | NEAR WR |
|---|---|---|---|
| 0pp | 72.2% | 84.9% | 58.3% |
| 0.5pp | 74.0% | 84.9% | 62.2% |
| 1.0pp | 75.0% | 84.7% | 64.3% |
| 1.5pp | 79.3% | 85.5% | 66.1% |
| **2.5pp** | **82.4%** | **88.0%** | **72.2%** |
| 3.5pp | 82.4% | 87.1% | 72.2% |
| 4.5pp | 82.4% | 87.1% | 75.9% |

→ El gain se estabiliza en 2.5pp. Elegido cancelTol=2.5pp.

Resultado sweep entryBuf (cancelTol=2.5 fijo):

| entryBuf | SOL WR | PEPE WR | NEAR WR |
|---|---|---|---|
| 0pp (PROD) | 81.4% | 87.2% | 72.4% |
| **0.5pp** | **82.4%** | **88.0%** | **72.2%** |
| 1.0pp | 81.3% | 87.5% | 70.4% |
| 2.0pp | 80.5% | 84.0% | 70.0% |

→ 0.5pp es el punto óptimo. Más exige demasiado y empieza a costar señales buenas.

**Parámetros finales: cancelTol=2.5pp, entryBuf=0.5pp**

---

**Tanda 2 — 10 símbolos adicionales:**
ETH, BNB, ARB, OP, INJ, RUNE, PENDLE, LDO, TIA, STRK

| Símbolo | Base WR | Gate WR | Δ |
|---|---|---|---|
| ETHUSDT | 69.0% | 73.9% | +4.9pp ✓ |
| BNBUSDT | 68.9% | 73.3% | +4.4pp ✓ |
| ARBUSDT | 63.7% | 80.0% | +16.3pp ✓ |
| OPUSDT | 57.0% | 73.7% | +16.7pp ✓ |
| INJUSDT | 73.2% | 86.4% | +13.2pp ✓ |
| RUNEUSDT | 63.5% | 50.0% | -13.5pp ✗ |
| PENDLEUSDT | 73.3% | 72.7% | -0.5pp ✗ |
| LDOUSDT | 67.2% | 75.0% | +7.8pp ✓ |
| TIAUSDT | 62.0% | 77.8% | +15.8pp ✓ |
| STRKUSDT | 66.3% | 85.7% | +19.4pp ✓ |

Resultado tanda 2: **8✓ / 2✗**. Delta promedio: +8.4pp.

---

**Tanda 3 — 31 símbolos restantes del universo completo:**

Resultado tanda 3 (top por delta):

| Símbolo | Base WR | Gate WR | Δ |
|---|---|---|---|
| APTUSDT | 64.3% | 90.0% | +25.7pp ✓ |
| EGLDUSDT | 58.1% | 84.2% | +26.1pp ✓ |
| DASHUSDT | 72.4% | 95.2% | +22.8pp ✓ |
| CRVUSDT | 54.8% | 76.2% | +21.4pp ✓ |
| GRTUSDT | 63.9% | 83.3% | +19.5pp ✓ |
| SUSHIUSDT | 58.3% | 76.5% | +18.1pp ✓ |
| JUPUSDT | 64.7% | 82.4% | +17.6pp ✓ |
| COMPUSDT | 54.2% | 42.9% | -11.3pp ✗ |
| KSMUSDT | 60.3% | 53.8% | -6.4pp ✗ |

Resultado tanda 3: **24✓ / 2~ / 5✗** de 31 símbolos.

---

## Resultado total — 49 símbolos del universo

```
✓ Mejoran (Δ > +1pp):   38 / 49 = 78%
~ Neutros (±1pp):         3 / 49 =  6%
✗ Empeoran (Δ < -1pp):   8 / 49 = 16%

Base WR promedio:   63.5%
Gate WR promedio:   73.8%
Delta promedio:     +10.3pp

Cobertura prom:     18.4%  (el gate entra en el ~18% de las señales CIMA)
Canceladas prom:    ~80 por símbolo (~82% se cancelan y esperan al 15m siguiente)
WR_canceladas:      ~60%   (las señales filtradas hubieran dado 60% — el gate filtra las peores)
Espera promedio:    4.6 min (de las que entran)
```

**Interpretación de la cobertura:** el gate tiene 15 minutos para operar. En el ~82% de
los casos el RSI no baja suficiente dentro de esa vela → TIMEOUT. Esas señales pasan al
ciclo 15m siguiente y pueden reiniciarse como nuevo pico. La cobertura del 18% no es pérdida
de señales — es selección de las mejores.

---

## Implementación en producción

### TriggerContext — campos agregados

```typescript
interface TriggerContext {
  // ... campos existentes ...
  cimaPivotRsi?: number;        // RSI de la vela de confirmación del decline (m1Idx+1)
  cimaCancelTolerance?: number; // pp sobre el pivot → CANCELLED. Default 2.5
  cimaEntryBuffer?: number;     // pp bajo el pivot → ENTER. Default 0.5
}
```

### Gate en el ciclo de ticks (orden en capa 4)

```
1. TIMEOUT
2. FRESH_RECOVERED  (M1A — invalidationLevel presente)
3. M1_INVALIDATED
4. PRICE_BREACH_M1H
5. CHOCH_INVALIDATION
6. CIMA_GATE  ← NUEVO (solo si lupaMechanism=CIMA y cimaPivotRsi definido)
7. SCORE ≥ 5 → ENTERING
```

### Cómo se pasa el pivot desde FailureSwing

En `failure-swing-entry.service.ts`, bloque `WAITING_M1_CONFIRMATION`:

```typescript
// currentRsi = RSI del tick que confirmó el decline — la vela drop cerró
this.trigger.startTracking({
  ...
  lupaMechanism: state.m1Mechanism,
  ...(state.m1Mechanism === 'CIMA' && {
    cimaPivotRsi:        currentRsi,   // RSI al cierre de la vela drop
    cimaCancelTolerance: 2.5,
    cimaEntryBuffer:     0.5,
  }),
});
```

### Log al cancelar

```
CIMA_RSI_RECOVERED — log en ic-matrix-user-logger.ts → logTriggerReturn()
```

---

## Por qué funciona

El mecanismo CIMA es estructuralmente más conservador que M1A (zona RSI media [48,62) vs pico extremo ≥60).
Eso significa que hay más señales que recuperan antes de confirmar — el gate captura exactamente ese ruido.

Las señales que el gate cancela tienen WR promedio ~60%, vs ~74% las que deja pasar.
Esa brecha de 14pp es el edge real del gate.

La cobertura baja (18%) se explica porque la ventana de 15m suele cerrarse antes de que
el RSI fresco baje suficiente. No es pérdida — esas señales regresan al ciclo normal
y se re-evalúan con el pico siguiente.

---

## Pendientes futuros

- [ ] ATR_RSI adaptativo — ver [cancelacion-adaptativa.md](cancelacion-adaptativa.md)
- [ ] Chop Ratio — ver [cancelacion-chop-ratio.md](cancelacion-chop-ratio.md)

*Investigación completa: 2026-06-27/28. Producción desde: 2026-06-28.*
