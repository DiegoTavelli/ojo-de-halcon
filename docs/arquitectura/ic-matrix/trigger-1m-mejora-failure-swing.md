# Trigger 1m — Mejora: Contexto de Trayectoria + Mini Failure Swing RSI (MFS-1m)

> Diagnóstico inicial: 2026-06-23. Análisis forense BNBUSDT SHORT 2026-06-23.
> Ampliado: 2026-06-23 — principio de trayectoria, comunicación dinámica FS↔Trigger,
> correcciones de arquitectura, propuesta de backtest.
> Estado: **diseño validado — pendiente de backtest antes de implementar**.

---

## El principio central — trayectoria, no nivel

El Failure Swing 15m no funciona porque el RSI *está* en un nivel.
Funciona porque el RSI *hizo* algo: subió a un pico, luego cayó.

La mejora sigue el mismo principio en 1m:
**lo que importa es de dónde viene el RSI y hacia dónde va, no el nivel actual.**

Ningún veto por nivel estático. Nada de "si rsi1h > 50 → no entrar".
La única pregunta válida: ¿el RSI 1m formó su propio mini failure swing dentro de la ventana?

---

## Problema diagnosticado — BNBUSDT SHORT 2026-06-23

### Flujo real del trade

```
Mecanismo: CIMA. ts_signal ~00:00 UTC, ts_entrada ~01:48 UTC.

  00:00  590.42  ← CIMA detectado (RSI 15m ~53, drop ≥5pp, S1=BEAR)
                   Lupa CIMA V2 score=3 → capitalRatio=1.0
  00:30  592.58  ← PRICE_BREACH → Option B → barrera RSI
  ?      Nueva CIMA con RSI > barrera → Trigger re-lanzado
  01:33  591.96  ↓ precio empieza caída fuerte (~15 min continuos bajando)
  01:46  589.05  ← mínimo local
  01:48  589.22  ← ENTRADA SHORT ← problema
                   RSI 1m: zona 35-50 (oversold). Nunca subió a zona de agotamiento.
                   Block B RSI 1m: 0 puntos (fuera de zona 55-75).
                   score=5 por OB+CLV de la caída activa, no por agotamiento.
  01:50  588.24  ← mínimo absoluto (en profit brevemente)
  01:53  589.80  ↑ reversión
  02:50  592.47  ← SL HIT ← en 15m era la ENTRADA LIMPIA del setup siguiente
```

### Por qué entró mal

El sistema midió que el precio **estaba cayendo**, no que el rally **se había agotado**.
La caída de 15 minutos puso OB + CLV altos → score=5 → entrada.
Pero el RSI 1m nunca salió de oversold, lo que significa: no hubo rebote que fallar.
Entrar en el fondo de un movimiento ya maduro es exactamente lo que MFS-1m previene.

### El insight del SL exit

El punto donde salió el SL (~592) era la entrada limpia en 15m.
¿Por qué? Porque después de esa caída rápida, el precio rebotó (RSI 1m subió),
luego volvió a fallar (FairPoint cruzado hacia abajo) → ahí era el SHORT correcto.
El MFS-1m habría identificado exactamente eso.

---

## Arquitectura actual — correcciones importantes

### TIMEOUT no es un gate duro

**Esto estaba mal en la versión anterior del documento.**

Cuando el Trigger expira (vela 15m cierra), NO hay veto ni bloqueo. El Trigger devuelve
control a `FailureSwingEntryService` que vuelve a `WAITING_M1`. Si las condiciones 15m
siguen válidas → FS puede re-lanzar el Trigger en la próxima vela. Es el path M2 existente.

MFS-1m respeta exactamente esta arquitectura:
- Si TIMEOUT con `mfsConfirmed=false` → Trigger expira normalmente → FS re-evalúa
- Si FS detecta nueva señal válida → nuevo Trigger con nuevo `activationRsi1m`
- El MFS-1m del tick anterior no contamina el siguiente Trigger

**No hay Opción A/B/C de TIMEOUT. Ya está resuelto por la arquitectura existente.**

### Comunicación FS↔Trigger: ya existe, hay que hacerla más rica

Hoy:
- FS corre cada 60s chequeando RSI 15m
- Trigger corre cada 1s chequeando RSI 1m
- El Trigger recibe un snapshot al inicio (TriggerContext) y opera independiente
- La única comunicación de vuelta: `invalidationLevel` (M1A) → FRESH_RECOVERED

El problema: el snapshot inicial es un punto en el tiempo. El Trigger no sabe lo que
hace el FS mientras corre. Si el RSI 15m volvió a subir y hay nueva info → Trigger
no lo ve hasta el próximo gate de invalidación.

Lo que hay que mejorar: enriquecer el snapshot con contexto que explique la señal,
no solo sus valores puntuales. El mecanismo de comunicación de vuelta (FRESH_RECOVERED,
PRICE_BREACH → Option B) ya es el correcto — extenderlo con MFS-1m como nuevo canal.

---

## Diseño MFS-1m — mecanismo completo

### Concepto

El RSI 1m debe hacer su propio mini failure swing dentro de la ventana del Trigger:

```
SHORT:
  1. RSI 1m sube hasta mini pico (rebote dentro del Trigger)
  2. La rally fue suficientemente significativa (miniRallyConfirmed)
  3. RSI 1m cae desde ese pico hasta el FairPoint → mfsConfirmed → entrada habilitada

FairPoint = (miniPeak1m + activationRsi1m) / 2
```

Esto replica exactamente el pattern de Wilder en 1m:
- `activationRsi1m` = donde estaba el RSI 1m al arrancar el Trigger (el "piso de referencia")
- `miniPeak1m` = hasta dónde subió el RSI 1m (el "pico del mini rally")
- FairPoint = nivel medio → cruzarlo bajando confirma que el rally falló

### Umbral de rally mínimo — dinámico, anclado al mecanismo superior

En lugar de threshold fijo (≥55), el rally mínimo se deriva del drop que generó la señal 15m:

```
Δ_min = drop_15m × 0.5

  M1A:  drop_15m = peakRsi - confirmRsi
         (ej. pico 70, confirmación 64 → drop=6pp → Δ_min=3pp)

  CIMA: drop_15m = drop1 = prevRsi - currentRsi
         (ej. pico 53, primer tick 46 → drop=7pp → Δ_min=3.5pp)
```

`miniRallyConfirmed = (miniPeak1m - activationRsi1m) >= Δ_min`

Lógica: si el 15m cayó fuerte, el rebote 1m que vamos a explotar debe ser proporcionalmente
real. Si el 15m cayó apenas el mínimo (CIMA 5pp → Δ_min=2.5pp), el rebote que pedimos
es pequeño pero al menos existente. No entramos en caída libre sin rebote previo.

**Floor mínimo de Δ_min:** a definir tras backtest. Candidato: 3pp para M1A, 2pp para CIMA.

### Estado interno a agregar en ActiveTrigger

```typescript
interface ActiveTrigger {
  // ... campos actuales sin cambios ...

  /** RSI 1m en el primer tick del Trigger */
  activationRsi1m: number;
  /** RSI 1m más alto visto desde activación (SHORT) / más bajo (LONG) */
  miniPeak1m: number;
  /** El rally 1m desde activationRsi1m fue suficientemente significativo */
  miniRallyConfirmed: boolean;
  /** RSI 1m bajó al FairPoint desde miniPeak1m → entrada habilitada */
  mfsConfirmed: boolean;
}
```

### Lógica por tick (SHORT)

```typescript
// Actualizar mini peak
if (rsi1m > trigger.miniPeak1m) trigger.miniPeak1m = rsi1m;

// Rally confirmado: subió Δ_min desde el punto de activación
const deltaMin = ctx.drop15m * 0.5; // viene de TriggerContext enriquecido
if (!trigger.miniRallyConfirmed && trigger.miniPeak1m - trigger.activationRsi1m >= deltaMin) {
  trigger.miniRallyConfirmed = true;
}

// MFS confirmado: RSI 1m bajó al FairPoint desde el mini peak
if (trigger.miniRallyConfirmed && !trigger.mfsConfirmed) {
  const fairPoint = (trigger.miniPeak1m + trigger.activationRsi1m) / 2;
  if (rsi1m <= fairPoint) trigger.mfsConfirmed = true;
}

// Entrada: convergencia simultánea
if (score >= 5 && trigger.mfsConfirmed) → ENTRADA
```

### Convergencia simultánea (no secuencial)

```
cada tick (1s):
  ├── actualizar MFS-1m state (miniPeak, confirmed)
  ├── calcular score (Bloque A + B) — sin cambios
  └── si score≥5 AND mfsConfirmed → ENTRADA inmediata
```

Ambas condiciones corren en paralelo. La entrada ocurre cuando convergen.
`mfsConfirmed` sticky: una vez true, permanece. No flip-flop tick a tick.

---

## Contexto enriquecido que FailureSwing debe pasar al Trigger

La interfaz `TriggerContext` actual no incluye suficiente contexto de la señal.
Hay que agregar:

```typescript
interface TriggerContext {
  // ... existente sin cambios ...

  /** Mecanismo que generó la señal: 'A' para M1A, 'CIMA' para CIMA */
  m1Mechanism: 'A' | 'CIMA';

  /** Cuánto cayó el RSI 15m para confirmar la señal — base para Δ_min */
  drop15m: number;

  /** Picos RSI >55 en las últimas 20 velas 15m — contexto de distribución */
  peakCount: number;

  /** Últimos 20 RSI 15m — trayectoria del approach al pico */
  m1RsiWindow: number[];
}
```

`m1RsiWindow` ya vive en swingState. `drop15m` se calcula en el momento de la detección.
`peakCount` ya lo calcula Lupa v3 para M1A. Costo de agregar: mínimo.

---

## Simetría con el mecanismo 15m existente

| Concepto | FailureSwing 15m | MFS-1m en Trigger |
|---|---|---|
| Referencia del drop | peakRsi → confirmRsi (≥5pp) | miniPeak → FairPoint |
| Gate dinámico | `invalidationLevel = peakRsi - 4.5` | `FairPoint = (miniPeak + activationRsi1m) / 2` |
| Señal de "release" | freshDrop ≥5pp → lanza Trigger | rsi1m ≤ FairPoint → mfsConfirmed |
| Ancla de contexto | m1Rsi (pico 15m) | activationRsi1m (inicio del Trigger) |
| Umbral proporcional | 5pp fijo | Δ_min = drop15m × 0.5 |
| Timeframe | 15m (horas/días de momentum) | 1m (minutos del rebote local) |

---

## Caída rápida — caso especial importante

Imagen analizada: BNB 1m con caída vertical de 15min. RSI 1m directamente en oversold.

En este caso:
- `activationRsi1m` ≈ 38 (ya muy bajo cuando arranca el Trigger)
- `miniPeak1m` nunca supera 45 durante la caída
- `Δ_min` = 3pp → `miniRallyConfirmed` requiere RSI 1m llegue a 41
- Si la caída es continua, RSI 1m nunca rebota → `mfsConfirmed = false` → no entra

Cuando el Trigger expira → FS re-evalúa en siguiente vela 15m.
Si el precio rebotó y hay nueva señal → nuevo Trigger con contexto fresco.
El punto de SL exit del trade malo → en 15m era la entrada limpia del siguiente setup.

**La lección:** en caídas rápidas hay que esperar contexto nuevo. El MFS-1m fuerza
exactamente eso al exigir un rebote real antes de entrar.

---

## Parámetro pendiente — RSI period para MFS-1m

El Trigger ya usa RSI(14) para el Bloque B. Propuesta para MFS-1m: **RSI(7)**.

Justificación:
- La ventana del Trigger es de hasta 15 velas 1m
- RSI(14) en 15 velas con historial = útil para contexto macro 1m
- RSI(7) en 15 velas = más responsivo al mini rally de 3-7 velas que queremos detectar
- El Trigger ya fetchea 25 velas 1m históricas → calentamiento resuelto para ambos periods
- RSI(7) es el standard en literatura para scalping/micro timeframes (Cardwell, Elder)

Propuesta: usar RSI(7) **solo para el MFS-1m** (activationRsi1m, miniPeak1m, FairPoint).
Mantener RSI(14) para el Bloque B del scoring (sin cambios al scoring actual).

**Validar en backtest antes de fijar.**

---

## Propuesta de backtest — metodología precisa

### Principio (de Diego)

Antes de implementar: validar las teorías (FairPoint, Δ_min, RSI period) con datos reales.
Escala pequeña y precisa. No escalar hasta tener resultados limpios.

El problema histórico en backtesting: sincronización de horarios entre 15m y 1m.
Solución: descargar a archivo, no operar en memoria.

### Metodología propuesta

```
Paso 1 — Seleccionar casos de prueba
  Usar trades SL_HIT del histórico JSON (ic-matrix-trade-history)
  Filtrar los que tienen ts_signal y ts_open disponibles
  Empezar con 10-15 casos de CIMA SL_HIT (más expuestos al problema)

Paso 2 — Descargar datos a archivo
  Por cada caso:
    - Descargar velas 15m del símbolo: [ts_signal - 5h, ts_signal + 3h] → archivo JSON
    - Descargar velas 1m del símbolo: [ts_signal, ts_signal + 1h] → archivo JSON separado
    - Guardar en scripts/backtesting-matrix/.cache/ con nombre:
      {SYMBOL}-15m-signal-{ts_signal}.json
      {SYMBOL}-1m-trigger-{ts_signal}.json

Paso 3 — Simular MFS-1m sobre los 1m descargados
  Para cada caso:
    a. Determinar ts_trigger (cuando se habría lanzado el Trigger)
    b. Filtrar velas 1m desde ts_trigger hasta ts_trigger + TTL
    c. Calcular RSI(7) y RSI(14) sobre esas velas
    d. Simular tick a tick: miniPeak, miniRallyConfirmed, FairPoint, mfsConfirmed
    e. Registrar: ¿habría entrado? ¿en qué tick? ¿a qué precio?
    f. Comparar: precio de entrada MFS vs precio de entrada real vs resultado

Paso 4 — Métricas
  - Trades bloqueados por MFS-1m (no hubieran entrado) → ¿cuántos eran SL_HIT?
  - Trades que MFS habría entrada en punto diferente → ¿mejor o peor resultado?
  - FairPoint calibration: ¿el nivel medio fue demasiado exigente o demasiado fácil?
  - Δ_min calibration: ¿3pp de rally mínimo es realista en los casos analizados?
```

### Estructura del test en framework

```
scripts/backtesting-matrix/tests/mfs-1m-validation.ts

  1. Cargar archivos de cache 15m + 1m (no fetches en vivo)
  2. Para cada caso: simular el Trigger con MFS-1m
  3. Output: tabla comparativa entrada-real vs entrada-MFS vs resultado
  4. Al final: WR con MFS vs WR sin MFS sobre el conjunto de prueba
```

**El framework no se toca. El test es un archivo nuevo en tests/.**

---

## Estado del diseño — qué está claro y qué falta

### Definido

| Qué | Valor |
|---|---|
| Concepto MFS-1m | RSI 1m forma mini failure swing dentro del Trigger |
| FairPoint | `(miniPeak1m + activationRsi1m) / 2` — dinámico, no estático |
| Umbral de rally | `Δ_min = drop15m × 0.5` — anclado al mecanismo superior |
| Convergencia | score≥5 AND mfsConfirmed simultáneo |
| TIMEOUT behavior | NO es gate duro — FS re-evalúa normalmente (arquitectura existente) |
| Contexto a pasar | m1Mechanism, drop15m, peakCount, m1RsiWindow |
| Caída rápida | miniRallyConfirmed=false → no entra → FS re-evalúa → contexto fresco |

### Falta validar en backtest

| Parámetro | Candidato | A validar |
|---|---|---|
| RSI period MFS-1m | 7 | ¿Detecta mini rallies de 3-7 velas mejor que 14? |
| Δ_min floor | 2pp CIMA / 3pp M1A | ¿Es realista en casos históricos? |
| FairPoint exigencia | midpoint exacto | ¿Es demasiado exigente? ¿Conviene 40-45% del rally? |
| Edge case activationRsi1m≥55 | miniRallyConfirmed inmediato | ¿Con qué frecuencia ocurre? |

### Pendiente de arquitectura

| Qué | Dónde |
|---|---|
| Agregar drop15m, m1Mechanism, peakCount a TriggerContext | ic-matrix-trigger.service.ts |
| Calcular drop15m en FS y pasarlo a startTracking() | failure-swing-entry.service.ts |
| Agregar 4 campos MFS a ActiveTrigger | ic-matrix-trigger.service.ts |
| Lógica tick MFS-1m antes del scoring | ic-matrix-trigger.service.ts tick() |

---

## Literatura relevante

- **RSI(7) en scalping:** Cardwell (1994) — período corto más representativo para
  confirmaciones de agotamiento en timeframes de minutos.
- **Fair Point (Wilder):** la entrada en failure swing original ocurre cuando RSI
  rompe el nivel intermedio entre el pico y el mínimo anterior. FairPoint propuesto
  es exactamente ese nivel.
- **Multi-timeframe stacking:** failure swing 15m + mini failure swing 1m = confirmación
  de agotamiento en dos timeframes. Literatura reporta mejora de WR de 60-70% a 75%+.
- **peakCount como distribución:** Cardwell — múltiples peaks en la misma zona RSI
  indican distribución institucional acumulando, no agotamiento puntual.
