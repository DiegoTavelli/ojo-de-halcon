# Capa 4 — IcMatrixTriggerService (Motor 1m)

> Mesa de trabajo: 2026-06-05. Diseño finalizado. Implementación pendiente.

---

## Propósito

El Trigger es el motor de precisión de entrada del IC Matrix. Recibe de la Capa 3 (Lupa)
la aprobación del pico M1 y su score de calidad, luego opera a granularidad de 1 minuto
para encontrar el momento exacto de entrada dentro de la ventana de ese pico.

**Lo que el Trigger NO hace:**
- No monitorea capas superiores — la invalidación le llega en cascada desde arriba
- No ejecuta órdenes — reporta a su padre (`EntryExecutorService → IcMatrixExecutorService`)
- No abre ventanas ni evalúa contexto 4h/1h — eso es trabajo de Capas 0-1

---

## Posición en la jerarquía

```
IcMatrixService (4h)
  └── EntryExecutorService (orquestador de ventanas)
        └── FailureSwingEntryService (15m — Capa 2)
              ├── IcMatrixLupaService (15m — Capa 3)
              └── IcMatrixTriggerService (1m — Capa 4)   ← este servicio
```

**Analogía institucional:**
- 4h: analista senior que define la dirección
- 1h: analista de contexto que confirma la tesis
- 15m: operador pre-entrada que detecta el setup
- 1m: operador de sala que encuentra el tick exacto

---

## Ciclo de vida

### Activación

`FailureSwingEntryService` activa el Trigger cuando Lupa retorna `enterOnM1: true`
(score ≥ 4). En ese momento, el estado de M1 ya fue validado:

```typescript
// FailureSwingEntryService — al detectar M1 con score ≥ 4
if (lupa.enterOnM1) {
  this.trigger.startTracking({
    signal,
    m1Rsi,
    m1High,
    lupaScore,
    lupaCapitalRatio,
    activatedAt: Date.now(),
  });
  return; // FailureSwingEntryService delega completamente al Trigger
}
// score < 4 → continúa a WAITING_PULLBACK para ruta M2
```

### Tiempo de vida — timeout dinámico

El Trigger hereda el tiempo restante de la vela 15m en la que fue activado:

```typescript
const remainingMs = Math.max(60_000, Math.ceil(now / 900_000) * 900_000 - now);
```

- Activado en minuto 7 de la vela → 8 minutos de vida
- Activado en minuto 12 → 3 minutos
- Activado en minuto 14 → floor de 60s (1 ciclo, luego timeout)

**Por qué esto es correcto:** el Trigger trabaja sobre el contexto de un pico M1 específico.
Cuando esa vela 15m cierra, el contexto RSI/OB/CLV es nuevo. Si el Trigger no encontró
entrada, devuelve el control a `FailureSwingEntryService` que continúa buscando M2.

### Desactivación

El Trigger se detiene por dos vías:

**A) Cascada desde arriba (invalidación estructural):**
`EntryExecutorService.invalidate()` → llama `trigger.stopTracking(symbol)`.
Causas: `S1_FLIP`, `OPPOSITE_SIGNAL`, ventana expirada.

**B) Auto-desactivación (desde adentro):**
1. **Score ≥ umbral** → reporta entrada a `EntryExecutorService.onEntryFound()`
2. **M1 invalidado** → RSI 15m actual > m1Rsi + 2pts → momentum cancelado → devuelve control a FailureSwing
3. **Timeout** → vela 15m cerró sin encontrar entrada → devuelve control a FailureSwing

---

## Scoring 1m

El score total combina dos bloques:

### Bloque A — Contexto Lupa (herencia de Capa 3, estático)

| Condición | Puntos |
|---|---|
| Lupa score 4-5 | +2 |
| Lupa score 6-7 | +3 |
| Lupa score 8 | +4 |
| capitalRatio = 1.0 (STRONG) | +1 adicional |

**Rango Bloque A: 2-5 pts.** Representa el modelo estadístico validado —
ninguna microestructura puede compensar si la Lupa no aprobó.

### Bloque B — Microestructura 1m (dinámico, actualizado cada minuto)

| Métrica | Condición | Puntos |
|---|---|---|
| OB sostenido | obHistory últimos 5 ticks: promedio ≥ 0.65 (SHORT) | +1 |
| Volumen | vol 1m actual ≥ 1.2× vol1m_avg últimos 20 ticks | +1 |
| CLV | (close-low)/(high-low)×2-1 < -0.3 (SHORT: wick superior dominante) | +1 |
| Momentum declinando | RSI 1m actual < RSI 1m tick anterior (en rango 55-75) | +1 |

**Rango Bloque B: 0-4 pts.** Timing preciso — confirma que en ESTE minuto hay presión.

**Score total: 2-9 pts (Bloque A + Bloque B)**

### Umbrales de decisión

| Score | Decisión | Capital |
|---|---|---|
| ≥ 7 | Entrada completa | capitalRatio de Lupa × max_capital |
| 5-6 | Entrada reducida | capitalRatio × 0.75 |
| 3-4 | Esperar (no abortar) | — |
| < 3 | No mejora — timeout inminente | — |

---

## Variables frescas cada tick (1m)

```typescript
interface TriggerTick {
  // 1m data
  rsi1m: number;         // RSI 14p sobre velas 1m
  obRatio1m: number;     // (ask vol) / (bid vol) — presión de órdenes
  vol1m: number;         // volumen de la vela actual
  vol1mAvg: number;      // promedio 20 velas 1m previas
  clv: number;           // (close-low)/(high-low)*2-1

  // 15m data (una lectura cada 15 ticks aprox, refrescada si cerró vela)
  rsi15m: number;        // para detectar invalidación M1

  // Histórico interno (mantenido en memoria durante el tracking)
  obHistory: number[];   // últimas 5-8 lecturas de obRatio — detecta pressure vs spike
}
```

---

## Regla de invalidación M1

Si `rsi15m_actual > m1Rsi + 2pts`:
- El mercado recuperó el nivel del pico M1 → el pullback no ocurrió
- El momentum bajista original ya no existe
- **Acción:** `stopTracking(symbol)` + notificar a `FailureSwingEntryService` que M1 perdió contexto
- `FailureSwingEntryService` vuelve a `WAITING_M1` para buscar un nuevo pico

No es un "veto" — es que ese M1 ya no tiene validez. Si el mercado forma un M2 nuevo,
el ciclo completo de Capa 2→4 se repite.

---

## Flujo completo de un tick

```
setInterval (1_000ms):
  1. Fetch velas 1m (últimas 25) + vela 15m actual
  2. Calcular rsi1m, obRatio, vol1m, clv
  3. Actualizar obHistory (pop oldest + push current)

  4. CHECK INVALIDACIÓN:
     si rsi15m > m1Rsi + 2pts
       → devolver control a FailureSwingEntryService
       → return

  5. CALCULAR SCORE:
     bloqueA = lupaScoreToPoints(lupaScore, capitalRatio)
     bloqueB = calcMicrostructure(rsi1m, obHistory, vol1m, vol1mAvg, clv)
     total = bloqueA + bloqueB

  6. DECISIÓN:
     si total >= 7  → entryExecutor.onEntryFound(entry completa)
     si total >= 5  → entryExecutor.onEntryFound(entry reducida)
     si timeout     → devolver control a FailureSwingEntryService
     else           → esperar próximo tick
```

---

## Integración con el árbol de servicios

```typescript
// IcMatrixTriggerService — reporta SIN ejecutar
private notifyEntry(score: number): void {
  const capitalRatio =
    score >= 7
      ? this.ctx.lupaCapitalRatio
      : this.ctx.lupaCapitalRatio * 0.75;

  const entry: EntryReadySignal = {
    symbol: this.ctx.signal.symbol,
    direction: this.ctx.signal.direction,
    entryPrice: this.lastPrice,
    capitalRatio,
    lupaScore: this.ctx.lupaScore,
    triggerScore: score,
    mechanism: 'TRIGGER_1M',
    // ... resto de campos desde ctx.signal.lookup
  };

  this.entryExecutor.onEntryFound(entry); // el padre ejecuta
}
```

---

## Garantías arquitectónicas

1. **El Trigger nunca accede a datos de Capa 0/1** — solo recibe el contexto que le pasa Capa 2/3
2. **El Trigger nunca llama a la API de Binance para órdenes** — solo fetch de klines/ticker
3. **El Trigger nunca persiste en `matrix-pending.json`** — su estado vive en memoria
   (si el motor reinicia durante un tracking activo, FailureSwing reactiva desde swingState
   y vuelve a activar el Trigger si la vela 15m aún no cerró)
4. **El Trigger no compite con el polling 60s de FailureSwing** — cuando el Trigger está activo,
   FailureSwing ya no hace `checkSwing()` para ese símbolo (flag `triggerActive: boolean`)

---

## Estado de implementación

| Componente | Estado |
|---|---|
| Diseño arquitectónico | ✅ Finalizado (2026-06-05) |
| Validación del timeout dinámico | ✅ Aprobada |
| `IcMatrixTriggerService` | 🔲 Pendiente de código |
| Activación desde `FailureSwingEntryService` | 🔲 Pendiente |
| `stopTracking()` en cascada desde `EntryExecutorService` | 🔲 Pendiente |
| Backtest de Capa 4 vs Capa 2+3 solo | 🔲 Pendiente (post-producción) |

**Orden de implementación sugerido:**
1. Crear `IcMatrixTriggerService` con el scoring y el timeout dinámico
2. Modificar `FailureSwingEntryService` para activarlo cuando `enterOnM1: true`
3. Agregar `trigger.stopTracking(symbol)` en `EntryExecutorService.invalidate()`
4. Agregar flag `triggerActive` en `FailureSwingEntryService` para pausar su propio polling
