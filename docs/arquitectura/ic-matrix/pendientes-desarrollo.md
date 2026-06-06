# IC Matrix — Plan de Desarrollo Productivo

> Estado al 2026-06-05. Compara arquitectura validada en backtest vs código en motor.
> Cada ítem tiene prioridad, estimación de impacto y qué archivo del motor tocar.
> Usar este documento como punto de partida de cada sesión de desarrollo.

---

## Resumen ejecutivo

El backtest valida WR=89.4% con 24 símbolos usando el modelo completo.
El motor de producción usa LPSY (descartado estadísticamente).
**La brecha principal: reemplazar LPSY por M1 (RSI 15m pico ≥60) en colibri.service.ts.**

---

## P1 — CRÍTICO (bloquea el edge del modelo)

### P1.1 — Migrar LPSY → M1 en el motor

**Impacto:** sin esto, el motor opera con un mecanismo sin respaldo estadístico.
El backtest (WR=85-89%) valida M1, no LPSY.

**Qué es M1 en 15m:**
```
RSI_15m llega a ≥60 (para SHORT) o ≤40 (para LONG)
Y en la vela actual RSI < RSI de la vela anterior (declina desde el pico)
→ M1 detectado: entrada al cierre de esa vela
```

**Cuándo se dispara:** al cierre de cada vela 15m, el motor evalúa si se cumple M1.
La vela 15m actual + las anteriores permiten calcular RSI con suficientes datos.

**Archivos a modificar:**
- `scripts/motor/src/colibri/colibri.service.ts` → reemplazar `receiveIcEntry()` con detector M1
- Agregar función `detectM1(bars15m: Bar[]): M1Signal | null`
- El chequeo corre cada cierre de vela 15m (hook existente o nuevo cron cada 15m al :00, :15, :30, :45)

**Lógica de detección M1:**
```typescript
function detectM1(closes15m: number[], highs15m: number[]): M1Signal | null {
  const rsi = calcRsi(closes15m, 14);
  const lastRsi = rsi[rsi.length - 1];
  const prevRsi = rsi[rsi.length - 2];
  
  // SHORT: RSI llegó a ≥60 y está declinando
  if (lastRsi >= 60 && lastRsi < prevRsi) {
    return {
      type: 'M1',
      direction: 'SHORT',
      rsi: lastRsi,
      high: highs15m[highs15m.length - 1],   // para SL
      entry: closes15m[closes15m.length - 1],
    };
  }
  // LONG: simétrico con RSI ≤40 y subiendo
  return null;
}
```

---

### P1.2 — Fresh Gate en producción

**Impacto:** +3.5pp WR global, confirmado 24 símbolos. Protege contra reversiones 4h.

**Qué chequea:** antes de emitir señal M1, verificar si las últimas 2 velas 1h cerradas
tienen S1_1h opuesto a la dirección del trade.

**Archivos a modificar:**
- `scripts/motor/src/colibri/colibri.service.ts` → agregar check antes de `executeEntry()`

**Lógica:**
```typescript
function isFreshGateBlocked(last2h1hS1: ['BULL'|'BEAR'|'NEUTRAL', 'BULL'|'BEAR'|'NEUTRAL'], direction: 'SHORT' | 'LONG'): boolean {
  const flipTarget = direction === 'SHORT' ? 'BULL' : 'BEAR';
  return last2h1hS1[0] === flipTarget && last2h1hS1[1] === flipTarget;
}
```

Requiere que el motor mantenga un buffer de los últimos 2 valores S1_1h por símbolo.

---

### P1.3 — H3 veto en producción

**Impacto:** -6.8pp SHORT / -9.6pp LONG cuando se bloquea H3. Fácil de implementar.

**Qué es H3:** la última hora de la ventana 4h (minutos 180-239 dentro de la vela 4h).

**Cálculo:**
```typescript
const slotStart4h = Math.floor(Date.now() / SLOT_4H) * SLOT_4H;
const hInWindow = Math.floor((Date.now() - slotStart4h) / SLOT_1H);
if (hInWindow === 3) return; // bloquear
```

**Archivos:** `colibri.service.ts` → agregar antes de evaluar M1.

---

## P2 — ALTA PRIORIDAD (mejora significativa del modelo)

### P2.1 — ATR-based SL/TP dinámico

**Situación actual:** `colibri-params.json` tiene `sl_pct` y `tp_pct` estáticos por símbolo.
El backtest valida SL/TP basado en ATR 4h × 0.20 (simétrico 1:1).

**Impacto:** el SL estático no se adapta a la volatilidad del mercado. En mercados
volátiles el SL es muy estrecho (hit frecuente); en tranquilos es muy ancho (TP lejano).
El ATR dinámico calibra automáticamente según la volatilidad del momento.

**Cambio:**
```
SL actual:  entry × (1 + sl_pct/100)
SL nuevo:   extremo_vela_M1 + ATR_4h × 0.20

TP actual:  entry × (1 - tp_pct/100)  
TP nuevo:   entry - distancia_SL  (R:R 1:1 simétrico)
```

**Archivos:**
- `scripts/motor/src/colibri/colibri.service.ts` → calcular ATR_4h al momento de la señal
- Requiere acceso a las últimas 14-28 velas 4h para calcular ATR Wilder

---

### P2.2 — Score compuesto y sizing variable

**Situación actual:** todas las entradas usan el mismo margen fijo (lo que kelly_fraction × max_capital derive).

**Nuevo modelo:**
```
Score 0-3 (débil):  margen = $25
Score 4-5 (bueno):  margen = $38
Score 6-8 (fuerte): margen = $50 (cap)
```

**Cálculo del score:**
```typescript
function calcScore(signal: M1Signal, peakCount: number, priceRsiRatio: number): number {
  let score = 0;
  if (signal.rsi >= 65) score += 1;
  if (signal.rsi >= 70) score += 1;
  if (signal.rsi >= 75) score += 1;
  if (peakCount >= 1) score += 1;
  if (peakCount >= 2) score += 1;
  if (priceRsiRatio >= 0.15) score += 1;
  if (priceRsiRatio >= 0.25) score += 1;
  if (hInWindow <= 1) score += 1; // H0 o H1
  return score;
}
```

**Archivos:** `colibri.service.ts` + `colibri-params.json` (eliminar kelly_fraction para M1, reemplazar por score)

---

## P3 — MEDIA PRIORIDAD (refinamiento)

### P3.1 — Capa 1: S1_1h como estado informativo en logs

S1_1h no bloquea señales pero sí se loguea para análisis post-trade.
Permite correlacionar luego: ¿las señales con S1_1h=BULL tuvieron mejor WR en prod?

**Archivos:** `colibri.service.ts` → agregar a eventos de señal el campo `s1_1h: string`

---

### P3.2 — BTC como variable de correlación

Hipótesis: si BTC S1_1h=BULL mientras se evalúa un SHORT en altcoin → degradar señal.
**Pendiente de backtest.** No implementar sin validación empírica primero.

Script a crear: modificar `ic-matrix-all-symbols.cjs` para incluir BTC como filtro adicional
y comparar WR con y sin el filtro BTC 1h.

---

### P3.3 — M2 como señal de mayor convicción

M2 = segundo pico RSI más bajo que el primero (patrón failure swing completo).
Estadísticamente más raro pero potencialmente mayor WR. No testado con SL/TP real aún.
Cuando se implemente, M2 podría mapearse a score automático de 6+ (sizing $50).

---

## P4 — BAJA PRIORIDAD (post-30 trades reales)

### P4.1 — Validar modelos productivos en nuevos parámetros

Después de acumular 30+ trades reales con el nuevo modelo (M1 + Fresh Gate + H3 veto),
comparar WR real vs WR backtest. Si divergen >5pp → investigar causa.

### P4.2 — Signal flip (Colibrí)

Cuando llega señal M1 opuesta mientras hay posición abierta → cerrar y revertir.
Pendiente post-30 trades para tener datos reales de frecuencia.

### P4.3 — Agregar símbolos al universo

El modelo fue validado en 24. Con más símbolos la frecuencia escala: +24 símbolos → +3-4 señales/día de calidad.
Candidatos: cualquier par con >2 años de historia y volumen >$5M/día.

---

## Checklist de implementación por sesión

Antes de arrancar desarrollo, leer:
1. Este archivo → saber qué está pendiente
2. `README.md` de esta carpeta → tabla de estado actualizada
3. `hallazgos-backtest-2026-06.md` → datos de referencia

Al terminar desarrollo:
1. Actualizar tabla de estado en `README.md`
2. Mover ítem de "pendiente" a "implementado" aquí
3. Agregar hallazgos nuevos en `hallazgos-backtest-2026-06.md` o nuevo archivo de hallazgos

---

## Motor — mapa de archivos relevantes

```
scripts/motor/src/
  colibri/
    colibri.service.ts     ← PRINCIPAL: receiveIcEntry(), lógica de entrada
    colibri.types.ts       ← tipos de señales
  ic-matrix/
    ic-matrix.config.ts    ← tabla IC por símbolo (sl_pct, tp_pct, leverage)
    ic-matrix.service.ts   ← lookup de señal por régimen 4h
    ic-matrix.types.ts     ← IcLookupEntry type
  
scripts/motor/data/
  colibri-params.json      ← max_concurrent, max_capital, leverage por símbolo
  colibri-state.json       ← estado en tiempo real de posiciones abiertas
```
