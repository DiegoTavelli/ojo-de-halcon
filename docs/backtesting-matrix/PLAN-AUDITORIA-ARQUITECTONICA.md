# Plan de Auditoría Arquitectónica — Backtesting Framework
## Versión 1.0 — 2026-06-29

---

## Por qué existe este documento

Después de varias semanas de desarrollo llegamos a un punto de quiebre: el framework de backtesting reportaba WR ~74-83% (IS y OOS) que resultaron ser artificialmente inflados por un bug de look-ahead en el manejo de `entryIdx`. La causa raíz fue que `signal-scanner.ts` siempre usaba `m1Idx+1` como precio de entrada, incluso para señales ANCHOR donde la confirmación real ocurre en `m1Idx+2` o `m1Idx+3`. Al corregirlo, el WR real cayó ~30pp (de ~75% a ~43-47% OOS según mecanismo).

Este error pasó desapercibido durante múltiples iteraciones porque:
1. No había auditoría sistemática de que "cada dato se usa solo desde el momento en que existe"
2. Los scores (M1A tiers, CIMA score buckets, rsi1hNorm) se calibraron sobre números falsos
3. No existía una prueba unitaria que validara la temporalidad de cada dato

Este documento establece el proceso que evita que esto se repita.

---

## La Trinidad — Principio arquitectónico central

El sistema tiene tres partes que deben ser la misma verdad expresada de tres formas:

```
┌─────────────────────────────────────────────────────────────────┐
│                         LA TRINIDAD                              │
│                                                                  │
│  PRODUCCIÓN          FRAMEWORK             TESTS UNITARIOS       │
│  (motor NestJS)  ←→  (backtesting)    ←→  (vitest)             │
│                                                                  │
│  La misma función    Importada o           Validan que la        │
│  de detección,       replicada con         función hace lo       │
│  entry, gate         verificación          que dice, sin         │
│  y SL/TP             de fidelidad          look-ahead            │
└─────────────────────────────────────────────────────────────────┘
```

**Regla:** si una función de producción cambia, el framework se actualiza **en la misma sesión**. Si hay una limitación conocida (ej: no se puede emular la vela 15m aún-abierta en backtesting), se **documenta explícitamente** como brecha aceptada — no se deja pasar silenciosamente.

---

## Checklist de auditoría capa a capa

Cada capa se valida antes de pasar a la siguiente. No se sube un resultado de backtesting que no tenga esta validación completa.

### Capa 0 — Datos de entrada

| Validación | Criterio | Estado |
|---|---|---|
| Timestamp de velas | `fetcher.ts` entrega `ts` en **milisegundos** (`+k[0]` crudo de Binance, sin dividir) — esta fila decía "segundos" y estaba mal, corregido 2026-06-29 tras lectura directa del código. `SLOT_4H`/`SLOT_1H` en `context-builder.ts` (14_400_000 / 3_600_000) confirman ms. | ✅ Validado (corregido) |
| Contexto 4h: `s1`, `atr`, `macdHist` | Solo usa datos de la vela 4h **cerrada antes** de `sigTs` | ⚠️ Pendiente test unitario |
| Contexto 1h: `rsi`, `macdHist` | Solo usa datos de la vela 1h **cerrada antes** de `sigTs` | ⚠️ Pendiente test unitario |
| Sincronización multi-timeframe | Una señal 15m a las 14:30 no puede usar una vela 1h de las 14:00 que no cerró todavía | ⚠️ Pendiente validación explícita |
| Caché de velas | `fetcher.ts` cachea por símbolo+timeframe+rango | ✅ Implementado |

### Capa 1 — Detección de señal (signal-scanner.ts)

| Validación | Criterio | Estado |
|---|---|---|
| `m1Idx` = índice del pico estructural | Nunca incluye datos de barras futuras al pico | ✅ Verificado h83 |
| `entryIdx` = primera vela donde drop≥5 confirmado | Recálculo independiente (h83) coincide 664/664 | ✅ Verificado h83 |
| VAV: `entryIdx = m1Idx+1` | El drop de 5pp ocurre en una sola vela | ✅ |
| ANCHOR: `entryIdx = m1Idx+2` o `m1Idx+3` | El drop se acumula en ≤2 velas extra | ✅ Verificado h83 |
| `evalDropAnchor` replica producción | `drop-anchor.ts` = copia exacta de `failure-swing-entry.service.ts` | ✅ Doc en drop-anchor.ts |
| Ventana CIMA 6h | `cimaWindowEnd` = i+24 barras desde entrada a zona | ⚠️ Pendiente test unitario |
| `peakBarIndex` parcheado en ANCHOR | `nextAnchor.peakBarIndex = i-1` cuando viene de -1 | ⚠️ Pendiente test unitario |

### Capa 2 — Gates herméticos (gates.ts)

| Validación | Criterio | Estado |
|---|---|---|
| `evaluateM1A` solo aprueba ANCHOR + VAV_RESCUE | VAV directo rechazado salvo rsi1hNorm≤40 | ✅ En código |
| `evaluateCIMA` rechaza VAV CIMA | `anchorFired=false` → `gate: false, breakdown: 'VAV_REJECTED'` | ✅ En código |
| `computeCimaLupa` usa solo datos disponibles en `sig.ts` | No usa barras futuras al pico para calcular score | ⚠️ Pendiente revisión |
| `findPrevPeakRsi1h` es causal | Busca pico RSI 1h hacia atrás desde `sigTs`, no hacia adelante | ✅ Revisado código |

### Capa 3 — Simulador de trade (trade-simulator.ts)

| Validación | Criterio | Estado |
|---|---|---|
| Entry = cierre de `bars15m[entryIdx]` | No usa `m1Idx+1` para ANCHOR | ✅ Fix aplicado |
| SL = extremo de `m1Bar` (pico estructural) | Precio ya cerrado, causal | ✅ |
| TP walk-forward = solo barras desde `entryIdx+1` en adelante | No hace peek a barras pasadas | ✅ Revisión visual |
| Lock trigger: solo activa al cierre de cada barra | No usa intra-barra | ✅ |
| `entryOverridePrice` no afecta SL ni barras de walk-forward | Solo cambia el precio base | ✅ |

### Capa 4 — Trigger 1m (trigger-sim.ts)

| Validación | Criterio | Estado |
|---|---|---|
| Ventana 1m: `(entryBar.ts, entryBar.ts+15min]` | No incluye velas de la ventana anterior | ⚠️ Pendiente validación sincronización |
| `calcWilderRsi` en cada tick 1m solo usa cierres disponibles | No incluye la vela 1m que no cerró aún | ⚠️ Pendiente |
| CIMA gate: `pivotRsi` = RSI en `entryIdx` (ANCHOR) | El pivot del Trigger fue validado para VAV — necesita re-validación para ANCHOR | 🔴 Brecha conocida, no resuelta |
| M1A: entrada al primer tick limpio | No tiene buffer/cancel — confirmado óptimo (m1a-gate.md) | ✅ Cerrado |
| Sincronización 1m↔15m: timestamps alineados | Un cierre 1m de las 14:29 no puede estar en la ventana 15m de las 14:30 | ⚠️ Pendiente |

### Capa 5 — Integración multitiempo

| Validación | Criterio | Estado |
|---|---|---|
| 4h y 15m: una vela 4h cubre 16 velas 15m | Validar que `lookup4h` no usa la vela 4h aún no cerrada | ⚠️ Pendiente |
| 1h y 15m: una vela 1h cubre 4 velas 15m | Una señal a las 14:15 no usa la vela 1h de las 14:00-15:00 (aún abierta) | ⚠️ Pendiente |
| 1m y 15m: 15 velas 1m = 1 vela 15m | La ventana Trigger no puede incluir velas de la siguiente 15m | ⚠️ Pendiente |

---

## Plan de trabajo en fases

### Fase 1 — Auditoría del framework existente (esta sesión)

**Símbolo:** SOLUSDT (único, reducido para velocidad)
**Objetivo:** confirmar o refutar que cada capa pasa la checklist

1. Test unitario: `context-builder.ts` no usa velas 4h/1h futuras al timestamp de señal
2. Test unitario: ventana CIMA 6h se cierra correctamente en el índice correcto
3. Test unitario: `computeCimaLupa` no lee barras futuras
4. Test de sincronización: para 10 señales, imprimir qué vela 4h/1h/15m corresponde a cada punto de decisión

**Resultado esperado:** lista con ✅/🔴 por cada ítem de la checklist.

### Fase 2 — Integración velas 1m con caché

**Objetivo:** descargar y cachear velas 1m para un símbolo de forma que se puedan reutilizar.

```
Problema: 3 años de velas 1m = ~1.57M velas = descarga pesada.
Solución:
  1. Descargar por ventanas de 30 días.
  2. Guardar en disco: data/cache/1m/{SYMBOL}_{YYYYMM}.json
  3. Al inicio de cada test: fusionar ventanas y deduplicar por ts.
  4. Usar solo la ventana relevante para cada señal (slice por ts).
```

**Restricción de sincronización:**
- Ventana Trigger 1m de una señal a las 14:15 (15m) = velas 1m `(14:15, 14:30]`
- Timestamps 1m deben estar en la misma escala que los timestamps 15m (ambos en segundos)
- Validar con test: `bar1m.ts` dentro de la ventana nunca supera `nextBar15m.ts`

### Fase 3 — Emulación de vela 15m aún abierta (futuro, punto aparte)

Esta es la **única brecha estructural irreducible** del framework respecto a producción:

En producción, el motor detecta M1 en tiempo real *dentro* de la vela 15m que aún está abierta, evaluando el RSI en cada tick con el close acumulado. En el framework de backtesting, solo tenemos el cierre definitivo de cada vela.

**Consecuencia práctica:** el backtest es *conservador* — entra en el cierre de la vela de confirmación, mientras producción puede entrar antes (cuando el drop≥5 se alcanza intra-vela). Esto hace el backtest ligeramente peor que la realidad, no peor.

**Cómo emularlo a futuro (con velas 1m disponibles):**
1. Dentro de la ventana 15m del pico, recorrer velas 1m acumulando el drop de RSI.
2. Si el drop≥5 con RSI en descenso se alcanza en la vela 1m X (antes del cierre de la 15m), usar ese precio como entry.
3. Esto emularía la entrada "fresca de vela 15m" que produce el motor en producción.

**Estado:** no implementado. No bloquea la validación actual. Documentar como mejora futura una vez que el resto de la Trinidad esté validado.

---

## Limitaciones explícitas del framework (brecha aceptada vs producción)

| Limitación | Impacto | ¿Bloquea? |
|---|---|---|
| Entry siempre al cierre de vela 15m (no intra-vela) | Backtest entra ligeramente más tarde que producción → WR levemente conservador | No |
| Trigger 1m solo modela la ventana inmediata (no TIMEOUT_CONTINUE c2/c3) | Producción documenta que c1 ya representa el baseline de la señal | No |
| CIMA Trigger gate validado originalmente con pivot VAV (no ANCHOR) | Parámetros 2.5/0.5 pueden no ser óptimos para pivot ANCHOR — pendiente re-validación | Sí — requiere test dedicado |
| No emula S1_FLIP (veto 4h que se activa tras flip de régimen en producción) | Backtest puede incluir señales que producción vetaría por S1_FLIP | Parcial — investigar impacto |
| No emula MFS-1m (Mini Failure Swing 1m, no implementado en producción tampoco) | Brecha inexistente por ahora — producción tampoco lo tiene | No |

---

## Reglas de sesión

1. **Antes de cambiar cualquier función del `framework/`:** anunciar qué se va a cambiar y por qué. Esperar acuerdo.
2. **Antes de correr un test con datos nuevos:** declarar qué pregunta responde y qué significaría cada posible resultado.
3. **Todo número de WR que se cite en una sesión:** debe tener un test que lo respalde, con símbolo, período y configuración exacta.
4. **Si se detecta una limitación nueva:** agregarla a la tabla de Limitaciones explícitas de este documento antes de seguir.
5. **Tests unitarios:** cualquier función nueva en `framework/` requiere al menos un test unitario que verifique que no lee datos futuros.

---

## Próximo paso inmediato

Con el contexto actual:

1. Auditoría de `context-builder.ts` — verificar que `lookup4h` y `lookup1h` son causales
2. Auditoría de `computeCimaLupa` en `gates.ts` — verificar que no usa datos futuros al pico
3. Si ambas pasan: el framework actual (post fix `entryIdx`) es la base sólida sobre la que recalibrar scores
4. Con base sólida confirmada: correr matriz de calibración para 1 símbolo (SOL) para determinar si los tiers/scores actuales tienen edge real sobre los números honestos (~43-47% OOS sin filtros)

No avanzar a scoring/calibración hasta que la auditoría de las capas 0-3 esté completa.
