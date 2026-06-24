# IC Matrix Trigger — Estado actual al 2026-06-23

> Este documento describe el estado REAL del sistema en producción hoy,
> separado del documento de diseño futuro (trigger-1m-mejora-failure-swing.md).

---

## Arquitectura en producción

### Flujo completo señal → entrada

```
FS 15m detecta señal
  │
  ├─ M1A: RSI ≥60 pico, drop ≥5pp en vela CERRADA
  │        → fase WATCHING_FRESH_DROP
  │        → en vela ABIERTA: si precio cae ≥ drop umbral → Trigger lanza
  │
  └─ CIMA: RSI [48,62), pico local, drop ≥5pp en vela CERRADA
            → fase WAITING_M1_CONFIRMATION (espera 1 vela 15m extra)
            → Trigger lanza al inicio limpio de la siguiente vela

         ↓
      TRIGGER 1M activo
         │
         ├─ Block A (precio + momentum)
         │    precio bajando + speed + obHistory → 0-5 pts
         │
         ├─ Block B (RSI 1m)
         │    rsi1m ∈ [55,75] AND rsi1m < prevRsi1m → +1 pt
         │
         └─ ENTRY si total ≥ 5
              capitalRatio completo si ≥7, sino ×0.75
```

### Identificación de mecanismo desde el JSON
`lupa_score ≤ 4` → CIMA (Lupa CIMA V2, max=4)
`lupa_score ≥ 5` → M1A (Lupa V3, threshold 5-7 según rsi1h)

El campo `mechanism` en el trade JSON dice siempre `"TRIGGER_1M"` — no distingue.
Para saber si fue M1A o CIMA: usar `lupa_score`.

---

## Invalidaciones activas en producción

Hay **dos guards de invalidación** que se evalúan en cada ciclo de `checkEntry()`:

### 1. FRESH_GATE (1h)
```typescript
// entry-executor.service.ts:295-300
const flipTarget = signal.direction === 'SHORT' ? 'BULL' : 'BEAR';
if (s1_1h_last === flipTarget && s1_1h_prev === flipTarget) {
  this.invalidate(symbol, 'FRESH_GATE');
  return;
}
```
Condición: dos velas 1h consecutivas en régimen opuesto.
SHORT → si 1h[last] y 1h[prev] ambos BULL → invalida.
**Esto es intencional: transición estructural 1h mientras ventana open.**

### 2. S1_FLIP (4h)
```typescript
// entry-executor.service.ts:302-308
if (currentS1 !== window.s1AtSignal) {
  this.invalidate(symbol, 'S1_FLIP');
  return;
}
```
Condición: S1 4h actual ≠ S1 4h en el momento de la señal.
**Origen: incidente 2026-06-04 — 6 SHORTs ejecutados durante reversión BTC cuando 4h ya era BULL.**
Fue agregado explícitamente como protección post-incidente.

### 3. TIMEOUT
Cap duro a 12h desde la señal (3 velas 4h). No negociable.

---

## Diferencia FRESH_GATE vs S1_FLIP

| | FRESH_GATE | S1_FLIP |
|---|---|---|
| Timeframe | 1h | 4h |
| Condición | 2 velas 1h opuestas | S1 4h cambió |
| Severidad | Tendencia 1h revirtió | Macro 4h revirtió |
| Sensibilidad | Alta (cambia rápido) | Baja (4h es lento) |
| Origen | Diseño original IC Matrix | Post-incidente 2026-06-04 |

---

## Lo que NO existe hoy (pendiente de diseño)

### MFS-1m (Mini Failure Swing en 1 minuto)
El Trigger 1m no evalúa la trayectoria del RSI 1m antes de entrar.
Entra cuando Block A + Block B alcanzan ≥5 pts, independientemente de si
el RSI 1m está en plena caída libre (RSI 16) o en zona de agotamiento (RSI 65+).

Esto causó el SL_HIT de BNB 06-22: entrada a RSI 1m 24, exit a RSI 1m 70-75.
→ Diseño completo en `docs/arquitectura/ic-matrix/trigger-1m-mejora-failure-swing.md`

### Comunicación bidireccional FS ↔ Trigger
Hoy el Trigger es terminal: si expira por TIMEOUT, FS re-evalúa en la próxima vela 15m.
No existe un canal donde el Trigger le diga al FS "detecto rebote fuerte en 1m, buscá nuevo pico".

Idea propuesta (2026-06-23): si el Trigger detecta RSI 1m activa en oversold (<30)
Y price continúa subiendo (rebote fuerte), devolver control al FS en lugar de esperar.
El FS buscaría un nuevo pico del rebote en 15m y relanzaría el Trigger cuando ese pico falle.

Ventaja: ya no dependería de un nuevo Lupa aprobado — la conexión es directa entre los dos mecanismos.
Limitación a validar: ¿con qué frecuencia el rebote en 15m forma un nuevo pico detectable?

### CIMA en vela abierta (como M1A)
Hoy CIMA espera WAITING_M1_CONFIRMATION (1 vela 15m extra antes de Trigger).
Propuesta: CIMA también podría lanzar Trigger en vela fresca, con MFS-1m como guard.
Pendiente de validar con backtest primero.

---

## Estado del backtest MFS-1m

### Primera corrida completada (2026-06-23)
- 9 casos SL_HIT. RSI(7). Δ_min = 3pp fijo.
- 5/9 bloqueados. 4/9 hubieran entrado igual.
- Problema identificado: Δ_min=3pp trivial cuando activationRsi1m < 30.

### Pendiente segunda corrida
- Δ_min dinámico: `drop_15m × 0.5` (necesita klines 15m por caso)
- Agregar 3 casos CIMA TP_HIT: ATOM 06-14, ENA 06-19, NEAR 06-23
  → Verificar que MFS no habría bloqueado entradas ganadoras
- Identificar mecanismo (M1A / CIMA) por caso en output

### Dataset CIMA disponible
Solo 5 casos CIMA en trade history (lupa_score ≤ 4):
- SL_HIT: NEAR 06-14, BNB 06-22
- TP_HIT: ATOM 06-14, ENA 06-19, NEAR 06-23
Insuficiente para validación estadística robusta de CIMA.

---

## Próximos pasos en orden

1. **Decidir S1_FLIP**: ¿mantener como está? ¿suavizar a "S1 4h cambió Y 1h también"?
   Hoy se ven 3 S1_FLIP en un solo día (AVAX, LDO, INJ) — revisar si son correctos o ruidosos.

2. **Segunda corrida backtest**: Δ_min dinámico + casos CIMA TP_HIT + columna mecanismo.

3. **Diseño comunicación FS↔Trigger**: definir protocolo antes de implementar.

4. **Implementar MFS-1m** en `ic-matrix-trigger.service.ts` cuando backtest valide.
