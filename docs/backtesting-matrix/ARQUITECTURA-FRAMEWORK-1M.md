# Arquitectura Framework — Integración 4 Pantallas con Velas 1m
## Versión 1.0 — 2026-06-29

---

## Principio de diseño

El sistema IC Matrix es un triple screen extendido a cuatro temporalidades.
Cada capa filtra y delega a la siguiente. Ninguna capa puede usar datos
que su capa inferior aún no produjo. Esta regla es la única fuente de verdad
del framework — toda línea de código debe poder justificarse contra ella.

```
4h  → contexto macro (S1: BEAR/BULL/NEUTRAL, ATR, MACD)
 ↓
1h  → contexto intermedio (S2: CI+ADX, RSI zona, slope)
 ↓
15m → detección del failure swing (M1A / CIMA, VAV / ANCHOR)
 ↓
1m  → ejecución real (Trigger, precio de fill, SL/TP, Lock, salida)
```

La capa 1m es la más micro y tiene acceso de lectura a todos los datos
de las capas superiores que ya se produjeron. No puede leer datos de capas
que aún están en formación al momento del tick 1m.

---

## Las cuatro pantallas — responsabilidades

### Pantalla 4h — Contexto macro
- **Qué produce:** S1 (BEAR/BULL/NEUTRAL), ATR(14), MACD hist, vela cerrada más reciente
- **Cuándo se actualiza:** al cierre de cada vela 4h — **modelo simplificado, decidido:** la actualización (la "alerta") de esta pantalla ocurre exclusivamente al cierre de la vela 4h. No hay frescura intra-vela en esta capa.
- **Regla de causalidad:** una señal 15m a las 14:15 usa la vela 4h que cerró en 12:00, no la que cierra a las 16:00
- **En el framework:** `lookup4h` → `slot - SLOT_4H` ✅ ya correcto

### Pantalla 1h — Contexto intermedio
- **Qué produce:** RSI 1h, S2 (CI+ADX régimen), slope 4h del RSI 1h, RSI zone (para triple screen)
- **Cuándo se actualiza:** al cierre de cada vela 1h — **modelo simplificado, decidido:** la pantalla 1h (igual que la 4h) solo emite/actualiza contexto en el cierre de su propia vela, nunca intra-vela. No se modela frescura intra-1h en esta capa — esa frescura solo existe en la capa 1m vía `freshRsi15m`.
- **Regla de causalidad:** una señal 15m a las 14:15 usa la vela 1h que cerró a las 14:00 (13:00-14:00), no la que cierra a las 15:00
- **En producción:** `const last = candles1h.length - 2` (la antepenúltima = última cerrada)
- **En el framework:** `lookup1h` → **BUG IDENTIFICADO** → devuelve `slot` en vez de `slot - SLOT_1H`
- **Fix decidido (ya no es duda abierta):** retrasar a vela cerrada — `const prev = slot - SLOT_1H; return map1h.get(prev) ?? null`. Pendiente de aplicar en código (Paso 1 de implementación), no de diseño.
- **Gap dejado abierto a propósito (ver tabla de gaps, fila 6):** producción genera pre-alertas cada 15m usando datos "frescos" de la vela 1h en formación (no solo al cierre de hora). El framework v1 NO modela esto — solo reacciona a cierres de vela 1h, igual que ya decidimos para la 4h. Se documenta como gap conocido, no se resuelve ahora.

**Auditoría de vetos S1(4h)/S2(1h) — confirmado contra código real (no contra docs viejos):**
- **S1_FLIP y H3 veto: REMOVIDOS de producción, no existen como vetos funcionales hoy.** Confirmado en `ic-matrix.service.ts:494` y `entry-executor.service.ts:292-293` ("S1_FLIP y FRESH_GATE removidos del checkEntry — validado en backtesting OOS que el FS 15m es suficiente criterio de contexto"). `onH3Expired()` (`entry-executor.service.ts:394`) existe en código pero sin ningún llamador — código muerto. El enum `InvalidationReason` conserva ambos strings por compatibilidad de tipos/logs, no por uso activo. **Implicancia para el framework: NO hay que emular S1_FLIP ni H3 — emularlos sería introducir un veto que producción ya no aplica, sesgando el framework a ser MÁS estricto que producción.**
- **Vetos/gates que SÍ siguen activos en S2 (1h) hoy:**
  - **CI + ADX (régimen S2):** `ic-matrix.service.ts:504-505` — si `getCiRegime(ci14, adx14)` devuelve zona ambigua, no se emite señal ese ciclo (`signalEmitted: false`). Es un gate de no-emisión, no una invalidación de señal en curso.
  - **RSI zone (1h):** `ic-matrix.service.ts:508` — `getRsiZone(rsi1hArr, last)` selecciona la clave de la tabla estadística (no es un booleano de veto, es un selector de contexto).
  - **"Slope" como veto: no existe** — búsqueda exhaustiva en `ic-matrix/` sin resultados para ese término.
- **Confirmado: todo lo anterior usa exclusivamente vela 1h y 4h CERRADA**, sin excepción: `ic-matrix.service.ts:479` — `const last = candles1h.length - 2` (comentario explícito: "última vela CERRADA, la última puede estar formando"); para 4h, `candles4h.slice(0, -1)` (líneas 488, 491) descarta la vela en formación antes de calcular `calcImpulse`. No hay ningún punto en S1/S2 que lea datos intra-vela.
- **Nota de discrepancia documental (no de código):** `CLAUDE.md` describe el flujo como "C0 (S1 4h) → H3 veto → Fresh Gate → RSI extremo → M1/M2 → Lupa score → Trigger 1m" — esa descripción está desactualizada; H3 y Fresh Gate ya no son vetos funcionales. La documentación interna más reciente (`docs/arquitectura/ic-matrix/arquitectura-real-2026-06.md`) ya refleja esto correctamente. El framework debe seguir el código real, no `CLAUDE.md`, en este punto.

### Pantalla 15m — Detección del failure swing
- **Qué produce:** señal M1A o CIMA, con mecanismo VAV o ANCHOR, en la vela confirmatoria (`entryIdx`)
- **Qué hereda:** S1 de 4h, RSI 1h de 1h (ambos de sus últimas velas cerradas)
- **Regla de causalidad:** la señal se confirma al cierre de `bars15m[entryIdx]`
  - VAV: `entryIdx = m1Idx + 1` (drop ≥5pp en una vela)
  - ANCHOR: `entryIdx = m1Idx + 2` o `m1Idx + 3` (drop acumulado ≤2 velas extra)
- **Estado del framework:** ✅ corregido con `entryIdx` en `signal-scanner.ts`

### Pantalla 1m — Ejecución real (a implementar)
- **Cuándo se activa:** al cierre de `bars15m[entryIdx]` — timestamp exacto = `bars15m[entryIdx].ts + 900` segundos
- **Ventana temporal:** una vela 15m (900s) por defecto, **pero puede encadenarse** vía `TIMEOUT_CONTINUE` (ver más abajo) — no es un timeout definitivo
- **Qué hereda:** S1 4h, RSI 1h, todos los campos del `RawSignal` (m1Idx, m1Bar, m1Rsi, dir, mechanism, etc.)
- **Qué decide:** si hay entrada, a qué precio, dónde va el SL, dónde va el TP, gestión del Lock
- **REVISIÓN (post-auditoría del `tick()` real):** esta pantalla no es un evaluador de una sola ventana de 15 min — es un **loop continuo** (réplica de `ic-matrix-trigger.service.ts: tick()`), que en cada minuto recalcula `freshRsi15m` (RSI con la vela 15m en formación incluida) y evalúa simultáneamente: entrada (CIMA) o cancelación estructural (M1A), invalidación por RSI fresco (`FRESH_RECOVERED`, M1A), invalidación por RSI cerrado (`M1_INVALIDATED`), invalidación por precio (`PRICE_BREACH_M1H`), y continuación entre ventanas (`TIMEOUT_CONTINUE` / `CIMA_TIMEOUT_CONTINUE`). Ver sección dedicada más abajo.

---

## Diseño de la capa 1m

### REVISIÓN DE ALCANCE — el Trigger es un loop continuo, no una ventana única

Auditoría directa de `ic-matrix-trigger.service.ts: tick()` (corre cada 60s
mientras el Trigger está activo para un símbolo) muestra que el modelo real
es más rico que "una ventana de 15 min, entra o se cancela". El diseño
correcto, decidido tras este hallazgo, es: **portar fielmente el `tick()`
completo**, usando velas 1m cacheadas en vez de polling en vivo. Esto cierra
(no solo aproxima) el gap de "vela fresca 15m", porque el cierre de la vela
15m en formación, en cualquier instante, es matemáticamente idéntico al
cierre de la última vela 1m disponible hasta ese instante dentro de esa
ventana — no hace falta estimarlo, se reconstruye exacto con datos 1m reales.

### Primitiva central — `freshRsi15m(ts)`

```
function freshRsi15m(ts: number, closedBars15m: Bar[], bars1m: Bar1m[]): number {
  // 1. Tomar los cierres de las velas 15m ya cerradas antes del slot 15m que contiene a `ts`
  // 2. Reconstruir la vela 15m "en formación": open = open real de esa vela 15m,
  //    high/low = máx/mín acumulado de las velas 1m desde la apertura del slot hasta `ts`,
  //    close = close de la última vela 1m con cierre ≤ ts
  // 3. closes = [...closedBars15m.map(c => c.c), formingClose]
  // 4. return calcWilderRsi(closes, 14) — último valor
}
```

Esta función es el reemplazo causal y honesto de "esperar el cierre de la
vela 15m". Se usa en **todos** los puntos donde producción usa RSI "fresco":
CIMA Trigger (ENTER/CANCEL/WAIT), M1A `FRESH_RECOVERED`, y también podría
usarse para adelantar la propia confirmación M2 (`entryIdx`) al momento
exacto intra-vela en que el drop≥5pp se cumple — explorar en Fase 2 si el
tiempo lo permite, pero no es prerrequisito para v1.

### El loop completo — réplica de `tick()`

En cada vela 1m dentro de la ventana activa (desde que el Trigger se activa
hasta que algo lo resuelve), en este orden exacto (igual que producción):

```
1. TIMEOUT check: ¿ts >= timeoutAt (cierre de la vela 15m actual)?
   → Si sí: evaluar TIMEOUT_CONTINUE (ver sección dedicada) antes de declarar TIMEOUT final.

2. FRESH_RECOVERED (solo M1A, si invalidationLevel definido):
   freshRsi = freshRsi15m(ts, ...)
   SHORT: freshRsi > invalidationLevel → invalida, vuelve a WAITING_M1
   LONG:  freshRsi < invalidationLevel → invalida, vuelve a WAITING_M1

3. M1_INVALIDATED (con RSI 15m CERRADO, no fresco — ya causal hoy):
   rsi15mClosed = RSI de la última vela 15m cerrada
   SHORT: rsi15mClosed > m1Rsi + 1 → invalida
   LONG:  rsi15mClosed < m1Rsi - 1 → invalida

4. PRICE_BREACH_M1H (mezcla cerrado + en formación):
   closeBreach: alguna vela 15m CERRADA desde m1Ts con close ≥/≤ m1High → breach definitivo
   highBreach:  ≥2 velas 15m CERRADAS con high/low ≥/≤ m1High         → breach sostenido
   openBreach:  la vela 15m EN FORMACIÓN (reconstruida desde 1m) tiene high/low ≥/≤ m1High → breach en curso
   Si cualquiera → invalida (vuelve a WAITING_M1)

5. Lógica de entrada (depende del mecanismo):
   CIMA: freshRsi = freshRsi15m(ts, ...)
         freshRsi cruza más allá de pivotRsi ± cancelTolerance(2.5) → CANCELLED
         freshRsi alcanza pivotRsi ± entryBuffer(0.5)               → ENTER (fill = bar1m.close)
   M1A:  bar1m.high/low rompe m1High → CANCELLED (vía paso 4, ya cubierto)
         si no hay breach → ENTER en la primera vela 1m limpia (fill = bar1m.close)
```

### TIMEOUT_CONTINUE / CIMA_TIMEOUT_CONTINUE — encadenamiento entre ventanas

Cuando se alcanza el timeout de una ventana (cierre de la vela 15m activa)
sin ENTER ni CANCELLED, producción **no determina automáticamente NO_ENTRY**:

```
M1A (invalidationLevel definido):
  rsi15mClosed (recién cerrada) vs m1Rsi:
    SHORT: rsi15mClosed <= m1Rsi → M1 intacto → TIMEOUT_CONTINUE (nueva ventana de 15min)
    LONG:  rsi15mClosed >= m1Rsi → M1 intacto → TIMEOUT_CONTINUE
    si no → TIMEOUT final (NO_ENTRY)

CIMA (invalidationLevel ausente):
  rsi15mClosed vs m1Rsi (misma condición de "M1 intacto")
  Y precio no debe haber pasado el TP teórico:
    pricePastTp = |precio actual - m1Price| > slDistAbs (en la dirección de la TP)
  Si M1 intacto Y !pricePastTp → CIMA_TIMEOUT_CONTINUE (nueva ventana)
  si no → TIMEOUT final (NO_ENTRY)
```

**Esto puede encadenarse varias veces** — una señal puede sobrevivir varias
velas 15m de espera antes de finalmente entrar, cancelarse, o agotar las
condiciones de continuación. El framework debe modelar esto como un loop
que se extiende ventana tras ventana, no como una sola evaluación de 15 min.

**Nota de honestidad:** este encadenamiento ocurre TODO antes del fill —
es independiente del cap de 4h del walk-forward post-entry (ese cap aplica
solo después de que hay un fill real). No hay límite documentado en
producción para cuántas veces puede encadenarse TIMEOUT_CONTINUE — el
framework debe registrar esto en el trace y, si en la práctica se observan
cadenas muy largas (ej. >12h esperando entrada), reportarlo como hallazgo
antes de asumir que es correcto seguir esperando indefinidamente.

### SL/TP — cálculo desde fill real 1m

**Confirmado contra producción actual** (no es un plan futuro — ya está
implementado y corriendo): `ic-matrix-executor.service.ts:248-258` +
`matrix-params.json` (`global.atr_mult: 0.05`, `global.rr_ratio: 1.2`).

```
fillPrice  = bar1m.close          (precio real de fill)
slDistAbs  = |m1High - fillPrice| + atr4h × atr_mult   (atr_mult = 0.05)
atrBasedPct = (slDistAbs / fillPrice) × 100
slPct      = max(atrBasedPct, 0.5)                     (piso 0.5%)
tpPct      = slPct × rr_ratio                          (rr_ratio = 1.2)

slPrice = fillPrice + slDist  (SHORT) / fillPrice - slDist  (LONG)
tpPrice = fillPrice - slDist × rr_ratio  (SHORT) / fillPrice + slDist × rr_ratio  (LONG)
  donde slDist = slPct% del fillPrice
```

**CORRECCIÓN — `atr4h` NO es `signal.ctx4h.atr`:**
Verificado en `failure-swing-entry.service.ts:1196` y `:1268` (`calcSlDistAbs`):
producción **refetchea ATR4h fresco** (`fetcher.symKlines(symbol, '4h', 20)` →
`calcAtr14`) en el momento exacto de la confirmación M2 (transición de la
capa 15m hacia el Trigger 1m) — **no** reutiliza el ATR que tenía la señal
original en `ctx4h` cuando se detectó el pico M1. Esto importa porque entre
`m1Idx` (pico) y `entryIdx` (confirmación) pueden pasar 1-3 velas 15m, y
para CIMA la ventana de espera puede ser de hasta 6h — el ATR4h puede
corresponder a una vela 4h distinta a la que tenía la señal en su origen.

**Implicancia para el framework:** el ATR4h usado en el cálculo de SL/TP
debe recalcularse en el momento de `entryIdx` (cierre de la vela
confirmatoria 15m), no heredarse de `sig.ctx4h.atr` capturado en `m1Idx`.
Es un timestamp distinto al de la Pantalla 4h original de la señal — una
tercera lectura de ATR4h en el flujo, anclada al momento de transición
15m→1m.

**Hallazgo adicional (confirma Gap #1, pero solo para CIMA):** en la línea
1196 (ruta CIMA), `refPrice` que se le pasa a `calcSlDistAbs` es
`openCandle.c` — el cierre de la **vela 15m aún en formación**
(`candles[candles.length - 1]`). Es evidencia directa, en código, del gap
de "vela fresca 15m" que ya documentamos.

**Pero la ruta M1A (línea 1268) es distinta:** ahí `refPrice` es
`state.m1Price` — el precio del pivot estructural M1, un valor ya fijo
y cerrado (no la vela en formación). Es decir, **el gap de vela fresca
en el cálculo de SL solo aplica a CIMA, no a M1A** — para M1A, el
framework ya replica esto fielmente sin gap, porque `m1Price` es
exactamente el mismo dato (cierre del pico estructural) que ya usamos.

El framework, para CIMA, usará el cierre de `bars15m[entryIdx]` como
`refPrice` en lugar de la vela en formación — consistente con el resto
del diseño, conservador respecto a producción. Para M1A, no hay ajuste
necesario: ya es fiel.

**Por qué desde el fill 1m y no desde el cierre 15m:**
El fill precio cambia con cada tick 1m. Producción calcula `slDistAbs`
contra `m1High` (el extremo del pico estructural) y luego lo convierte a
porcentaje usando el `entryPrice` real del fill — no el cierre de la vela
15m de confirmación. El framework debe replicar esta misma secuencia exacta,
leyendo `atr_mult` y `rr_ratio` de `matrix-params.json` en vez de
hardcodearlos, para que un cambio futuro en producción no desincronice
el framework silenciosamente.

**Nota:** esto reemplaza la fórmula anterior `tp_pct = sl_pct` (RR=1.0
implícito) que existía antes de este refactor — la versión vigente ya
tiene RR=1.2 configurable. El framework debe simular la versión *actual*
de producción, no una versión histórica.

### Mecanismo de Lock en 1m

```
Mientras se recorren velas 1m post-entry:

  Para cada vela 1m en walk-forward:
    1. Verificar SL/TP primero (con el SL actual)
    2. Si price alcanzó 70% del recorrido hacia TP → activar Lock:
         lockSL = fillPrice + tpDist × 0.60  (SHORT protege ganancia)
                = fillPrice - tpDist × 0.60  (LONG  protege ganancia)
       El SL se mueve a lockSL para las velas siguientes
    3. Si el SL (ahora lockSL) es tocado → resultado LOCK (ganancia parcial)

Threshold: 70% del tpDist → activa Lock al 60% del tpDist
```

El mismo mecanismo existe hoy en `trade-simulator.ts` con `lockTriggerFrac=0.70`
y `lockFloorFrac=0.60`, pero se evalúa al cierre de velas 15m. En 1m se
evalúa en cada cierre de vela 1m — resolución 15x más fina, lo que puede
capturar el lock y la salida con mayor precisión.

### Cap del walk-forward post-entry — 4 horas

**Decisión (confirmada):** el walk-forward en 1m tiene un tope de **4 horas**
(240 velas 1m) desde el fill. En producción, el trade más largo registrado
duró ~4h. Pasado ese tope sin tocar SL/TP/Lock, la operación se marca `OPEN`
(no cuenta como ganadora ni perdedora), igual que hace hoy el simulador 15m
con su cap de 48h — solo que aquí el cap es mucho más ajustado a la realidad
observada en trades reales, no a un margen de seguridad amplio.

**Por qué no usar 48h:** un cap más largo no solo es innecesario (no hay
evidencia de trades que duren tanto) sino que generaría ventanas de exclusión
de símbolo más largas de las reales — ver siguiente sección.

### Exclusividad por símbolo — una posición a la vez

**Confirmado en producción** (`failure-swing-entry.service.ts:510`):

```typescript
startTracking(signal: IcSignal, ...): void {
  if (this.activePolls.has(signal.symbol)) return;
  // ... solo si no hay tracking activo para ese símbolo se inicia uno nuevo
}
```

Mientras un símbolo tiene un tracking/posición activa, **cualquier señal
nueva de ese mismo símbolo se descarta silenciosamente** — no se encola,
no se reemplaza, simplemente no se evalúa. Solo puede haber una operación
abierta por símbolo en simultáneo.

**Modelo de control por pantallas (confirmado):** no importa si la señal
que gana el slot es M1A o CIMA — la primera que dispara `startTracking`
para ese símbolo se queda con el control. Mientras la ejecución 1m está
activa para un símbolo, eso *es* la representación de "hay una operación
en curso" — no hace falta un chequeo aparte de posición abierta.

El control vuelve a la capa 15m **en el momento exacto en que la ejecución
1m termina** (toca TP, SL, o sale por Lock) — recién ahí la pantalla 15m
vuelve a buscar nuevas entradas para ese símbolo. Mientras 1m está activo,
15m sigue escaneando pero cualquier señal nueva del mismo símbolo se
descarta — el control simplemente no está disponible para ese símbolo.

**Implicancia para el framework 1m (regla a implementar, no opcional):**
el simulador debe modelar esto como una máquina de estados por símbolo:
`LIBRE → (señal entra) → EN_EJECUCION_1M → (TP/SL/Lock) → LIBRE`.
Toda señal nueva del mismo símbolo que aparezca mientras el estado es
`EN_EJECUCION_1M` se descarta del conteo de resultados — exactamente como
pasaría en producción. Si el simulador no aplica esta regla, el backtest
contará trades que producción nunca habría tomado (señales "fantasma"
durante una posición ya abierta), inflando N de forma irreal.

**Desempate cuando dos señales del mismo símbolo aparecen en el mismo
ciclo de scan (M1A y CIMA simultáneas):** no importa cuál de las dos —
la primera que el código procesa en el orden de iteración gana el slot,
igual que en producción (`if (this.activePolls.has(symbol)) return`
simplemente descarta lo que llega después, sin lógica de prioridad entre
mecanismos). El framework debe iterar señales en orden cronológico estricto
y aplicar la misma regla de "el primero que llega, gana" sin distinguir
mecanismo.

**Por qué el cap de 4h (no más) importa doblemente aquí:** una ventana de
exclusión más larga de la real bloquearía más señales subsecuentes de las
que producción bloquearía — sesgando el N hacia abajo de forma artificial.
Mantener el cap fiel a la duración real observada (4h) es lo que hace que
esta exclusión sea honesta.

---

## Diseño de la capa de datos — descarga y caché de velas 1m

### El problema

3 años de velas 1m por símbolo ≈ 3 × 365 × 24 × 60 = 1,576,800 velas.
Descargar en una sola llamada: imposible (Binance limita a 1000 velas/request).
Descargar sin caché: ~1,577 requests por símbolo, inaceptable.

### Solución — caché por ventanas mensuales

```
data/cache/1m/
  SOLUSDT_202301.json   ← enero 2023, ~44,640 velas
  SOLUSDT_202302.json   ← febrero 2023, ~40,320 velas
  ...
  SOLUSDT_202506.json   ← junio 2025, parcial
```

**Estrategia de descarga:**
1. Verificar qué ventanas mensuales ya están en caché
2. Descargar solo las faltantes, en sub-requests de 1000 velas con paginación
3. Último mes: re-descargar siempre (puede estar incompleto)
4. Meses anteriores: nunca re-descargar (son histórico fijo)

**Estructura de cada archivo:**
```json
{
  "symbol": "SOLUSDT",
  "month": "2023-01",
  "from": 1672531200,
  "to": 1675209600,
  "candles": [
    { "ts": 1672531200, "o": 10.0, "h": 10.1, "l": 9.9, "c": 10.05, "v": 1234 },
    ...
  ]
}
```

**Función de acceso:**
```typescript
async function fetch1mWindow(
  symbol: string,
  fromTs: number,  // segundos — ts de inicio de la ventana
  toTs:   number,  // segundos — ts de fin (= fromTs + 900 para una ventana 15m)
): Promise<Candle1m[]>
```

Esta función carga solo los meses necesarios del caché local y filtra
por el rango exacto pedido. No descarga nada si el caché ya lo tiene.

### Sincronización de timestamps

**CORRECCIÓN respecto a la versión anterior de este documento:** el framework
real trabaja en **milisegundos**, no segundos. Confirmado en código:
`fetcher.ts` guarda `ts: +k[0]` tal cual lo devuelve Binance (ms, sin dividir),
y `context-builder.ts` define `SLOT_4H = 14_400_000` / `SLOT_1H = 3_600_000`
— ambos valores son milisegundos (4h y 1h respectivamente). `fetcher-1m.ts`
debe seguir esta misma convención: **todo en ms**, sin excepción, para no
desincronizar con `lookup4h`/`lookup1h`/`signal-scanner.ts` ya existentes.

**Validación de alineación (en ms):**
```
vela 15m con ts=T (apertura, ms)
  → cierra a T+900_000
  → ventana 1m: velas con ts en (T+900_000, T+1_800_000]  ← apertura de cada 1m
                                                              cuyo cierre ≤ T+1_800_000
```

Una vela 1m con ts=T+900_000 (apertura 15:45:00) cierra a T+960_000 (15:46:00).
Esta vela SÍ pertenece a la ventana de la señal.
Una vela 1m con ts=T+1_800_000 (apertura 16:00:00) cierra a T+1_860_000 (16:01:00).
Esta vela NO pertenece — está en la siguiente vela 15m.

---

## Gaps explícitos — tabla de referencia (revisada)

**Cambio de fondo tras la auditoría del `tick()` real:** los gaps #1 y #2
de la versión anterior de este documento (vela fresca en activación e
invalidación) **dejan de ser gaps irreducibles** — se cierran construyendo
`freshRsi15m(ts)` desde el caché de velas 1m, y el loop completo de
`TIMEOUT_CONTINUE`. Quedan solo gaps genuinamente estructurales:

| # | Gap | Efecto en el framework | Dirección del sesgo | Estado |
|---|---|---|---|---|
| 1 | RSI 1h de `lookup1h` (bug identificado) | Framework usa vela 1h actual (aún no cerrada); producción usa la anterior cerrada | RSI 1h hasta 1h de diferencia — afecta tier M1A y score CIMA | 🔴 Fix pendiente aprobado: `slot - SLOT_1H` — no aplicado aún |
| 2 | Confirmación M2 (`entryIdx`) sigue evaluándose a cierre de vela, no con `freshRsi15m` intra-vela | El framework sigue confirmando el drop≥5pp al cierre de `bars15m[entryIdx]`, no en el instante exacto intra-vela | Framework confirma 0-14 min más tarde que producción — conservador | ⚠️ Aceptado para v1, explorar en Fase 2 (no bloquea) |
| 3 | Latencia de ejecución real (red, Binance, slippage de mercado) | Producción tiene latencia entre decisión y fill real en Binance; framework asume fill instantáneo al close de la vela 1m | Framework puede ser ligeramente optimista en el precio de fill | ⚠️ No modelado, impacto esperado bajo (segundos vs velas de 1 min) |
| 4 | Cadenas largas de `TIMEOUT_CONTINUE` sin límite documentado | Si en los datos reales aparecen cadenas de muchas horas, no hay confirmación de que producción las sostenga así en la práctica (vs. otros vetos externos, ej. S1_FLIP, que sí podrían cortarlas) | Desconocido hasta correr datos reales | ⚠️ Pendiente observar en la primera corrida — reportar si aparecen cadenas anómalas |
| 5 | ~~S1_FLIP~~ — **NO es un gap, descartado tras auditoría de código** | S1_FLIP fue removido de producción (`ic-matrix.service.ts:494`, `entry-executor.service.ts:292-293`: *"S1_FLIP y FRESH_GATE removidos del checkEntry — validado en backtesting OOS"*). El enum `InvalidationReason` conserva el string por compatibilidad de tipos/logs, pero ningún código activo lo dispara hoy. **H3 veto también está removido** — `onH3Expired()` existe en `entry-executor.service.ts:394` pero sin ningún llamador (código muerto, confirmado por grep). | Ninguno — el framework NO debe modelar S1_FLIP ni H3, igual que producción ya no los tiene | ✅ Cerrado — no implementar, sería emular un veto que producción ya no aplica |
| 6 | Pre-alertas frescas cada 15m con datos de 1h en formación | Producción puede generar pre-alertas usando RSI 1h fresco (vela 1h aún abierta), no solo al cierre de hora; el framework solo reacciona al cierre de 1h (y de 4h) — decisión explícita de simplificación | Framework puede reaccionar hasta ~59 min más tarde que una pre-alerta de producción basada en datos frescos de 1h | ⚠️ Gap aceptado a propósito para v1 — dejado abierto, no se resuelve ahora. Revisar si en datos reales esto cambia materialmente el resultado de señales límite |

---

## Orden de implementación

Una vez este documento esté cerrado y aprobado:

### Paso 1 — Cerrar el framework 15m (pre-requisito)
- Aplicar fix `lookup1h`: `slot - SLOT_1H`
- Test unitario: verificar que `lookup1h(14:15)` devuelve contexto de la vela `13:00-14:00`
- Re-correr h85 con fix aplicado para obtener números baseline honestos

### Paso 2 — Fetcher de velas 1m con caché mensual
- `framework/data/fetcher-1m.ts` — descarga por ventanas de 30 días, caché en `data/cache/1m/`
- Test: descargar SOLUSDT enero 2024, verificar count y timestamps
- Test de sincronización: para una señal dada, verificar que la ventana 1m devuelta cae exactamente en `(entryIdx.ts+900, entryIdx.ts+1800]`

### Paso 3 — Simulador 1m (`framework/engine/sim-1m.ts`)
- `freshRsi15m(ts, ...)` como primitiva base, con su propio test unitario (vela 1m a vela 1m, comparar contra RSI calculado a mano)
- Réplica del loop `tick()` completo: FRESH_RECOVERED, M1_INVALIDATED, PRICE_BREACH_M1H, lógica de entrada CIMA/M1A, TIMEOUT_CONTINUE/CIMA_TIMEOUT_CONTINUE encadenado
- Recibe: `RawSignal`, `bars15m`, `bars1m` (desde `m1Idx` en adelante, no solo la ventana de `entryIdx`, porque el loop puede empezar a evaluar desde `entryIdx` y encadenarse)
- Devuelve: `{ result: 'ENTER'|'TIMEOUT'|'CANCELLED', fillPrice?, outcome: 'TP'|'SL'|'LOCK'|'OPEN', windowsChained: number, trace: ... }`
- El resultado incluye `fillPrice` real (close de la vela 1m de entrada) y `windowsChained` para detectar cadenas anómalas de `TIMEOUT_CONTINUE`
- SL/TP calculados desde `fillPrice` + ATR4h refetcheado en el momento de confirmación M2 (no heredado de `ctx4h` original)

### Paso 4 — Test de validación (un símbolo, IS+OOS)
- SOLUSDT, mismo rango que h81/h85
- Comparar: modelo 15m (actual) vs modelo 1m (nuevo) — WR, EV, N, breakdown por mecanismo
- Este es el primer número honesto del sistema completo

### Paso 5 — Extensión a más símbolos
- Solo después de validar SOLUSDT
- El caché mensual hace que la segunda corrida sea rápida

---

## Pruebas funcionales — flujos de escenario (más allá de lo unitario)

Las pruebas unitarias validan una función aislada (`lookup1h` no mira al
futuro, `computeSlDist` calcula bien la fórmula). No alcanzan para detectar
brechas de **sincronización entre capas** — esas solo aparecen siguiendo
un caso completo de punta a punta. Por eso, además de unitarias, cada
hito de implementación necesita al menos un flujo funcional como los
siguientes (trace completo impreso, revisado a mano, igual que h83):

**Flujo F1 — Camino feliz simple (VAV, sin Lock):**
Una señal VAV (`entryIdx = m1Idx+1`) entra en la primera vela 1m de su
ventana, camina derecho a TP sin tocar el 70% de Lock. Verificar: el
`fillPrice` es el cierre de la primera vela 1m válida, el SL/TP se calculan
desde ese fill (no desde el cierre 15m), y el resultado es `TP` antes de
las 4h de cap.

**Flujo F2 — ANCHOR con CANCELLED en 1m:**
Una señal ANCHOR donde el Trigger CIMA cancela (`freshRsi > pivotRsi + 2.5pp`)
en la vela 1m número 5 de la ventana. Verificar: la señal no genera ningún
trade, no se confunde con un timeout, y el símbolo vuelve a estado `LIBRE`
inmediatamente (no espera las 15 velas de la ventana).

**Flujo F3 — Dos señales del mismo símbolo, la segunda debe descartarse:**
Señal A entra y queda `EN_EJECUCION_1M`. Mientras está abierta (antes de
tocar TP/SL/Lock), aparece señal B del mismo símbolo (otro mecanismo o
mismo). Verificar: B se descarta, no se simula, no aparece en el conteo
de N. El estado vuelve a `LIBRE` solo cuando A se resuelve.

**Flujo F4 — Lock activado y luego tocado:**
Una señal entra, el precio avanza al 70% del recorrido a TP, el SL se
mueve a 60%, y luego el precio retrocede y toca ese SL ajustado.
Verificar: el resultado se clasifica como `LOCK` (no `SL` plano), y el
momento de activación del Lock queda en el trace (qué vela 1m lo disparó).

**Flujo F5 — Timeout de 4h sin resolución:**
Una señal entra y el precio nunca toca TP, SL, ni umbral de Lock dentro
de las 4h (240 velas 1m). Verificar: el resultado es `OPEN` (no se cuenta
ni a favor ni en contra), y el símbolo vuelve a `LIBRE` recién al cierre
de la vela 1m número 240.

**Flujo F6 — Borde de sincronización 15m↔1m:**
Una señal confirma a `entryIdx` con cierre exactamente en un múltiplo de
hora (ej: 16:00:00). Verificar que la ventana 1m toma las velas
`(16:00:00, 16:15:00]` y no se desliza una vela hacia atrás o adelante por
un error de off-by-one en el cálculo de slots.

**Flujo F7 — Borde de sincronización 1h↔15m tras el fix de lookup1h:**
Una señal 15m a las 14:46 (post-fix). Verificar que el RSI 1h usado es el
de la vela `13:00-14:00` (cerrada), no la de `14:00-15:00` (en formación) —
exactamente el caso que motivó la corrección de `lookup1h`.

**Flujo F8 — TIMEOUT_CONTINUE encadenado (M1A):**
Una señal M1A donde la ventana de 15 min agota sin ENTER ni invalidación,
pero el RSI 15m recién cerrado mantiene "M1 intacto" → debe continuar en
una segunda ventana, y eventualmente entrar ahí. Verificar: `windowsChained
>= 2` en el resultado, el trace muestra ambas ventanas, y el fill ocurre
en la segunda ventana sin haberse marcado TIMEOUT en la primera.

**Flujo F9 — FRESH_RECOVERED invalida antes del cierre de vela (M1A):**
Una señal M1A donde, a mitad de una ventana 1m, el RSI fresco (calculado
con `freshRsi15m` sobre velas 1m parciales) cruza el `invalidationLevel`
antes de que la vela 15m cierre. Verificar: el framework invalida en esa
vela 1m exacta, sin esperar al cierre de la vela 15m — este es el caso que
demuestra que el gap de "vela fresca" quedó efectivamente cerrado, no solo
documentado.

Cada flujo se documenta como un test en `tests/` con el trace impreso
(igual que h83), no solo un assert numérico — el objetivo es que un
humano pueda leer el trace y confirmar visualmente que la lógica respeta
la causalidad, igual que se hizo para validar `entryIdx`.

---

## Invariantes del código — reglas que se verifican en cada función

Cada función del framework debe cumplir y documentar en su header:

1. **Causalidad de datos:** qué dato más reciente usa y por qué ese dato ya existía en el momento de la señal
2. **Unidad de timestamps:** segundos o milisegundos — nunca mezclar en la misma función
3. **Gap declarado:** si hay una diferencia conocida con producción, nombrarla con `// GAP: [descripción]`
4. **Tests unitarios:** cada función que toca timestamps o índices de arrays debe tener un test que verifique el caso borde

---

## Decisiones cerradas (antes "dudas abiertas")

Las tres dudas originales de este documento ya están resueltas y no requieren
más discusión de diseño — solo aplicación en código (Paso 1-3 de implementación):

1. **Directorio de caché:** `scripts/backtesting-matrix/data/cache/1m/` (criterio del equipo, sin objeción).
2. **`pivotRsi` en el Trigger CIMA:** RSI al cierre de `bars15m[entryIdx]` (el dato que ya tenemos hoy) — sin dinamismo de vela fresca para v1. La frescura intra-vela ya se resuelve en otro punto (vía `freshRsi15m` durante el loop del Trigger), no en la definición del pivot mismo.
3. **Cap del walk-forward post-entry:** 4 horas (240 velas 1m) — no 48h. Ver sección dedicada "Cap del walk-forward post-entry".

**Nueva decisión de esta revisión (lookup1h + cadencia de actualización 4h/1h):**
El fix de `lookup1h` consiste en retrasar la lectura a la vela 1h cerrada
(`slot - SLOT_1H`), igual que ya funciona `lookup4h`. Además, se confirma el
modelo de cadencia para ambas pantallas superiores: **4h emite/actualiza
contexto solo al cierre de su vela; 1h emite/actualiza contexto solo al
cierre de su vela.** No se modela frescura intra-vela en 4h ni en 1h para
v1 — eso queda como Gap #6 documentado (pre-alertas de producción con datos
frescos de 1h cada 15m), abierto a propósito, no bloqueante.
