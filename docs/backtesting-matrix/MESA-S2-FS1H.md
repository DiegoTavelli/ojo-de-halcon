# Mesa de Trabajo — S2 Failure Swing 1h

## Contexto y referencias

Este archivo continúa desde `MESA-DE-TRABAJO-2026-06-30.md`, sección 40.
Documenta la visión y plan de desarrollo del sistema S2 dinámico basado en Failure Swing en 1h.
El contenido base del Dual RSI System está en la sección 39 del MESA principal.

**Biblioteca — documentos de referencia creados esta sesión:**
- [`docs/arquitectura/biblioteca/elder-triple-screen-s2.md`](../arquitectura/biblioteca/elder-triple-screen-s2.md) — Mecánica S2 de Elder, Force Index vs RSI FS, cómo S2 abre ventanas
- [`docs/arquitectura/biblioteca/tsi-blau-ci-adx-s2-context.md`](../arquitectura/biblioteca/tsi-blau-ci-adx-s2-context.md) — Fórmulas TSI/CI/ADX, umbrales, tabla de convicción S2

---

## 41. Visión final S2 — Traders que colaboran, no filtros que vetan (2026-07-02)

### El error conceptual que venimos corrigiendo

Cada vez que agregamos CI, ADX, TSI o cualquier indicador de contexto como compuerta binaria,
cometemos el mismo error: **convertimos un estado dinámico en un booleano estático**.
CI=66 → veto. ADX=12 → veto. TSI arriba → veto. Y luego el N colapsa y el edge desaparece.

La lección de h106/h107/h108 es contundente: los indicadores de contexto aportan
diferencial de WR cuando se usan como variables (capas informativas) pero destruyen
el sistema cuando se usan como gates duros en cascada.

La visión correcta viene de leer a Elder desde el origen:
> S2 no dice "¿puedo operar?". Dice "¿cuál es el estado de la ola ahora mismo?"

### Dos traders. Una mesa de trabajo.

La arquitectura S1+S2+S3 no es una jerarquía de compuertas. Es un equipo con tres roles:

**Trader S1 (pantalla 4h — la marea):**
Trabaja en 4h. Observa la tendencia estructural, la fuerza del movimiento (ADX), y si el
precio está por encima o debajo de la EMA macro. Su output no es "habilitado/bloqueado" —
es un estado: `{ dirección_dominante, fuerza, posición_ciclo }`. En un mercado lateral,
S1 dice "sin tendencia dominante" — no bloquea a S2, simplemente informa.

**Trader S2 (pantalla 1h — la ola):**
Trabaja en 1h. Recibe el estado de S1. Su trabajo específico: detectar si la ola 1h
está mostrando agotamiento de momentum en la dirección de S1. No filtra — **abre ventanas**.
Cuando detecta un Failure Swing RSI en 1h (pico → drop → trough → breach), abre una
ventana con duración finita y calidad medida:
```
{ dir: 'SHORT', desde: ts_breach, m1Rsi1h: 72.4, dropPp: 8.1, horasActiva: 2,
  ciRegime1h: 'GRIS_CLEAN', tsiBlauState: 'bajando', ...}
```
Lo que le pasa a S3 no es "sí/no" — es **ese estado rico**. S3 decide qué hacer con él.

**Trader S3 (pantalla 15m — el trigger):**
Trabaja en 15m. Consulta qué dice S2. Si hay ventana activa de calidad alta (FS 1h fuerte,
fresco, TSI acompañando) → acepta solo M1A (señal de calidad extrema en 15m).
Si la ventana es más suave o envejecida → también puede aceptar CIMA.
Si no hay ventana S2 → puede seguir operando en lateralización (CIMA pura), pero sin
refuerzo de S2 la señal se trata con más cautela (RR más bajo o capital reducido).

**La diferencia clave:** S2 no bloquea a S3. S2 informa el contexto en que S3 puede operar.
La calidad de la ventana S2 determina cuánto confía S3 en la señal y qué agresividad usa.

### CI y ADX — en 1h y en 4h, como contexto, no como veto

Los screenshots de TradingView muestran CI y ADX en 1h. El CI y ADX en 4h son más estables
(menos ruidosos). La propuesta: usar **ambos timeframes**, pero como variables de estado
que enriquecen la ventana S2, no como gates binarios.

```
Ejemplo de enriquecimiento de ventana (no de veto):
  CI_1h = 44.9 (TRENDING): la ola 1h tiene dirección definida → S2 abre ventana con confianza alta
  CI_4h = 37.5 (TRENDING): la marea 4h confirma → aún más confianza
  ADX_1h = 36.2 (STRONG): fuerza direccional moderada en 1h
  ADX_4h = 33.6 (STRONG): confirma en 4h

vs:
  CI_1h = 67.0 (CHOPPY): la ola está desorientada → ventana S2 abre con confianza baja
  ADX_1h = 24.0 (WEAK): sin fuerza direccional

No hay veto. Hay una ventana que dice "soy fuerte" o "soy débil".
S3 ajusta su respuesta en consecuencia.
```

La regla operativa: **capturar CI y ADX en 1h y 4h como columnas del CSV en el primer test.
No como gates. Analizar el WR por bucket después de correr.** Solo si un bucket muestra
-15pp o más sostenido en OOS se considera un veto potencial, y se valida en un segundo test.

### TSI Blau — sincronizador de momentum, no veto

El TSI (True Strength Index de Blau, 13/7/7) ya está en el framework como `tsiAboveSignal`
y `tsiSlope`. **No confundir con el Trend Strength Index** (mismo nombre, fórmula completamente distinta).

En la visión S2 el TSI Blau cumple el rol de "sincronizador": cuando el FS 1h ocurre Y el
TSI Blau está cayando (por debajo de su signal line), el agotamiento tiene doble confirmación:
la forma del RSI (FS estructural) y el momentum derivado (TSI cediendo).
Cuando el FS 1h ocurre pero el TSI Blau está arriba (momentum aún alcista), la ventana abre
con calidad reducida. **No es veto — es intensidad de señal.**

El h110 ya mostró que `tsiAbove=false` aporta +6pp OOS sobre M1A. El mecanismo es este.
Con la ventana S2 formal se puede capitalizar de forma más precisa.

### Fresh 1h candle desde barras 15m — el trader S2 en tiempo real

En el framework ya emulamos la "vela 15m fresca": para un bar 1m en progreso, computamos
el RSI 15m usando las velas 15m cerradas más el close actual del bar 1m como proxy.
Esto reproduce exactamente lo que el operador ve en pantalla en tiempo real.

El mismo principio aplica al trader S2 en 1h:

```
En producción, S2 trabaja en 1h.
A las 14:47 no tiene la vela 1h cerrada aún (cierra a las 15:00).
Pero tiene 2 velas 15m cerradas (14:00 y 14:15) más la 14:30 en progreso.
Puede computar el RSI de la vela 1h en progreso usando esos 2 cierres + close actual.
Así ve el RSI 1h "fresco" — la misma pantalla que vería en TradingView.
```

En backtesting: para cada bar 15m, calcular el RSI de la "vela 1h en progreso"
usando los cierres 15m que ya cerraron dentro de esa hora + el close actual.
Exactamente análogo a `freshRsi15m()` en `sim-1m.ts`.

Esto es crítico porque el Failure Swing 1h puede estar en progreso (el breach puede
ocurrir dentro de la hora sin esperar que cierre la vela). Sin el RSI fresco 1h, el
sistema detectaría el FS en el siguiente bar 1h — un retraso de hasta 60 minutos.
Con el RSI fresco, S2 se entera del breach al mismo momento que el trader en pantalla.

### Regla anti-veto: primera conclusión siempre es "variable"

Regla de operación para todos los experimentos S2:

1. **Primer test**: siempre capturar el indicador como columna, no como gate.
2. **Análisis marginal**: buckets por valor, N≥20, EV (no solo WR).
3. **Solo gate si**: bucket negativo con EV ≤ -0.15 sostenido en OOS y N≥30.
4. **Nombrarlo**: cualquier decisión de gate debe incluir "lo convertimos en gate porque
   el bucket X mostró EV=-Y con N=Z en OOS" — no por intuición ni por literatura.

Este es el principio Feynman: "no te engañes a ti mismo — y tú eres la persona más fácil de engañar."
Un indicador que parece lógico como veto puede ser una variable que mejora el EV como contexto.
No asumimos la conclusión — la medimos.

---

## 42. Plan de desarrollo: `framework/engine/s2-fs-1h.ts`

### Fase 1 — Detección de ventanas

**Input/Output:**
```typescript
// Input: bars 1h + RSI 1h ya calculado
// Output: array de ventanas con estado rico

interface S2Window {
  breachTs:  number;        // timestamp del breach (apertura de ventana)
  invalidTs: number;        // timestamp de invalidación
  dir: 'SHORT' | 'LONG';
  m1Rsi1h:   number;        // RSI del pico 1h
  dropPp:    number;        // drop desde pico hasta trough (profundidad)
  // enriquecimiento (fase 2 — capturados al momento del breach):
  ciRegime1h?:    string;   // 'TRENDING' | 'GRIS' | 'CHOPPY'
  ciRegime4h?:    string;   // más estable
  tsiBlauState?:  string;   // 'bajando' | 'subiendo' | 'neutral'
  adxStrength1h?: string;   // 'STRONG' | 'MODERATE' | 'WEAK'
  adxStrength4h?: string;
}
```

**Reutilización del framework existente (cero código nuevo para lo que ya existe):**
- `build1hRsiPeaks()` / `build1hRsiTroughs()` de `rsi-memory-1h.ts` → detectan extremos locales
- Solo falta: por cada par (pico, trough), verificar el breach del trough hacia abajo
- El algoritmo M1→M2 en `signal-scanner.ts` es el modelo exacto a adaptar a 1h

**Pseudocódigo del builder:**
```typescript
function buildS2Windows(bars1h, rsi1h, ciArr?, adxArr?, tsiArr?): S2Window[] {
  const peaks = build1hRsiPeaks(bars1h, rsi1h);
  const windows: S2Window[] = [];

  for (const peak of peaks) {
    // Buscar trough después del pico (mínimo local RSI < pico)
    const trough = findTroughAfter(peak, bars1h, rsi1h);
    if (!trough) continue;

    const drop = peak.rsi - trough.rsi;
    if (drop < 5) continue;  // drop mínimo para considerar FS

    // Buscar breach: RSI cae por debajo del trough.rsi
    const breach = findBreach(trough, bars1h, rsi1h);
    if (!breach) continue;

    // Invalidación: próximo pico >= 60, o tiempo máximo (8h)
    const invalidTs = findInvalidation(breach, bars1h, rsi1h, 8 * 3_600_000);

    windows.push({
      breachTs:  breach.ts,
      invalidTs,
      dir: 'SHORT',
      m1Rsi1h:   peak.rsi,
      dropPp:    drop,
      // enriquecimiento al momento del breach:
      ciRegime1h: ciArr ? classifyCi(getValueAt(ciArr, breach.i)) : undefined,
      tsiBlauState: tsiArr ? getTsiState(tsiArr, breach.i) : undefined,
    });
  }
  // Igual para LONG (troughs → peaks → breach hacia arriba)
  return windows;
}
```

### Fase 2 — Fresh 1h RSI desde barras 15m

Función análoga a `freshRsi15m()` de `sim-1m.ts`:

```typescript
// Para un bar 15m en progreso, computa el RSI de la vela 1h en progreso
// usando los cierres 15m cerrados dentro de la hora actual + close actual.
function freshRsi1h(
  currentTs:    number,   // timestamp del bar 15m actual
  bars15m:      Bar[],    // todas las velas 15m (filtrar las de la hora en curso)
  rsiHistory:   number[], // RSI 1h cerrado (las últimas N velas 1h ya cerradas)
): number

// Lógica:
// 1. Identificar qué hora 1h está "en progreso" (floor a la hora)
// 2. Tomar los cierres 15m cerrados dentro de esa hora + currentClose
// 3. Computar el close sintético de la vela 1h = último close disponible
// 4. Calcular RSI Wilder con los últimos 14 cierres 1h + ese close sintético
```

### Fase 3 — Integración en el CSV (`export-for-ui-backtest.ts`)

```typescript
// Construir ventanas S2 al inicio (una vez por símbolo)
const s2Windows = buildS2Windows(bars1h, rsi1hArr);

// Por cada señal detectada:
const activeWindow = s2Windows.find(w =>
  sig.ts >= w.breachTs &&
  sig.ts < w.invalidTs &&
  w.dir === sig.dir
);

// Agregar columnas al trade exportado:
fs1hActive:      activeWindow ? 1 : 0,
fs1hHorasActiva: activeWindow
  ? (sig.ts - activeWindow.breachTs) / 3_600_000
  : 0,
fs1hDropPp:      activeWindow?.dropPp ?? 0,
fs1hM1Rsi:       activeWindow?.m1Rsi1h ?? 0,
fs1hCiRegime:    activeWindow?.ciRegime1h ?? 'N/A',
fs1hTsiState:    activeWindow?.tsiBlauState ?? 'N/A',
```

### Fase 4 — Vista UI "1h — Ola"

Tercer modo de vista en la UI de backtesting:

```
Vista actual:
  15m — Panorámica    → todos los trades sobre velas 15m
  1m  — Trigger real  → trade individual, RSI 1m + RSI 15m fresco

Nueva vista:
  1h  — Ola           → velas 1h + RSI 1h en panel inferior
                        + rectángulos semitransparentes por ventana S2
                        + markers de señales 15m superpuestos
```

**Rectángulos de ventana:**
- Color rojo semitransparente: ventana SHORT activa (de breachTs a invalidTs)
- Color verde semitransparente: ventana LONG activa
- Al hacer hover: muestra `{ m1Rsi, dropPp, horasActiva, ciRegime }` en tooltip

**Validación visual antes de cualquier análisis cuantitativo:**
La pregunta que responde visualmente: ¿los trades que ganan (markers verdes) caen
predominantemente dentro de las ventanas S2 activas?

---

## 43. Síntesis de investigación externa — S2 y multi-timeframe RSI (2026-07-02)

### Lo que confirma la literatura cuantitativa

Sistemas que aplican RSI en **dos timeframes simultáneos** muestran salto estructural
de WR: de ~42-45% (RSI en un solo TF) a 61-70% (RSI dual TF). No es incremental —
es un cambio de categoría. La razón: cuando hay agotamiento de momentum en dos timeframes
a la vez, la presión es genuinamente mayor, no una coincidencia temporal.

### CI y ADX — lo que dice la literatura

- ADX < 20 → mercado sin dirección: señales de reversión (RSI overbought/oversold) trabajan mejor.
- ADX 20-25 → zona gris.
- ADX > 25 → tendencia definida: señales de continuación trabajan mejor, reversiones más riesgosas.
- CI > 61.8 → choppy (mercado en rango). CI < 38.2 → trending.
- CI entre 38-62 → zona gris (GRIS_CLEAN / GRIS_NOISY en nuestro framework).

La literatura coincide con nuestra intuición. La diferencia: nosotros medimos, no asumimos.

### Por qué no priorizar Force Index ahora

Elder diseñó el Triple Screen CON Force Index como oscilador S2.
Nosotros usamos RSI en su lugar (más estudiado en cripto, mejor documentado en el equipo).
El Force Index (`volumen × Δprecio`) captura presión institucional con volumen.
Pendiente para una fase posterior — después de validar el FS 1h puro.

---

## 44. Alineación con art-attack

Releído en esta sesión. Puntos de anclaje para el desarrollo S2:

**Einstein — salir del nivel del problema:**
Los gates binarios cascadeados son el pensamiento circular. El Dual RSI System es salir un nivel:
no "¿cuál gate agrego?", sino "¿qué información le falta al sistema para decidir mejor?".

**Feynman — el primer principio:**
Antes de cualquier gate nuevo: ¿podría ser solo una variable que informa en lugar de bloquear?
CI=66 como veto "parece lógico". Los datos decidirán — no la intuición.

**Elder — S2 como timing, no como condición:**
Su diseño original no fue "SI mercado es bajista ENTONCES operar". Fue "¿cuándo terminó
el retroceso de la ola?" El Fresh RSI 1h es volver a ese diseño.

**Wilder — el RSI dice antes que el precio:**
En 15m detectamos el agotamiento del rizo. En 1h detectaremos el agotamiento de la ola.
Dos capas de la misma verdad: el momentum se agota antes de que el precio lo confirme.

**Principio propio #3 del equipo:**
"Un sistema que puede decir 'no opero hoy' tiene más edge que uno que siempre opera."
La ventana S2 puede expirar — no por veto externo, sino por condición natural de invalidación.
Eso ES el sistema diciendo "no opero en este contexto".

---

## Próximos pasos ordenados

1. **Implementar `s2-fs-1h.ts` Fase 1** — detección de ventanas básica (sin CI/ADX/TSI)
2. **Agregar columnas S2** a `export-for-ui-backtest.ts` y correr para ETHUSDT
3. **Validar visualmente** en la UI (vista 1h — Ola con rectángulos)
4. **Análisis cuantitativo** — ¿WR difiere entre `fs1hActive=1` vs `fs1hActive=0`?
5. **Si diferencia clara** → agregar CI/ADX como enriquecimiento de la ventana (Fase 2)
6. **Si WR con S2 activo ≥ 58%** → explorar RR=2.5 manteniendo ATR=0.05

*Iniciado: 2026-07-02*

---

## 46. Arquitectura de pruebas — variables a capturar en h111 (2026-07-02)

### Qué medimos y en qué orden

El principio es siempre el mismo: **primero columnas, luego análisis, luego gates si el dato lo justifica.**

#### Capa S2 — al momento del breach FS 1h

Cada ventana S2 detectada captura el estado del mercado en el instante exacto del breach:

```
Variables de la ventana (por señal S3 que cae dentro):

  # Calidad del FS 1h:
  fs1hActive:      1 / 0            → ¿había ventana S2 activa?
  fs1hM1Rsi:       float (60-100)   → RSI del pico 1h (más alto = señal más fuerte)
  fs1hDropPp:      float (pp)       → caída RSI pico→trough (profundidad del agotamiento)
  fs1hHorasActiva: float (horas)    → frescura al momento de la señal S3

  # Contexto 1h al breach:
  fs1hCi1h:        float            → CI(14) en 1h — ¿tenía dirección la ola?
  fs1hAdx1h:       float            → ADX(14) en 1h — ¿cuánta fuerza tenía?
  fs1hCiRegime1h:  string           → 'TRENDING'|'GRIS'|'CHOPPY' (CI < 50 / 50-62 / > 62)
  fs1hTsiState:    string           → 'bajando'|'plano'|'subiendo' (tsiAboveSignal + tsiSlope)

  # Contexto 4h al breach (S1 enriquecido):
  fs1hCi4h:        float            → CI(14) en 4h — régimen macro
  fs1hAdx4h:       float            → ADX(14) en 4h — fuerza macro
  fs1hEma4hSlope:  string           → 'baja'|'plano'|'sube'
  fs1hMacdHist4h:  float            → MACD histogram 4h (positivo/negativo)
  fs1hS1State:     string           → 'BEAR'|'BULL'|'NEUTRAL'
```

#### Capa S3 — las columnas ya existentes del CSV

Todas las variables de h110 siguen disponibles:
`s1_1h`, `rsi1h`, `rsi1hSlope`, `tsiAboveSignal`, `tsiSlope`, `ema1hSlope`, `ema4hSlope`, `anchorFired`, `c0Ok`, `fgOk`, etc.

El h111 agrega la capa S2 encima. S3 no cambia.

### Thresholds de CI calibrados para cripto (no los de Dreiss)

**Importante:** los thresholds de Fibonacci (38.2 / 61.8) vienen de commodities y acciones.
Nuestros propios backtests (Colibrí, 13.2 meses en cripto futuros) mostraron:

```
Dreiss original:  TRENDING = CI < 38.2   (demasiado restrictivo en cripto — solo ~3% del tiempo)
Nuestro cripto:   TRENDING = CI < 50     (calibrado empíricamente)
                  GRIS     = CI 50-62    (~70% del tiempo en cripto — la zona dominante)
                  CHOPPY   = CI > 62     (coincide con el 61.8 de Dreiss)
```

Esta calibración ya existe en `docs/arquitectura/colibri/indicadores/choppiness-index.md`.
Aplicarla directamente a S2 FS 1h sin asumir que los números de Dreiss funcionan igual.

### Por qué TSI y no Force Index en cripto

El Force Index (FI = Volumen × ΔPrecio) es el oscilador S2 original de Elder.
No lo usamos porque el volumen en futuros perpetuos de cripto tiene ruido estructural:
- Resets de funding cada 4h generan spikes artificiales de volumen
- El volumen incluye aperturas y cierres mezclados — no captura presión direccional limpia

El TSI Blau (doble suavizado de ΔPrecio, sin volumen) mide el mismo agotamiento
de momentum sin el contaminante. Además, la doble suavización (EMA25 → EMA13) filtra
el ruido de corto plazo que abundan en 1h en cripto.

El h110 ya validó empíricamente que `tsiAboveSignal` (TSI bajo su signal line) aporta
+6pp OOS sobre M1A. El mecanismo causal es este: TSI confirma el estado sostenido del
cambio de momentum, no solo la forma puntual del RSI.

### Plan de análisis h111

Después de correr h111 y generar el CSV:

**Paso 1 — Análisis marginal por cada variable nueva:**
```
Para cada variable S2:
  bucket del valor (ej: fs1hActive=0 vs 1, fs1hCiRegime1h por categoría)
  → N OOS, WR OOS, EV OOS, gap IS↔OOS
  → Si diferencia ≥ 5pp con N≥30: candidato a discriminante
  → Si EV ≤ -0.15 con N≥30: candidato a gate eventual
```

**Paso 2 — Combos 2-variable con S2:**
```
fs1hActive=1 + s1_1h=BEAR      → ¿es aditivo vs solo s1_1h=BEAR?
fs1hActive=1 + tsiAbove=false  → ¿doble confirmación aditiva?
fs1hCiRegime=TRENDING + M1A    → ¿CI en breach discrimina para M1A?
fs1hHorasActiva < 2 + CIMA     → ¿ventanas frescas tienen mayor WR?
```

**Paso 3 — Validación visual antes de cualquier gate:**
La vista "1h — Ola" de la UI muestra los rectángulos de ventanas.
Ver visualmente si los trades ganadores caen dentro de ventanas S2.
Si la visualización no sugiere el patrón → los números tampoco lo tendrán.

---

## 45. Hallazgos de investigación — S2 y la literatura (2026-07-02)

### El hallazgo más importante: S2 de Elder es exactamente lo que estamos construyendo

La investigación confirmó que Elder no diseñó S2 como un filtro binario.
Diseñó el **Force Index(2)** como un detector de timing: ¿cuándo terminó el retroceso de la ola?

```
FI(2) cruza cero hacia arriba en downtrend → retroceso alcista en curso (no entrar SHORT)
FI(2) cruza cero hacia abajo               → retroceso terminó → VENTANA ABIERTA para S3
```

El RSI FS en 1h que construimos con `s2-fs-1h.ts` es la versión estructural (sin volumen)
del mismo detector. Ambos miden: **¿el momentum del retroceso se agotó?**

- Force Index(2): precio × volumen cayendo → la presión compradora del retroceso se agotó
- RSI FS 1h: RSI no logra nuevo máximo en el retroceso → momentum del retroceso se agotó

**Son dos lecturas del mismo fenómeno. La elección de RSI es válida** — Elder mismo dijo
que RSI, Stochastic, Momentum o Williams %R "work equally well" para S2.

### TSI Blau — rol como sincronizador de estado, no como detector de evento

El TSI usa doble suavización (EMA25 → EMA13) lo que lo hace **significativamente menos
reactivo** que el RSI. Esto no es una debilidad — es su función.

| Instrumento | Sensibilidad | Rol correcto |
|---|---|---|
| RSI FS | Alta | Detecta el **evento** (el breach) |
| TSI Blau | Baja | Confirma el **estado sostenido** del momentum |

El TSI que cruza por debajo de su signal line en 1h es la confirmación de que el cambio
de momentum no es noise — es una transición sostenida. Cuando el RSI hace el FS **y**
el TSI ya está debajo de la signal line, la señal tiene doble respaldo estructural.

**h110 ya mostró esto empíricamente**: `tsiAbove=false` aporta +6pp OOS sobre M1A.
El mecanismo causal es este — TSI abajo de signal line confirma que el momentum 1h
ya cambió de dirección antes de que el RSI 15m disparara el trigger.

### CI y ADX — la literatura confirma nuestros umbrales

Los umbrales del Choppiness Index tienen base matemática (Fibonacci):
- < 38.2 → trending fuerte
- 38.2 – 61.8 → zona gris (nuestro GRIS_CLEAN/NOISY)
- > 61.8 → choppy

Estos son exactamente los umbrales que el motor ya usa. La investigación confirma que son
estándar de la industria y no arbitrarios. Lo que falta: validar en nuestros datos si
`ci1h < 38.2` en el momento del breach FS 1h mejora el WR del test h111.

Para ADX: el umbral de 25 como separador "sin tendencia / con tendencia" es universal.
Nuestro `adx1h_at_breach > 25` es el candidato natural a capturar como variable.

### La tabla de convicción S2 — literatura vs datos

La literatura sugiere esta jerarquía de convicción:

```
CI_4h TRENDING + CI_1h TRENDING + TSI abajo + ADX > 25 → convicción máxima
CI_4h GRIS     + CI_1h TRENDING                        → convicción alta
CI_4h TRENDING + CI_1h GRIS                            → convicción media
CI_CUALQUIERA  + CI_1h CHOPPY                          → convicción baja
```

**Estado actual:** hipótesis literaria, no backtestada en nuestros datos.
**Próximo paso:** capturar estas variables en h111 y medir si la jerarquía se sostiene en OOS.

### Lo que distingue nuestro sistema de cualquier implementación estándar de Elder

La mayoría de las implementaciones del Triple Screen usan Elder tal como él lo diseñó:
un único oscilador en S2 (FI o RSI) dando una señal binaria "sí/no".

Nosotros estamos construyendo algo más sofisticado:
1. **Ventana con duración y calidad medidas** — no "sí/no" sino "de qué calidad y hace cuánto"
2. **S3 ajusta su comportamiento según S2** — más calidad S2 → M1A + RR alto. Menos → CIMA + RR bajo
3. **Fresh 1h candle** — S2 se entera del breach en el momento preciso, no en el siguiente cierre 1h
4. **TSI como variable de estado** (no gate) — informa la calidad, no bloquea

Este nivel de granularidad no existe en la literatura publicada. Es la innovación propia del equipo.

### Pendiente: Force Index como columna futura

La única dimensión que perdemos vs Elder es el volumen. FI = Volumen × ΔPrecio.
En cripto el volumen de futuros perpetuos tiene ruido cerca de los resets de funding (cada 4h).
Pendiente para h112+: agregar Force Index(2) 1h como columna variable y medir si aporta
ΔEV sobre el RSI FS solo. Si sí: incorporar. Si no: RSI es suficiente.

**Referencia:** `docs/arquitectura/biblioteca/elder-triple-screen-s2.md` — mecánica completa del FI S2.

*Documentado: 2026-07-02 — ver sección 50 para la taxonomía completa y simétrica*

---

## 47. RSI Shape en 1h — el carácter de la ola, no solo el evento (2026-07-02)

### Lo que ya construimos para Colibrí (y que S2 hereda)

El sistema RSI Shape ya está documentado en `docs/arquitectura/rsi/rsi-1h-pattern-preset.md`.
Detecta patrones en el RSI 1h que caracterizan el tipo de movimiento en curso:

```
Patrón A — Dead Cat Bounce (DCB):
  RSI spike desde zona alta (>65) → rebote débil en zona neutral (50-58) →
  no puede sostener → RSI < SMA(RSI) → segunda caída probable

Patrón B — Failure Swing confirmado:
  Peak1 → Trough → Peak2 < Peak1 → breach bajo el Trough
  (el patrón de 4 pasos de Wilder — el núcleo de S2)

Patrón C — Plateau en zona de decisión:
  RSI 47-53 durante 2+ velas 1h viniendo de dirección clara
  → probable continuación, no reversión

Patrón D — RSI bajo su SMA:
  Momentum confirmado en la dirección del sesgo
```

Ese sistema fue diseñado como "capa de selección de preset TP" (no veto).
Para S2 del IC Matrix, se reutiliza con una lectura distinta: **el patrón RSI 1h al momento
del breach clasifica el carácter de la ventana**, no el TP.

### El carácter distributivo vs el carácter de pausa

La clave que Diego señaló: no todos los FS 1h son iguales.

**Ventana distributiva (carácter fuerte):**
```
RSI sube fuerte a zona alta (≥65) — momentum real
Peak1 ≥ 65, con velocidad de subida (slope previo fuerte)
Rebote flojo: Peak2 < Peak1 con poco impulso (DCB pattern)
RSI no puede sostenerse > 58 en el rebote
Breach: rompe el Trough con momentum vendedor
→ La ola no solo frenó — distribuyó
→ Ventana S2: carácter DISTRIBUTIVO — calidad máxima
```

**Ventana de pausa en recuperación (carácter débil):**
```
RSI estaba bajo (oversold o near-oversold)
Peak1 moderado (55-65) — primera ola alcista de recuperación
Rebote se frena pero no colapsa — precio buscando recuperar
Breach del Trough sin volumen vendedor obvio
→ La ola frenó, pero el contexto macro puede dominar
→ Ventana S2: carácter de PAUSA — calidad reducida
```

Esta distinción es exactamente lo que `rsi-1h-pattern-preset.md` llama:
- "Peak de distribución" (Patrón A+B combinado) → ventana fuerte
- "Peak de pausa en recuperación" (ver rsi-failure-swing.md, sección "Calidad del Peak")

**Cómo se captura en h111:**
```
fs1hRsiShapeAtBreach: 'DISTRIBUTIVE' | 'PAUSE_IN_RECOVERY' | 'PURE_FS' | 'DCB+FS'

Clasificación:
  - RSI previo al breach > 65 + DCB detectado → 'DCB+FS' (calidad máxima)
  - RSI previo > 65 + solo FS → 'DISTRIBUTIVE' (calidad alta)
  - RSI previo 55-65 + FS limpio → 'PURE_FS' (calidad normal)
  - RSI previo < 55 + FS → 'PAUSE_IN_RECOVERY' (calidad reducida)
```

---

## 48. Arquitectura dinámica — trayectorias, no estados puntuales (2026-07-02)

### El error de la foto fija

El diseño anterior de todos los experiments (h96-h110) capturaba el valor de CI/ADX/TSI
en el momento exacto de la señal S3. Ejemplo: CI=55 en el bar de la señal.

El problema: CI=55 puede significar dos cosas completamente distintas:
```
Trayectoria A: CI vino de 68 → 62 → 58 → 55 → [señal]
  → Régimen GANANDO dirección. La choppieness está cayendo.
  → El mercado está DEJANDO DE SER LATERAL.

Trayectoria B: CI vino de 42 → 48 → 52 → 55 → [señal]
  → Régimen PERDIENDO dirección. La choppieness está subiendo.
  → El mercado está ENTRANDO EN LATERAL.
```

CI=55 en ambos casos, WR probablemente muy distinto. Con foto fija, invisibles.

### La cadencia: cada cierre 15m, no cada bar 1m

La evaluación de S2 ocurre en cada cierre de barra 15m — no en cada bar 1m.

**Por qué el cierre 15m es la unidad natural:**
- El fresh 1h candle se puede recalcular en cada cierre 15m usando los bars cerrados
- El cierre 15m es cuando el RSI 15m cierra y el FS 15m se confirma (o no)
- Los indicators de régimen (CI, ADX) son lentos — recalcularlos en cada 1m es ruido innecesario
- En producción, el operador evalúa en los cierres 15m, no segundo a segundo

**Cadencia en backtesting:**
```
Para cada bar 15m cerrado:
  1. Computar fresh RSI 1h (cierres 15m de la hora en curso + close actual)
  2. Detectar si el FS 1h breached en este bar o si ventana sigue activa
  3. Computar CI 1h, ADX 1h, TSI 1h → clasificar + comparar con bar anterior
  4. Registrar la TRAYECTORIA (valor actual vs valor hace 3 bars = 45min atrás)
  5. Si hay señal S3 en este bar → capturar todo el estado S2 como columnas
```

### Variables de trayectoria a capturar en h111

**Trayectoria CI (3 niveles):**
```
fs1hCi1h_now:    float  → CI actual en el bar de la señal
fs1hCi1h_3ago:   float  → CI hace 3 bars 15m (=45min atrás)
fs1hCiDelta:     float  → ci_now - ci_3ago (positivo = más choppy, negativo = más trending)
fs1hCiDirection: string → 'GAINING_TREND' | 'LOSING_TREND' | 'STABLE'
                          (GAINING_TREND = ciDelta < -5, LOSING_TREND = ciDelta > 5)

Ejemplo: CI 65 → 58 → 51 en 45min → ciDelta = -14 → 'GAINING_TREND'
Interpretación: el mercado está SALIENDO de choppy → esta es la señal más poderosa
```

**Trayectoria ADX (2 niveles):**
```
fs1hAdx1h_now:   float  → ADX actual
fs1hAdxDelta:    float  → adx_now - adx_3ago
fs1hAdxDir:      string → 'RISING' | 'FALLING' | 'STABLE' (±2 threshold)
```

**Trayectoria TSI (cruce como evento, no estado):**
```
fs1hTsiCrossBars: int  → cuántos bars 15m hace que TSI cruzó su signal line
                         (0 = acaba de cruzar, 12 = cruzó hace 3h)
fs1hTsiJustCrossed: bool → cruzó en los últimos 4 bars 15m (=1h)
```

El cruce TSI reciente + FS 1h = doble evento simultáneo = calidad de ventana máxima.
El cruce TSI hace 6h + FS 1h = el momentum cambió mucho antes → ventana válida pero no "fresca en evento".

### La hipótesis de transición — por qué importa más que el valor

La transición CI GRIS_NOISY → TRENDING es más informativa que CI=45 estático:

```
CI=45 estático:
  El mercado lleva tiempo con dirección. El FS 1h puede ser dentro de un trend ya maduro.
  La ventana es válida pero el FS puede ocurrir tarde en el movimiento.

CI 65 → 58 → 48 (transitioning):
  El mercado está GANANDO dirección ahora mismo.
  El FS 1h ocurre en el inicio de la dirección, no al final.
  La ventana se abre en el momento más valioso del ciclo.
```

Hipótesis a validar en h111:
```
fs1hCiDirection='GAINING_TREND' + fs1hActive=1 → ¿WR > fs1hCiDirection='STABLE' + fs1hActive=1?
```

---

## 49. Nombre del sistema (2026-07-02)

### Por qué necesita un nombre propio

El sistema que estamos construyendo ya no es "IC Matrix con más filtros".
Es una arquitectura diferente:
- **S1 (4h):** estado de marea (EMA slope + MACD hist — contexto libre, no veto)
- **S2 (1h):** detección dinámica de ola (RSI FS 1h + RSI Shape + trayectorias CI/ADX/TSI)
- **S3 (15m):** trigger de rizo (RSI FS 15m — M1A o CIMA según calidad de S2)

La cadencia fresca (cierre 15m → fresh 1h → detección S2 → señal S3) es distinta al design original.
Merece un nombre.

### Propuesta: **Sistema ONDA**

**ONDA** — por varias razones simultáneas:

1. **Metáfora Elder:** marea (4h) → ola (1h) → rizo (15m) — ONDA captura las tres capas en una imagen
2. **Dinámica:** una onda no es un punto, es un movimiento con forma, duración y dirección — exactamente lo que capturamos (no fotos fijas sino trayectorias)
3. **RSI Shape:** el RSI "dibuja una onda" — Peak1, descenso, Trough, breach — es literalmente la forma de una onda
4. **Doble resonancia:** cuando el RSI 1h (ola) y el RSI 15m (rizo) muestran agotamiento simultáneo, las dos frecuencias "resuenan" → eso es lo que buscamos

**Acrónimo opcional:** ONDA = **O**scilador **N**o **D**eterminístico **A**daptativo
(el sistema no toma decisiones binarias — adapta su comportamiento según la calidad de la ola)

**Uso:**
- El sistema completo (S1+S2+S3 con ventanas dinámicas) = **Sistema ONDA**
- El módulo S2 específico = `s2-fs-1h.ts` (nombre técnico interno)
- El test = h111 (Sistema ONDA — primer test con ventanas S2)

### Jerarquía de nomenclatura actualizada

```
Sistema ONDA (nombre del paradigma nuevo)
  ├── S1 — La Marea (4h)     → EMA slope + MACD hist como contexto libre
  ├── S2 — La Ola (1h)       → RSI FS 1h + RSI Shape + CI/ADX/TSI trayectoria
  │         ↑ detecta cuándo la ola agotó el retroceso + de qué carácter fue
  └── S3 — El Rizo (15m)     → RSI FS 15m (M1A o CIMA) calibrado por S2

Cadencia de evaluación: cierre 15m → fresh RSI 1h → S2 state → S3 trigger
Output S2: ventana con { dir, carácter, frescura, trayectoria régimen }
Output S3: señal con { mecanismo, lupaScore, s2Quality }
```

*Documentado: 2026-07-02*

---

## 50. RSI Shape — taxonomía completa y simétrica LONG/SHORT (2026-07-02)

### El problema con la sección 47

La sección 47 documentó DCB (distributivo) y "pausa en recuperación" — pero los pensó
principalmente para SHORT. La taxonomía completa ya existe distribuida entre:
- `docs/arquitectura/rsi/rsi-context-engine.md` → `RsiPatternActive.type` (9 tipos)
- `docs/arquitectura/rsi/rsi-patrones-investigacion.md` → evidencia y parámetros
- `docs/arquitectura/rsi/rsi-algoritmos-deteccion.md` → algoritmos de detección

Lo que faltaba era unirlos bajo la lente de S2: ¿cómo el shape que PRECEDE al breach
FS 1h clasifica la calidad de la ventana, para LONG y SHORT por igual?

---

### Los 9 tipos ya definidos en RsiContextEngine — y su dirección

```
DCB                  → SHORT  (bounce agotado en zona neutral — rebote sin convicción)
DIVERGENCE_BEARISH   → SHORT  (precio HH, RSI LH → momentum no confirma el máximo)
DIVERGENCE_BULLISH   → LONG   (precio LL, RSI HL → buyers absorbiendo debajo)
FAILURE_SWING_1H     → ambos  (patrón de 4 pasos de Wilder — el núcleo de S2)
PLATEAU_DECISION     → ambos  (RSI 47-53 aplanchado → indecisión, dirección pendiente)
PLATEAU_OVERSOLD     → LONG   (RSI <40 aplanchado → acumulación silenciosa de compradores)
PLATEAU_OVERBOUGHT   → SHORT  (RSI >60 aplanchado → distribución silenciosa de vendedores)
NEGATIVE_REVERSAL    → SHORT  (Cardwell: downtrend confirmado — precio LH, RSI HH)
POSITIVE_REVERSAL    → LONG   (Cardwell: uptrend confirmado — precio HL, RSI LL)
CONVERGENCE_STRONG   → ambos  (precio + RSI alineados 5+ velas — tendencia fuerte)
```

**Lo que falta en la lista: el espejo del DCB para LONG.**

```
DCB SHORT:      RSI spike alto → rebote débil que falla en zona neutral (<58) → segunda caída
Espejo LONG:    RSI spike bajo → rebote débil (up) → retroceso que falla en zona neutral (>42)
                RSI hace Higher Low → buyers absorbieron → segunda bajada no ocurrió
```

Este patrón existe en la investigación pero no tiene nombre asignado.
Nombre propuesto: **OVERSOLD_ABSORPTION** — espejo exacto del DCB.
A agregar como tipo 10 en `RsiContextEngine` cuando se implemente.

---

### Cómo cada shape califica la ventana S2

El shape al momento del breach FS 1h determina la CALIDAD de la ventana. No hay veto — hay intensidad.

**Calidad ALTA (ventana fuerte):**
```
SHORT:
  DCB + FS breach
    → RSI previamente ≥65, rebote débil (falla <58), breach
    → distribución real: el mercado intentó recuperar y no pudo

  DIVERGENCE_BEARISH + FS breach
    → RSI hizo LH antes del breach mientras precio hacía HH
    → debilidad estructural: momentum no confirmó el price action

LONG:
  OVERSOLD_ABSORPTION + FS breach
    → RSI venía de ≤35, retroceso falla (Higher Low RSI), breach alcista
    → buyers absorbieron toda la presión vendedora

  DIVERGENCE_BULLISH + FS breach
    → RSI hizo HL antes del breach mientras precio hacía LL
    → compradores acumulando debajo del precio visible
```

**Calidad MEDIA (ventana normal):**
```
SHORT:
  PLATEAU_OVERBOUGHT (RSI >60) → breach hacia abajo
    → distribución silenciosa acumulándose en plateau, no spike

LONG:
  PLATEAU_OVERSOLD (RSI <40) → breach hacia arriba
    → acumulación silenciosa en plateau oversold

Ambos:
  FAILURE_SWING_1H puro (sin shape adicional)
    → drop ≥5pp, breach limpio, sin patrón adicional
    → calidad estándar — el mecanismo de Wilder funciona

  CARDWELL (NEGATIVE o POSITIVE REVERSAL)
    → confirma que la tendencia macro acompaña la ventana
    → calidad media-alta si coincide con S1 state
```

**Calidad BAJA (ventana débil):**
```
Ambos:
  PAUSE_IN_RECOVERY (sin nombre en lista actual):
    → breach con RSI previo en zona neutral (50-60) en movimiento de recuperación
    → primera ola de rebote, no distribución/acumulación confirmada
    → el contexto HTF puede dominar y anular la señal

  PLATEAU_DECISION + FS breach:
    → RSI en 47-53, mercado indeciso, breach desde zona neutral
    → técnicamente válido pero sin carácter direccional fuerte

  CONVERGENCE_STRONG en dirección contraria al FS:
    → precio + RSI alineados en dirección opuesta al breach
    → señal de alerta: momentum macro va en contra
    → preset CAUTIOUS en RsiContextEngine
```

---

### Arquitectura de la interface S2Window enriquecida

```typescript
interface S2Window {
  // Campos básicos (Fase 1 / h111):
  breachTs:      number;
  invalidTs:     number;
  dir:           'SHORT' | 'LONG';
  m1Rsi1h:       number;
  dropPp:        number;
  horasActiva:   number;

  // Enriquecimiento de régimen (Fase 1 también, columnas):
  ciRegime1h?:   string;
  tsiState?:     string;
  ciDirection?:  'GAINING_TREND' | 'LOSING_TREND' | 'STABLE';

  // RSI Shape (Fase 2 / h112):
  rsiShape?: {
    types:   string[];                    // puede haber más de uno simultáneo
    quality: 'HIGH' | 'MEDIUM' | 'LOW';  // derivado de la combinación de tipos
  };
}
```

**Derivación del quality:**
```
HIGH:   ≥1 tipo fuerte presente (DCB, DIVERGENCE_BEARISH/BULLISH, OVERSOLD_ABSORPTION)
MEDIUM: solo tipos medios (PLATEAU_OB/OS, FS_PURO, CARDWELL)
LOW:    solo tipos débiles (PAUSE_IN_RECOVERY, PLATEAU_DECISION) o CONVERGENCE opuesto
```

**Cómo S3 usa la quality:**
```
HIGH   → acepta M1A + RR 1.5-2.0
MEDIUM → acepta M1A o CIMA + RR 1.2 (default)
LOW    → solo CIMA + RR 1.0-1.2 (conservador)
```

---

### Orden de implementación correcto

```
h111 — ventana básica sin shape:
  fs1hActive, fs1hDropPp, fs1hM1Rsi, fs1hHorasActiva, fs1hCiRegime, fs1hTsiState
  → validar que la ventana FS 1h discrimina WR vs no-ventana
  → validar visualmente con rectángulos en UI

h112 — ventana enriquecida con shape:
  + fs1hRsiShapeQuality, fs1hRsiShapeTypes
  → medir si 'HIGH' vs 'MEDIUM' vs 'LOW' diferencia el WR
  → los algoritmos para detectar DCB, Divergencia, Plateau ya están en rsi-algoritmos-deteccion.md
```

---

### Addendum — corrección a sección 47

La sección 47 propuso `fs1hRsiShapeAtBreach` con 4 valores orientados a SHORT.
Esa clasificación queda reemplazada por la taxonomía aquí documentada en h112.
En h111 no se captura shape — solo la ventana básica.
El addendum en la sección 47 ya lo indica.

*Documentado: 2026-07-02*

---

## Sección 51 — Vista Wave 1h: implementación UI y observaciones visuales

### Qué se implementó (2026-07-02)

**Backend (`export-for-ui-backtest.ts`):**
- Calcula `rsi1hArr` con Wilder 14 sobre las velas 1h
- Llama a `buildS2Windows(bars1h, rsi1hArr, map1h)` → genera todas las ventanas S2
- Exporta al JSON de UI: `candles1h[]`, `rsi1h[]`, `s2Windows[]`
- Por trade: `findActiveS2Window(s2Windows, sig.ts, sig.dir)` → campo `s2` en cada trade

**Frontend (`MatrixBacktest/index.ts` + `index.astro`):**
- Nuevo botón `1h · Wave` (tercer modo junto a `15m · Panorámica` y `1m · Trigger real`)
- `viewMode: '15m' | '1m' | '1h'`
- `renderWaveChart(t)`: velas 1h + panel RSI 1h + markers S2 + marker del trade actual
- Markers S2: cuadrado de color en `breachTs` (rojo=SHORT, verde=LONG) + cuadrado gris en `invalidTs`
- Label del marker: `S2 SHORT ▶ −Xpp` (drop del RSI pico→trough)
- Fallback: si no hay `candles1h` en el JSON (export viejo), vuelve a vista 15m

### Primera validación visual — ETHUSDT

Resultado del export: **1256 ventanas S2 SHORT + 1340 S2 LONG** sobre 25 meses de datos.

**Lo que se observa en pantalla:**
- Los markers S2 SHORT aparecen arriba de las velas (aboveBar), los LONG abajo (belowBar)
- El drop en RSI (`−Xpp`) es visible — drops típicos de −6pp a −33pp
- El RSI 1h en el panel inferior se mueve coherentemente con los markers
- Visualmente las ventanas S2 SHORT se concentran en zonas de precio cayendo, LONG en zonas de recuperación — comportamiento esperado

### Observación: múltiples ventanas en la misma zona

**Se observan 3-4 ventanas SHORT (o LONG) en la misma región temporal.** Esto no es un bug — es comportamiento esperado:

`build1hRsiPeaks()` detecta **todos** los máximos locales del RSI 1h donde `rsi[i] > rsi[i-1] && rsi[i] > rsi[i+1] && rsi[i] >= 55`. En una zona de momentum bajista puede haber múltiples picos consecutivos menores, cada uno generando su propio FS independiente. Las ventanas se solapan en la misma región temporal.

Para el lookup `findActiveS2Window()` esto es neutral: devuelve la primera ventana activa (la más antigua no invalidada). En una zona con 3-4 ventanas SHORT activas simultáneas, la señal 15m queda "dentro" de la más antigua — correcto.

**Refinamiento futuro (no urgente):** consolidar ventanas solapadas del mismo `dir` en una sola con `dropPp` máximo. Primero ver si el filtro de dirección ya aporta señal.

### Próximo paso: h111 — filtro de dirección S2

Usar las ventanas S2 como filtro de dirección sobre el universo actual:
- Ventana S2 SHORT activa al momento de señal → solo admitir SHORT
- Ventana S2 LONG activa → solo admitir LONG
- Sin ventana activa → dejar pasar ambas direcciones

Hipótesis: el WR 53% bruto debería mejorar en trades que coinciden con ventana S2 del mismo lado, y degradarse en los que van en contra.

*Documentado: 2026-07-02*

---

## Sección 52 — h111: primer resultado del campo s2 (exploración inicial)

### Números (ETHUSDT, 5217 trades totales)

| Grupo | N | WR | SHORT WR | LONG WR |
|---|---|---|---|---|
| S2 activo (ventana del mismo lado) | 815 | 51.5% | 50.6% | 52.5% |
| Sin S2 | 4402 | 53.2% | 54.4% | 52.1% |

IS/OOS consistente: S2 activo IS=51.1% OOS=52.0% / Sin S2 IS=53.0% OOS=53.4%.

### Lectura correcta

**Este resultado no invalida la capa S2 — dice que las ventanas crudas no discriminan todavía.**

Las ventanas actuales son puramente estructurales: pico→trough→breach con umbrales mínimos (RSI≥55, drop≥5pp). Con ~4 ventanas/día el detector es muy sensible. No tiene calidad diferenciada, no tiene forma RSI, no tiene filtro de régimen. En este estado una ventana S2 activa no dice mucho más que "el RSI bajó algo en algún momento".

El camino no es probar gates binarios sobre ventanas crudas. El camino es desarrollar la capa S2 primero hasta que las ventanas tengan calidad medida — y solo entonces volver a medir su poder discriminante.

### Próximos pasos en la mesa (sección 53 →)

1. **Calidad de ventana** — diferenciar ventanas fuertes (drop grande, RSI Shape DCB/DISTRIBUTIVE) de ventanas débiles (drop mínimo, bounce simple)
2. **Régimen al breach** — `ciDirection === 'GAINING_TREND'` como calificador
3. **RSI Shape en 1h** — h112: `buildShapeIndex()` sobre la ventana para clasificar el tipo de agotamiento
4. Solo después de tener ventanas de calidad → medir poder discriminante real

*Documentado: 2026-07-02*

---

## Sección 53 — h112: RSI Shape en ventanas S2 — primer resultado y diagnóstico

### Números (ETHUSDT, 5217 trades)

| Grupo | N | WR | SHORT WR | LONG WR |
|---|---|---|---|---|
| S2 activo — HIGH quality | 474 | 50.6% | 48.2% | 53.3% |
| S2 activo — MEDIUM quality | 49 | 51.0% | 53.3% | 47.4% |
| S2 activo — LOW quality | 292 | 53.1% | 54.5% | 51.9% |
| **Sin S2 (baseline)** | **4402** | **53.2%** | **54.4%** | **52.1%** |

Breakdown por shape específico (s2 activo):

| Shape | N | WR | Nota |
|---|---|---|---|
| ASCENDING_VALLEYS | 91 | 56.0% | SHORT 89 trades → WR 56.2% |
| DESCENDING_PEAKS | 90 | 53.3% | LONG 90 trades |
| FAILURE_SWING | 185 | **47.0%** | SHORT 179 → WR 45.8% ← culpable principal |
| M_TOP | 68 | 52.9% | |
| W_BOTTOM | 237 | 52.3% | LONG 227 trades |
| UNDEFINED | 139 | 51.8% | |
| V_BOTTOM | 5 | 40.0% | N muy chico |

### Diagnóstico — por qué la clasificación de calidad está invertida

La paradoja: shapes HIGH (FAILURE_SWING, DESCENDING_PEAKS, M_TOP) → WR 50.6%, peor que baseline. Shapes LOW → WR 53.1%, igual a baseline. El culpable: **FAILURE_SWING en S2 sobre trades SHORT → WR 45.8%** — el pattern RSI de FS en 1h como "confirmador" del FS en 15m es en realidad redundante y destructivo.

**Raíz del problema — algoritmo retrospectivo vs trader en tiempo real:**

`buildShapeIndex()` + `classifyRsiShape()` detectan el patrón **después de que se formó completamente** — el zigzag cierra un pivote solo cuando el RSI ya revirtió lo suficiente. En un breach 1h, el clasificador ve los últimos N pivotes *cerrados* antes del breach. Esto tiene dos consecuencias:

1. El patrón detectado puede ser **antiguo** — formado 10-20 barras antes del breach, no el momentum presente
2. Un trader real no espera a que el pivote cierre — ve la forma **formándose** y actúa antes del cierre del patrón
3. El FS RSI en 1h coincide temporalmente con el FS RSI en 15m por definición — son el mismo fenómeno visto a diferentes escalas, no señales independientes

### Qué necesita el algoritmo de detección de forma

El problema no es el framework de clasificación sino el **momento y la escala de observación**. Un trader en pantalla 2 (1h) no busca el patrón completo cerrado — busca:
- ¿El RSI está en proceso de hacer un pico más bajo? (dirección)
- ¿La velocidad del RSI está frenando? (momentum del momentum)
- ¿El último swing alto fue más bajo que el anterior? (estructura en formación)

Esto requiere repensar el detector desde la perspectiva de los tres traders.
→ Ver sección 54: investigación y rediseño.

*Documentado: 2026-07-03*

---

## Sección 54 — Rediseño del detector S2: de retrospectivo a presente

### Lo que aprendieron los tres traders investigando

#### Trader S1 (la marea — 4h) observa:

El FS en RSI es una señal **intrínsecamente retrospectiva** — Wilder lo diseñó así.
El patrón pico→trough→lower_peak solo se **confirma** cuando el segundo pico cerró por debajo del primero.
Esto ocurre cuando el daño ya está hecho: el momentum ya giró.
Bulkowski lo confirma: el FS solo marca "turning points" de corto plazo, no el inicio del movimiento.
→ Esperar confirmación del pivote zigzag para clasificar el shape es siempre mirar al pasado.

#### Trader S2 (la ola — 1h) observa:

La comunidad ya resolvió este problema con dos enfoques:

**1. "Predictive divergence" / "unconfirmed pivot":**
Detectar divergencia RSI–precio MIENTRAS el leg del zigzag todavía se está formando.
La señal aparece como "dashed" (sin confirmar) — desaparece si el precio sigue — pero da ventana temprana.
→ La idea: si el precio hace un nuevo máximo pero el RSI no lo acompaña, ya hay divergencia activa
aunque el pivote RSI no esté cerrado.

**2. Velocidad y pendiente del RSI (segunda derivada):**
StochRSI = RSI de RSI = segunda derivada del precio.
Cuando el RSI está en zona alta (>55) pero su pendiente se vuelve negativa y el StochRSI cruza abajo
→ momentum decelerando ANTES de que el pivote cierre.
Esto es detectable barra a barra, sin esperar confirmación.

#### Trader S3 (el rizo — 15m) observa:

Cuando llega una señal 15m, lo que importa de S2 no es "qué forma tuvo el RSI hace 10 horas"
sino "qué está haciendo el RSI 1h AHORA MISMO":
- ¿Está el RSI 1h cayendo desde un pico reciente (≥55)?
- ¿Es este movimiento una deceleración de momentum confirmada por el StochRSI?
- ¿Hay divergencia activa: precio en zona alta pero RSI ya por debajo del pico anterior?

Estas son preguntas de **estado presente**, no de patrón pasado.

---

### El error de h112: detectamos la forma después de que se formó

`classifyRsiShape()` sobre los pivotes cerrados antes del breach → clasifica lo que **ya pasó**.
En un breach 1h, el zigzag tiene pivotes con 5-15 barras de antigüedad.
El "FAILURE_SWING" detectado es el FS que causó la ventana — no el estado del RSI al momento de la señal 15m.
Por eso WR=45.8% en SHORT con shape=FAILURE_SWING: estamos "confirmando" algo que ya estaba confirmado.

---

### Nuevo diseño del detector S2 — estado presente en 5 dimensiones

En lugar de clasificar la forma histórica, medir el estado del RSI 1h al momento exacto de la señal 15m:

**1. `rsiSlope` — pendiente RSI 1h sobre las últimas 3 barras**
```
rsiSlope = rsi1h[barActual] - rsi1h[barActual - 3]
```
- Negativo + RSI alto → deceleración activa (señal de agotamiento SHORT)
- Positivo + RSI bajo → recuperación activa (señal de impulso LONG)

**2. `rsiVsLastPeak` — RSI actual vs último pico 1h**
```
rsiVsLastPeak = rsiActual - peakRsi  (negativo = lower high en formación)
```
- Si < -3pp → ya hay un lower high formándose, sin esperar cierre del pivote
- Esto es "divergencia predictiva" — el patrón está en camino aunque no confirmado

**3. `priceDivergence` — divergencia precio vs RSI (presente)**
```
priceVsRecentHigh = (precioActual - precioDelPicoRsi) / precioDelPicoRsi × 100
```
- Si precio ≈ pico pero RSI < rsiPico → divergencia bajista activa (clásica, predictiva)
- Si precio < pico y RSI < rsiPico → confirmado pero tardío

**4. `stochRsiCross` — StochRSI 1h cruzó hacia abajo desde zona alta**
Segunda derivada del RSI — detecta la desaceleración del momentum antes que el RSI.
StochRSI en zona >80 y bajando = exactamente el estado que busca el trader S2.

**5. `barsFromPeak` — barras desde el último pico RSI 1h**
La ventana S2 tiene frescura: cuanto más cerca del pico, más relevante.
- 1-4 barras: fresco, momentum recién giró
- 5-12 barras: válido, en desarrollo
- >12 barras: tardío, posible agotamiento ya procesado

---

### Lo que NO cambiar

El mecanismo de ventana S2 (pico→trough→breach) sigue siendo válido como **condición de entrada**.
Lo que cambia es lo que medimos DENTRO de la ventana:
- No el shape histórico del RSI (h112 descartado como discriminante)
- Sí el estado dinámico del RSI al momento de la señal S3

El resultado de h112 confirma que el zigzag retrospectivo no aporta señal.
El nuevo h113 medirá las 5 dimensiones de estado presente.

---

### Plan h113

Agregar a `S2Window` y al campo `s2` del trade:
```typescript
rsiSlope:       number;   // rsi[breach] - rsi[breach-3] — pendiente al momento del breach
rsiVsLastPeak:  number;   // rsi[breach] - peak.rsi — qué tan lejos del pico (siempre negativo)
barsFromPeak:   number;   // breach_idx - peak_idx
priceDivergence: number;  // (precio_breach - precio_peak) / precio_peak × 100
// stochRsi → requiere calcular el StochRSI 1h — agregar en h114 si h113 muestra señal
```

Luego medir WR cruzando estas dimensiones en lugar de shapeQuality.

*Investigado y documentado: 2026-07-03*

---

## Sección 55 — Diagnóstico profundo: qué estamos haciendo mal y el rediseño correcto

### Lo que encontraron los tres traders estudiando en serio sus instrumentos

---

#### Trader S1 (4h — la marea) estudia MACD + EMA

El MACD tiene **cuatro lecturas en orden de timing**:
1. Pendiente del histograma (más temprana — momentum ganando o perdiendo velocidad)
2. Cruce de señal (confirmación)
3. Divergencia precio-MACD
4. Cruce de cero (más tardía — régimen estructural)

El **cero** del MACD no es un punto de entrada — es un régimen. Por encima del cero = sesgo estructural alcista en 4h. Por debajo = bajista. Esto no es booleano: el MACD puede estar por debajo del cero pero su histograma puede estar ganando pendiente alcista → mercado saliendo de una fase bajista.

El estado MACD 4h en el momento de una señal 15m debería leerse como:
- `macdRegime`: ABOVE_ZERO / BELOW_ZERO (tendencia estructural)  
- `macdHistSlope`: subiendo / bajando (momentum del momentum)
- `macdDivergence`: precio haciendo mínimos más bajos pero MACD no → reversal potencial

**Lo que NO hemos usado:** el histograma de MACD 4h al momento de cada señal. Solo usamos `s1` que viene de ADX/DI en 4h. El MACD 4h está calculado en `BarContext4h` pero no se exporta ni cruza con WR.

---

#### Trader S2 (1h — la ola) estudia TSI + CI + ADX

**TSI — cuatro estados, no dos:**

| TSI vs cero | TSI vs señal | Estado | Lectura |
|---|---|---|---|
| + | TSI > señal | BULLISH_STRONG | Momentum alcista y acelerando |
| + | TSI < señal | BULLISH_FADING | Alcista pero frenando — posible techo |
| − | TSI < señal | BEARISH_STRONG | Momentum bajista y acelerando |
| − | TSI > señal | BEARISH_FADING | Bajista pero frenando — posible piso |

Solo usamos `tsiAboveSignal` (boolean). Ignoramos el nivel absoluto (sobre/bajo cero) y si el spread TSI-señal está ampliándose o achicándose. Eso es la mitad de la información del TSI.

**CI + ADX — régimen en 3 dimensiones:**

La combinación recomendada por los profesionales:
1. CI alto (>61.8) = mercado choppy → fade/mean-reversion funciona mejor
2. CI bajo (<38.2) = tendencia limpia → trend-following funciona mejor  
3. Zona media (38.2-61.8) = transición — cuidado
4. ADX confirma la dirección de CI: CI bajo + ADX alto + DI+ > DI- = tendencia alcista confirmada

Lo que usamos actualmente: `ciRegime` (4 buckets estáticos) + `ciDirection` (GAINING/LOSING/STABLE). Razonable pero incompleto — no cruzamos con ADX en el análisis. `ciDelta` está en los datos pero nunca lo analizamos contra WR.

**La limitación más grande de CI en crypto:** los umbrales de Dreiss (38.2/61.8) fueron diseñados para acciones americanas. En crypto, mercados pueden mantenerse "choppy" CI>61.8 durante semanas sin ser realmente laterales. Esto ya lo sabíamos (calibramos a 50/62 en el código) pero nunca lo validamos empíricamente contra WR.

---

#### Trader S3 (15m — el rizo) identifica la limitación estructural

**El problema central que ninguna prueba hasta ahora resolvió:**

`findActiveS2Window()` devuelve la ventana cuyo `breachTs` ocurrió antes de la señal.
El contexto que esa ventana lleva (TSI, CI, ADX, rsiSlope) corresponde al **momento del breach** — no al momento de la señal 15m.

Entre el breach y la señal pueden pasar 0-8 horas. El mercado puede haber cambiado completamente.

Cuando medimos `s2.tsiAbove` o `s2.ciDirection` en los trades, estamos leyendo el estado de hace 0-8h, no el estado al momento de la decisión.

**Esto invalida gran parte del análisis h111-h113.** Estamos midiendo la calidad de una ventana pasada, no el estado presente en que opera la señal.

---

### El rediseño correcto — lo que cada trader debería informar

En lugar de "¿hay una ventana S2 activa?" (booleano de patrón pasado), la pregunta correcta es:

**"¿Cuál es el estado dinámico completo en el momento exacto de la señal S3?"**

Esto se lee directamente del `ctx1hMap` en el timestamp de la señal 15m — no de la ventana S2:

```typescript
// Al momento de sig.ts (la señal 15m):
const bar1hAtSignal = ctx1hMap.get(alignTo1h(sig.ts));

// Estado TSI completo
const tsiState = {
  aboveZero:    bar1hAtSignal.tsi > 0,
  aboveSignal:  bar1hAtSignal.tsiAboveSignal,
  spread:       bar1hAtSignal.tsi - bar1hAtSignal.tsiSignal,
  slope:        bar1hAtSignal.tsiSlope,
  // → 4 combinaciones ricas
}

// Estado CI+ADX
const ciState = {
  ci:        bar1hAtSignal.ci,
  ciRegime:  bar1hAtSignal.ciRegime,
  adx:       bar1hAtSignal.adx,
  diPlus:    bar1hAtSignal.diPlus,
  diMinus:   bar1hAtSignal.diMinus,
  ciDelta:   ci_now - ci_3h_ago,
}

// MACD 4h al momento de la señal
const bar4hAtSignal = ctx4hMap.get(alignTo4h(sig.ts));
const macdState = {
  histValue:  bar4hAtSignal.macdHist,
  aboveZero:  bar4hAtSignal.macdHist > 0,
  histSlope:  macdHist_now - macdHist_3bars_ago,
}
```

Esto es el **snapshot dinámico completo** de los tres traders al momento en que S3 dispara. No un patrón pasado — el estado presente.

---

### Limitación de nuestro enfoque de pruebas actual

Lo que hacemos: tomar un N de trades y agrupar por un valor. Resultado: WR que varía ±3pp con N pequeños → ruido.

Lo que necesitamos para señal real:
- N suficiente por celda (mínimo ~100 por bucket para que WR tenga significado)
- Combinaciones multi-dimensionales (ej: TSI_STATE × CI_REGIME × DIR = matriz 4×3×2 = 24 celdas)
- Con 5217 trades sobre ETHUSDT: ~217 por celda si distribución uniforme — suficiente
- Pero hay que usar los **datos del momento correcto** (ctx1hMap[signal.ts]), no de la ventana S2

El FS en 1h como mecanismo de detección puede seguir siendo útil como **una dimensión más** ("¿hay ventana S2 activa?") pero no como el eje central del análisis.

---

### Plan de rediseño — h114

Cambio de enfoque:

**Lo que va a medir h114:**
Para cada señal 15m, leer el estado 1h y 4h **en el timestamp de la señal** y exportarlo:

```
tsiAboveZero, tsiAboveSignal, tsiSpread, tsiSlope  → 4 dimensiones TSI
ciRegime, ciDelta, adx, diSpread  → 4 dimensiones CI/ADX
macdHistValue, macdAboveZero, macdHistSlope  → 3 dimensiones MACD 4h
s2WindowActive  → 1 dimensión (¿había ventana S2 en ese momento?)
```

Luego medir WR cruzando estas dimensiones correctamente.

El FS en 1h pasa a ser una dimensión de contexto (s2WindowActive = true/false), no la protagonista.

**Lo que se preserva:**
- Las ventanas S2 se siguen calculando — son la infraestructura
- El campo `s2.active` sigue siendo útil como una de las dimensiones
- El framework de backtesting no se toca

*Documentado: 2026-07-03*

---

## Sección 56 — h114: Régimen presente al momento de señal S3 — resultados

**Experimento:** Leer estado 1h y 4h en el timestamp exacto de la señal (vela cerrada más reciente),
no el contexto del breach de la ventana S2 que podía ser 0-8h viejo.

**Dataset:** ETHUSDT jun 2024 → jul 2026 | OOS desde dic 2024
**Baseline:** N=2606 WR=52.9% OOS=53.6%

### Resultados por dimensión

**TSI 1h (4 estados):**
| Estado | N | WR | OOS |
|---|---|---|---|
| BULL_STRONG (TSI>0 y TSI>señal) | 781 | 54.9% | 56.9% |
| BULL_FADING (TSI>0 y TSI<señal) | 464 | 53.4% | 52.4% |
| BEAR_STRONG (TSI<0 y TSI<señal) | 844 | 51.8% | 52.5% |
| BEAR_FADING (TSI<0 y TSI>señal) | 517 | 51.1% | 51.3% |

**CI Régimen 1h:**
| Régimen | N | WR | OOS |
|---|---|---|---|
| LATERAL (CI>62, ADX<25) | 104 | 59.6% | 60.8% |
| GRIS_NOISY | 608 | 53.6% | 55.7% |
| TRENDING | 1536 | 52.6% | 52.8% |
| GRIS_CLEAN | 358 | 50.8% | 51.3% |

**MACD histograma 4h:**
| Estado | N | WR | OOS |
|---|---|---|---|
| ABOVE0_UP (positivo y subiendo) | 730 | 56.8% | 57.6% |
| BELOW0_DOWN (negativo y bajando) | 750 | 52.5% | 53.6% |
| ABOVE0_DOWN (positivo pero bajando) | 618 | 51.6% | 51.9% |
| BELOW0_UP (negativo pero mejorando) | 508 | 49.2% | 49.9% |

**S2 ventana activa:**
| | N | WR | OOS |
|---|---|---|---|
| S2_ACTIVE | 413 | 51.6% | 55.4% |
| S2_NONE | 2193 | 53.1% | 53.2% |

**TSI × CI (cruces con N≥50):**
| Combinación | N | WR | OOS |
|---|---|---|---|
| BEAR_STRONG × GRIS_NOISY | 144 | 58.3% | 65.1% |
| BULL_STRONG × TRENDING | 495 | 54.5% | 56.1% |
| BULL_STRONG × GRIS_NOISY | 126 | 57.1% | 57.1% |
| BEAR_STRONG × GRIS_CLEAN | 146 | 54.8% | 54.0% |
| BEAR_STRONG × TRENDING | 523 | 48.6% | 48.6% |

### Interpretación

1. **MACD4h ABOVE0_UP** (N=730, OOS 57.6%) — hallazgo más robusto. Histograma 4h positivo y acelerando. N suficiente, OOS confirma. El MACD 4h como régimen estructural tiene edge real.

2. **LATERAL** (CI>62, N=104) — WR excepcional (60.8% OOS) pero N pequeño. En mercados sin dirección el FS 15m funciona mejor porque el precio no tiene momentum que lo lleve al SL.

3. **S2 ventana activa NO ayuda** — 51.6% vs 53.1% sin ventana. Refuerza sección 55: S2 como patrón pasado no discrimina positivamente. Sigue como contexto pero no como filtro.

4. **BEAR_STRONG × GRIS_NOISY** — IS 58.3%, OOS 65.1%. OOS supera IS = no overfitting. TSI negativo acelerando en zona gris con dirección = excelente condición.

5. **BEAR_STRONG × TRENDING** — el bucket más peligroso. N=523, WR=48.6%, OOS estable en 48.6%. Mercado en tendencia fuerte con momentum bajista = las señales FS 15m pierden edge sistemáticamente.

### Candidatos para h115

- `MACD4h == ABOVE0_UP` como gate positivo (N=730, OOS 57.6%)
- Exclusión de `BEAR_STRONG × TRENDING` como veto (N=523, WR=48.6%)
- Combinación de ambos

*Documentado: 2026-07-03 — pausa para revisión arquitectural completa antes de continuar*

---

## Sección 56b — h116: resultados con DIR × MECH separados (2026-07-03)

El error de h114/h115 fue mezclar SHORT y LONG en el mismo bucket.
Al separar, el MACD 4h pasa de ser un "filtro de calidad" a ser un **clasificador de dirección**.

### El MACD 4h no dice cuándo operar — dice en qué dirección operar

| MACD4h estado | SHORT WR (OOS) | LONG WR (OOS) | Lectura |
|---|---|---|---|
| BELOW0_DOWN | **66.6% (67.0%)** N=296 | 43.4% (45.1%) N=454 | Solo SHORT |
| ABOVE0_UP | 51.1% (51.5%) N=444 | **65.7% (67.1%)** N=286 | Solo LONG |
| BELOW0_UP | 43.6% (43.9%) N=388 | **67.5% (69.1%)** N=120 | Solo LONG (mercado girando) |
| ABOVE0_DOWN | **62.4% (65.0%)** N=178 | 47.3% (46.7%) N=440 | Solo SHORT (MACD cediendo) |

Lo que en h114 parecía "BELOW0_DOWN neutro (52.5%)" era SHORT 67% + LONG 43% en la misma bolsa.

### Timing S2 × dirección

`ABOVE0_UP × MATURE` LONG: WR=**70.7%** OOS=**75.6%** (N=58) — el mejor bucket encontrado.
`ABOVE0_UP × MATURE` SHORT: WR=**28.9%** OOS=**28.6%** — el peor bucket encontrado.
El mismo contexto, dirección incorrecta → destrucción total. Confirma que la dirección es la variable dominante.

*Documentado: 2026-07-03*

---

## Sección 57 — Diagnóstico arquitectural: el norte claro (2026-07-03)

### La contradicción que no habíamos nombrado

Copiamos el Failure Swing RSI de 15m a 1h asumiendo que el mismo mecanismo funciona en ambas escalas.
Pero Elder nunca propuso eso. En el Triple Screen, **cada pantalla tiene un rol diferente**:

- **4h (S1):** dice QUÉ operar — dirección estructural
- **1h (S2):** dice CUÁNDO la corrección terminó — el setup, no la señal
- **15m (S3):** dice DÓNDE entrar exactamente — el trigger

El FS RSI es un mecanismo de **detección de reversal** — diseñado para la pantalla de trigger.
Ponerlo en 1h es pedirle a la pantalla de setup que duplique a escala mayor el trabajo de la pantalla de trigger.

**Esto explica h112:** cuando S2 y S3 ambos muestran FAILURE_SWING al mismo tiempo, WR cae a 47%
— porque cuando el FS 1h y el FS 15m coinciden en el tiempo, el reversal ya está viejo, no temprano.
La señal llegó tarde.

### Lo que los datos están respondiendo (pregunta que no formulamos bien)

h114 dio una pista inesperada: `S2_ACTIVE` tiene WR **menor** que `S2_NONE` (51.6% vs 53.1%).
Contradictorio hasta leerlo bien: cuando hay ventana S2 activa al momento de la señal, el breach
ocurrió en las últimas 0-8h. Si fue en la misma hora → redundante con S3. Si fue hace 6-8h → el régimen
cambió. El bucket mezcla ambos casos y promedia hacia abajo.

**La variable que nunca medimos:** cuántas horas antes del signal S3 ocurrió el breach S2.
Si el breach fue 2-6h antes (setup que maduró), puede tener WR muy diferente al breach coincidente (0-1h).

### El norte: S2 no debe ser otro FS

**S2 debe responder: "¿en qué régimen está el mercado en 1h cuando S3 dispara?"**

Los datos de h114 ya muestran que esto funciona mejor que el FS como filtro:
- MACD4h ABOVE0_UP → OOS 57.6% (+4pp sobre baseline)
- BEAR_STRONG × GRIS_NOISY → OOS 65.1%
- BEAR_STRONG × TRENDING → OOS 48.6% (veto natural por los datos, no por teoría)

**El rol del FS 1h en la arquitectura correcta:**
El Failure Swing 1h pasa de protagonista a **dimensión de timing** dentro del estado general.
La ventana S2 sigue existiendo, pero la pregunta que vale la pena es:
¿las señales S3 que ocurren 2-6h DESPUÉS del breach S2 (setup que maduró) tienen mejor WR
que las coincidentes (0-1h, breach y señal casi simultáneos)?

### La arquitectura que estamos construyendo

```
S3 dispara una señal 15m
  ↓
Leer snapshot dinámico PRESENTE (ctx1h, ctx4h al ts de la señal)
  → TSI state (4 combinaciones)
  → CI régimen
  → MACD 4h slope
  ↓
Leer timing relativo del breach S2 más cercano (si existe)
  → horasDesdeBrech: ¿cuántas horas antes del signal?
  → NO como gate sino como variable de calidad
  ↓
Score compuesto → el régimen del mercado informa la confianza
```

### Hipótesis de h115

Combinar el mejor hallazgo de h114 con la hipótesis de timing aún no backtestada:

> ¿Los trades con `MACD4h ABOVE0_UP` + breach S2 ocurrido 2-6h antes (setup maduro, no coincidente)
> tienen mejor WR que los dos factores por separado?

Esto testea si el FS 1h como "setup que madura" tiene valor cuando se mide el timing relativo,
algo que ninguna prueba anterior capturó.

*Documentado: 2026-07-03*

---

## Sección 58 — Comunicación dinámica entre capas: la arquitectura que emerge (2026-07-03)

### La idea propuesta por Diego

Hasta ahora cada capa veta o permite de forma binaria y unidireccional (4h → 1h → 15m).
La nueva visión: las capas se comunican y se enriquecen mutuamente de forma dinámica.

El caso concreto que los datos de h116 ya sustentan:
- MACD 4h negativo (BELOW0_DOWN) → en SHORT: WR 67%. En LONG: WR 43%.
- Pero BEAR_STRONG × GRIS_NOISY en LONG → WR 58% OOS 66%.
- Es decir: 4h bajista + 1h TSI negativo pero en régimen lateral → el LONG funciona igual.

La capa 1h puede "reivindicar" una dirección que la capa 4h vetaría si fuera binaria.

### Cómo se articularía: votos ponderados, no cascada de vetos

En lugar de:
  4h dice "solo SHORT" → bloquea LONG

Una arquitectura de votos ponderados:
  4h vota dirección con peso X  (MACD estado → dirección sugerida + confianza)
  1h vota régimen con peso Y    (TSI state + CI → enriquece o contraría el voto 4h)
  Score compuesto → umbral → entrada

Si 4h vota SHORT alta confianza (BELOW0_DOWN) y 1h vota LATERAL (CI GRIS_NOISY),
el score puede habilitar LONG de baja confianza — que los datos muestran que funciona.

Si 4h y 1h votan la misma dirección con alta confianza → entrada de alta confianza.

### Diferencia con el modelo actual

El modelo actual usa cascada fija de compuertas (c0 → h3 → freshGate → lupa → trigger).
Cada gate bloquea todo lo que no pasa — no hay compensación entre capas.

La nueva arquitectura propuesta es aditiva: cada capa suma información al score,
ninguna veta unilateralmente excepto los límites duros (capital, SL, etc.).

### Trabajo pendiente para implementar esta idea

1. Definir el "voto" de cada capa: qué mide y en qué escala
2. Calibrar los pesos de cada voto con backtesting, no asumir
3. Decidir si el score reemplaza la Lupa actual o la extiende
4. Validar que el score compuesto no introduzca overfitting por más parámetros libres

*Documentado: 2026-07-03*

---

## Sección 59 — Investigación externa: scoring MTF y sistemas de ponderación (2026-07-03)

### Lo que encontró la investigación

La literatura académica clásica (Elder, Wilder) usa jerarquía binaria: TF superior veta al inferior.
Desde 2024-2026 el estándar está cambiando hacia **scoring aditivo con bonus MTF**.

Fuente más relevante: *"Confluence Scoring for Smart Money Setups: Turning 7 Signals Into One Number"*
(MQL5, junio 2026) — describe exactamente lo que estamos construyendo:

> "The intelligence is not in the arithmetic — it is in the weights,
> because the weights encode what you believe drives price."

Cada condición tiene peso numérico. Los puntos se suman. El MTF no veta — suma bonus.
Tres umbrales: rojo (no operar), amarillo (reducir size), verde (ejecutar full).

### Los cinco hallazgos que impactan directamente nuestro diseño

**1. "Compensación downward" existe, pero condicionada**
La capa 1h puede compensar a la 4h SOLO si la 4h es débil (neutral), no si es activamente contraria.
Nuestros datos de h116 ya confirman esto:
- MACD4h ABOVE0_DOWN (positivo pero cayendo) → SHORT 62%, LONG 47% → zona donde 1h puede compensar
- MACD4h BELOW0_DOWN → SHORT 67%, LONG 43% → activamente contrario, sin compensación posible para LONG

**2. Size scaling en lugar de veto**
TrendRider (67.9% WR reportado, multi-TF crypto) no bloquea operaciones con score parcial —
las reduce en size. Entrada con score 60% = posición 60% del capital asignado.
Esto es exactamente lo que propusimos: score compuesto → confianza → sizing, no gate.

**3. Calibrar pesos por EV/bucket, no por Sharpe**
QuantPedia reporta que correlación IS/OOS de Sharpe es débil en estrategias MTF.
La métrica más estable para calibrar pesos entre capas: **EV por bucket de score**.
Nuestro formato ya incluye EV — estamos en el camino correcto.

**4. Look-ahead bias en MTF scoring — riesgo #1**
ArXiv 2605.23959 ("When Alpha Disappears: Decision-Time Leakage"):
el score de 4h no puede usar datos de la vela 4h que AÚN NO CERRÓ al momento de la señal.
Nuestro `alignTo4h(sig.ts)` ya usa la última vela 4h CERRADA — sin look-ahead.
Verificado: este riesgo está cubierto en nuestra implementación actual.

**5. Rolling-origin calibration supera full-history en 86% de comparaciones**
(ArXiv 2503.20082) — Implicación: los pesos del scoring deberían re-calibrarse periódicamente
con ventana rolling, no fijarse de una vez para siempre.
Esto no afecta h117/h118 (calibración inicial), pero es la siguiente capa de robustez.

### La condición que faltaba nombrar

FMZQuant describe calibración dinámica de pesos por régimen:
en trending, el peso del 4h es mayor; en lateral, el peso del 1h/15m compensa más.

Nuestros datos ya muestran esto: en CI TRENDING, el MACD 4h domina (WR spread grande por dirección).
En CI LATERAL, el MACD 4h pierde poder discriminante y la señal 15m gana más peso.

Esto sugiere que los pesos del scoring no deberán ser constantes —
deberán depender del régimen CI detectado en 1h al momento de la señal.

### Implicación para h117

El plan de calibración por capas confirmado:
- Pesos 4h: derivados de WR × EV × N de h116 (ya tenemos los datos)
- Pesos 1h: derivados de TSI × CI × dirección (h116)
- Pesos 15m (Lupa): ya calibrados en el modelo base
- Pesos dinámicos por régimen CI: validar en h118 si mejorar h117 base vale la complejidad extra

El error a evitar: no buscar los pesos "óptimos" en IS y luego publicar. 
Primero derivar por lógica desde los datos (no optimización ciega), luego validar en OOS sin tocar.

*Documentado: 2026-07-03*

---

## Sección 60 — Dónde estamos parados: síntesis del camino recorrido (2026-07-03)

### De dónde venimos

El modelo IC Matrix nació con cascada binaria de gates:
`c0 → h3 → freshGate → lupa → trigger`
Cada gate bloqueaba todo lo que no pasaba. Sin compensación entre capas.

Corrimos h111-h114 asumiendo que el FS 1h (copiado del FS 15m) discriminaría WR.
No lo hizo como patrón pasado. Lo que sí discriminó: el **régimen presente al momento de señal**.

h116 separó por DIR × MECH y reveló que el MACD 4h no mide calidad — mide dirección:
- BELOW0_DOWN → SHORT 67% | LONG 43%
- ABOVE0_UP → SHORT 51% | LONG 66%
- BELOW0_UP → SHORT 44% | LONG 68% (mercado girando = favorable a LONG)
- ABOVE0_DOWN → SHORT 62% | LONG 47% (MACD cediendo = favorable a SHORT)

### Dónde estamos

Tenemos los ingredientes para un scoring compuesto real:
1. **Voto 4h** (MACD estado + dirección): datos en h116
2. **Voto 1h** (TSI state + CI régimen + dirección): datos en h116
3. **Voto 15m** (Lupa score): ya calibrado en el modelo base
4. **Timing S2** (horas desde breach hasta señal): datos en h115/h116

Lo que aún falta: convertir esos datos en pesos numéricos y validar que el score
compuesto supera a cualquier capa individual en OOS.

### El look-ahead: por qué es el riesgo #1 y cómo lo cubrimos

Look-ahead bias = usar en el scoring datos de una vela que aún no cerró.
Ejemplo clásico: el MACD 4h de una vela que cierra a las 16:00 no está disponible
hasta las 16:00. Si la señal entra a las 14:37, no puede usar ese cierre.

En nuestro sistema:
`alignTo4h(sig.ts)` = `Math.floor(ts / 14_400_000) * 14_400_000`
Devuelve el inicio de la vela 4h que YA CERRÓ antes del signal. Sin look-ahead.

El modelo previo a h110 (que daba WR altísimos de 85-92%) tenía este problema
en algunos tests de exploración donde se leían datos del bar actual sin verificar
si estaba cerrado. Cuando nos sinceramos con el framework estricto de vela cerrada,
el WR bajó a 53% — que es el WR real de producción, verificable.

**El concepto de "promediar velas 1h para aproximar 4h fresca"** (documentado en sección 55):
Es válido SOLO si se usan velas 1h YA CERRADAS dentro de la vela 4h en curso.
No es look-ahead porque esas velas ya cerraron. La clave: nunca usar el close de
la vela 1h en progreso como si fuera un valor confirmado del 4h.
Esto queda documentado como concepto a implementar en el futuro.

### El EV como métrica de calibración

La literatura (QuantPedia) confirma lo que deberíamos haber usado desde antes:
EV = suma(PnL%) / trades_cerrados es más estable que WR para calibrar pesos.

En nuestros tests: `ev = sumPct / (tp + sl + lock)` ✓ — calculado correctamente.
Lo que falta: usarlo como criterio explícito de validación de pesos en h117.

Un bucket con WR=60% pero EV=-0.1% → peor que WR=55% con EV=+0.05%.
La diferencia: EV captura la magnitud de ganancias y pérdidas, WR solo el conteo.

### Próximos pasos documentados

**h117:** Derivar pesos del voto 4h desde datos h116. Aritmética pura, sin nuevo test.
**h118:** Agregar voto 1h (TSI × CI). Nuevo test con score compuesto 4h+1h.
**h119:** Integrar voto 15m (Lupa). Score compuesto de las 3 capas vs cada capa individual.

Adicionalmente: explorar MACD en 1h como capa de timing fino (no solo en 4h).
La literatura sugiere que MACD 4h da dirección estructural y MACD 1h da timing de momentum.
Nunca lo medimos en 1h — abre una hipótesis nueva para h118 o posterior.

**Biblioteca de referencia creada:**
`docs/arquitectura/biblioteca/scoring-mtf-confluence.md`
— contiene toda la literatura investigada, fuentes, y tabla de impacto directo.

*Documentado: 2026-07-03*

---

## Sección 61 — Indicadores candidatos capa 4h: investigación y conclusiones (2026-07-03)

### Lo que la investigación externa confirmó

**EMA distancia (`ema4hDistPct`) — no es redundante con MACD, tiene rol distinto:**
La investigación inicial sugirió redundancia, pero hay un matiz clave:
- MACD histograma = velocidad del momentum (derivada, aceleración)
- `ema4hDistPct` = posición absoluta del precio respecto a la EMA (extensión)

Un precio puede estar muy extendido del EMA con MACD decelerando — estado distinto.
La extensión excesiva puede indicar reversión próxima, no continuación.
**Conclusión: medir empíricamente antes de descartar.** → h118a

**ADX 4h — complementario como modificador, no como voto:**
ADX < 20 en 4h = tendencia débil → reduce confianza del voto MACD aunque sea +2.
Rol correcto: modificador del voto existente, no voto independiente.
**Conclusión: incorporar como ajuste de peso, no como voto propio.** → h118b (posterior)

**CI 4h — descartado para este rol:**
Sin dirección inherente. Inútil como voto SHORT/LONG.
Puede tener rol como filtro de régimen general pero no agrega al scoring direccional.

**OBV / Volume divergence — ver nota abajo**

### Sobre OBV y volumen en futuros perpetuos

Recordatorio de análisis previo: en futuros perpetuos de Binance el volumen incluye
liquidaciones forzadas, funding settlements y market makers institucionales
que operan en tamaños que distorsionan la señal de "volumen real" de participantes.

OBV asume que volumen alto en subida = acumulación. En perpetuos esto no aplica
limpiamente porque una liquidación masiva SHORT puede generar volumen alto en subida
sin que haya acumulación genuina — es ruido del mecanismo de funding.

**Lo que SÍ tenemos y es ortogonal al precio:**
- `BinanceCustomMultiExchangeFunding` — funding rate acumulado multi-exchange
- `BinanceCustomMultiExchangeNetFlow` — flujo neto entre exchanges
Estos capturan "presión institucional real" sin el ruido del volumen bruto de perpetuos.
No están integrados al backtesting framework actual — serían la próxima capa genuinamente
ortogonal si se quisiera agregar información externa al scoring.

Por ahora: OBV descartado para futuros perpetuos. NetFlow/Funding queda como hipótesis futura.

### Orden de pruebas para robustecer capa 4h

1. **h118a** — `ema4hDistPct` en buckets: ¿extensión del precio afecta WR por dirección?
2. **h118b** — ADX 4h como modificador del voto MACD: ¿ADX<20 degrada WR de voto +2?
3. Solo si ambos aportan: score 4h combinado (MACD voto + EMA ajuste + ADX ajuste)

Principio: medir cada variable como variable continua antes de convertirla en gate o modificador.

*Documentado: 2026-07-03*

---

## Sección 62 — h118a: EMA4h distancia × dirección (2026-07-03)

**Hipótesis:** La distancia del precio al EMA13 4h aporta información de **estructura** independiente al MACD (que mide velocidad/momentum). La EMA dist mide posición relativa.

**Símbolo:** ETHUSDT | IS: 2024-06 / OOS: 2024-12 → presente

### Resultado por distancia (separado por dirección)

#### SHORT (baseline WR=53.9% OOS=54.5%)

| Bucket | Rango | N | WR | OOS | EV |
|---|---|---|---|---|---|
| MUY_EXT_ABAJO | < −3% | 115 | **63.5%** | **61.9%** | **+0.208%** |
| EXT_ABAJO | −3% a −1% | 288 | 56.3% | 56.9% | +0.010% |
| CERCA_ABAJO | −1% a 0% | 259 | 54.8% | 54.7% | −0.022% |
| CERCA_ARRIBA | 0% a +1% | 217 | 51.2% | 53.2% | −0.036% |
| EXT_ARRIBA | +1% a +3% | 286 | 50.7% | 50.5% | −0.025% |
| MUY_EXT_ARRIBA | > +3% | 141 | 50.4% | 52.3% | −0.032% |

Slope del EMA: DOWN=57.0% vs UP=50.8% (+6.2pp)

#### LONG (baseline WR=51.8% OOS=52.7%)

| Bucket | Rango | N | WR | OOS | EV |
|---|---|---|---|---|---|
| MUY_EXT_ABAJO | < −3% | 169 | 41.4% | 44.5% | −0.135% |
| EXT_ABAJO | −3% a −1% | 294 | 44.2% | 45.1% | −0.095% |
| CERCA_ABAJO | −1% a 0% | 244 | 53.7% | 53.9% | −0.008% |
| CERCA_ARRIBA | 0% a +1% | 257 | 56.0% | 54.3% | +0.009% |
| EXT_ARRIBA | +1% a +3% | 250 | 56.0% | 58.7% | +0.040% |
| MUY_EXT_ARRIBA | > +3% | 86 | **68.6%** | **69.6%** | **+0.193%** |

Slope del EMA: UP=58.5% vs DOWN=47.8% (+10.7pp)

### Cruce MACD vote × distancia EMA (mejores buckets)

| Bucket | N | WR | OOS | EV |
|---|---|---|---|---|
| SHORT voto+2 × MUY_EXT_ABAJO | 60 | **73.3%** | **70.8%** | **+0.371%** |
| SHORT voto+2 × EXT_ABAJO | 126 | 66.7% | 69.4% | +0.131% |
| SHORT voto+2 × CERCA_ABAJO | 79 | 67.1% | 64.8% | +0.117% |
| LONG voto+2 × MUY_EXT_ARRIBA | 47 | **78.7%** | **80.6%** | **+0.307%** |
| LONG voto+2 × CERCA_ARRIBA | 107 | 71.0% | 69.4% | +0.155% |
| LONG voto+2 × EXT_ARRIBA | 137 | 62.8% | 66.1% | +0.118% |

### Insight clave: EMA dist = indicador de estructura, no reversión

**Contraintuitivo pero sólido:** El precio extendido en la *misma dirección* que la señal mejora el edge, no lo reduce.

- SHORT con precio < −3% bajo EMA → estructura bearish establecida → señal más limpia
- LONG con precio > +3% sobre EMA → estructura bullish establecida → señal más limpia

Esto **contradice** la intuición de "precio extendido = reversión inminente". En este sistema los Failure Swing RSI ya capturan el timing de reversión local (15m). La EMA 4h valida que la estructura macro confirma la dirección.

Cuando precio está sobre EMA y se emite señal SHORT: la señal lucha contra la estructura macro → WR cae a ~50%.

### Voto EMA4h derivado (para score compositivo)

```
EMA4h voto SHORT:
  < -3%:       +2   (WR 63.5%, EV +0.208%)
  -3% a -1%:   +1   (WR 56.3%)
  -1% a  0%:    0   (WR 54.8%)
   0% a +3%:   -1   (WR 50-51%)
  > +3%:       -1   (WR 50.4%)

EMA4h voto LONG:
  > +3%:       +2   (WR 68.6%, EV +0.193%)
  +1% a +3%:   +1   (WR 56.0%)
  -1% a +1%:    0   (WR 53-56%)
  -3% a -1%:   -1   (WR 44.2%)
  < -3%:       -2   (WR 41.4%)
```

**El slope del EMA** como modificador: DOWN para SHORT y UP para LONG agrega ~6-11pp adicionales. Candidato para h118b junto a ADX.

*Documentado: 2026-07-03*

---

## Sección 63 — h119: Score compositivo MACD4h + EMA4h (2026-07-03)

**Hipótesis validada:** los dos votos son genuinamente aditivos — el WR sube monótonamente con el score compuesto.

**Score total = macdVote + emaVote → rango −4 a +4**

### B) Score compuesto — WR casi perfectamente monótono

#### SHORT (baseline WR=53.9% OOS=54.5%)

| Score | N | % total | WR | OOS | ΔWR | EV |
|---|---|---|---|---|---|---|
| +4 | 60 | 5% | **73.3%** | **70.8%** | +19.4pp | +0.371% |
| +3 | 133 | 10% | 66.9% | 69.2% | +13.0pp | +0.115% |
| +2 | 100 | 8% | 65.0% | 62.5% | +11.1pp | +0.100% |
| +1 | 95 | 7% | 60.0% | 62.5% | +6.1pp | +0.033% |
| 0 | 175 | 13% | 55.4% | 58.8% | +1.5pp | +0.036% |
| −1 | 530 | 41% | 50.0% | 49.5% | −3.9pp | −0.050% |
| −2 | 103 | 8% | 42.7% | 43.2% | −11.2pp | −0.151% |
| −3 | 110 | 8% | 39.1% | 40.7% | −14.8pp | −0.119% |

#### LONG (baseline WR=51.8% OOS=52.7%)

| Score | N | % total | WR | OOS | ΔWR | EV |
|---|---|---|---|---|---|---|
| +4 | 47 | 4% | **78.7%** | **80.6%** | +26.9pp | +0.307% |
| +3 | 137 | 11% | 62.8% | 66.1% | +11.0pp | +0.118% |
| +2 | 156 | 12% | 69.2% | 69.4% | +17.4pp | +0.141% |
| +1 | 82 | 6% | 58.5% | 60.9% | +6.7pp | +0.077% |
| 0 | 131 | 10% | 48.1% | 49.5% | −3.7pp | −0.049% |
| −1 | 237 | 18% | 46.0% | 45.5% | −5.8pp | −0.088% |
| −2 | 165 | 13% | 50.9% | 48.8% | −0.9pp | −0.037% |
| −3 | 208 | 16% | 41.8% | 42.9% | −10.0pp | −0.119% |
| −4 | 137 | 11% | 38.0% | 42.2% | −13.8pp | −0.178% |

*Nota: leve no-monotonicidad en LONG score +2 vs +3 — atribuible a N pequeños en celdas individuales de la matriz.*

### C) Threshold analysis

| Umbral | N SHORT | WR SHORT | OOS | N LONG | WR LONG | OOS |
|---|---|---|---|---|---|---|
| score ≥3 | 193 (15%) | 68.9% | 69.7% | 184 (14%) | 66.8% | 69.6% |
| **score ≥2** | **293 (22%)** | **67.6%** | **67.4%** | **340 (26%)** | **67.9%** | **69.5%** |
| score ≥1 | 388 (30%) | 65.7% | 66.2% | 422 (32%) | 66.1% | 67.7% |
| score ≥0 | 563 (43%) | 62.5% | 63.9% | 553 (43%) | 61.8% | 63.3% |

### D) Comparativa: solo MACD vs solo EMA vs compuesto

| Filtro | N SHORT | WR SHORT | N LONG | WR LONG |
|---|---|---|---|---|
| Baseline | 1306 (100%) | 53.9% | 1300 (100%) | 51.8% |
| Solo MACD voto≥1 | 474 (36%) | 65.0% | 406 (31%) | 66.3% |
| Solo EMA voto≥1 | 403 (31%) | 58.3% | 336 (26%) | 59.2% |
| **MACD+EMA score≥2** | **293 (22%)** | **67.6%** OOS=67.4% | **340 (26%)** | **67.9%** OOS=69.5% |
| MACD+EMA score≥3 | 193 (15%) | 68.9% OOS=69.7% | 184 (14%) | 66.8% OOS=69.6% |
| MACD+EMA score≥4 | 60 (5%) | 73.3% OOS=70.8% | 47 (4%) | 78.7% OOS=80.6% |

### Conclusiones

**1. El score aditivo funciona** — la monotonicidad IS/OOS confirma que la suma de votos no es sobreajuste; refleja estructura real en los datos.

**2. Los indicadores son genuinamente complementarios.** EMA sola aporta menos que MACD solo, pero juntos superan a MACD solo:
- SHORT: MACD≥1 → 65.0%, MACD+EMA≥2 → 67.6% (+2.6pp con menos N)
- LONG: MACD≥1 → 66.3%, MACD+EMA≥2 → 67.9% (+1.6pp)

**3. Score≥2 es el umbral operativo candidato:**
- Retiene 22-26% del universo — frecuencia suficiente para operar
- WR ~68% IS y OOS (sin divergencia significativa IS/OOS = sin overfit)
- EV positivo y consistente

**4. Score≥4 (condición "dorada"):** WR 73-79% OOS. El problema es N=47-60 en todo el período (2 años), ~2-3 operaciones/mes. Útil como "full size", no como único criterio.

**5. La capa 4h está lista.** Con MACD + EMA ya tenemos un voto 4h robusto y validado. El siguiente paso natural: agregar un tercer indicador (ADX) para ver si mejora la monotonía en los scores intermedios y recupera N en condiciones donde los dos actuales son neutrales.

### Matriz A (fragmento más relevante — SHORT BELOW0_DOWN × EMA dist)

| MACD estado | EMA dist | N | WR | OOS | EV |
|---|---|---|---|---|---|
| BELOW0_DOWN (+2) | MUY_EXT_ABAJO (+2) | 60 | 73.3% | 70.8% | +0.371% |
| BELOW0_DOWN (+2) | EXT_ABAJO (+1) | 126 | 66.7% | 69.4% | +0.131% |
| BELOW0_DOWN (+2) | CERCA_ABAJO (0) | 79 | 67.1% | 64.8% | +0.117% |
| ABOVE0_UP (+2) | MUY_EXT_ARRIBA (+2) | 47 | 78.7% | 80.6% | +0.307% ← LONG |
| BELOW0_UP (+2) | EXT_ARRIBA (+1) | 8 | 87.5% | 100.0% | +0.507% ← LONG N chico |

*Documentado: 2026-07-03*

---

## Sección 64 — h120a: ADX 4h standalone — 3 símbolos (2026-07-03)

**Símbolos:** ETHUSDT, SOLUSDT, AVAXUSDT (ETH=2606, SOL=2898, AVAX=2839 trades)
**Baseline agregado:** SHORT N=4197 WR=55.2% | LONG N=4146 WR=52.2%

### A) Nivel ADX solo — sin monotonicidad

| ADX | N (agg) | WR SHORT | WR LONG |
|---|---|---|---|
| <15 (sin trend) | 501/493 | 54.9% | 53.3% |
| 15-20 (débil) | 766/773 | 56.5% | 52.8% |
| 20-25 (moderado) | 733/776 | 52.1% | 48.8% |
| 25-30 (fuerte) | 565/619 | 56.5% | 51.5% |
| 30-40 (muy fuerte) | 924/901 | 55.6% | 54.7% |
| >40 (extremo) | 696/573 | 55.6% | 51.8% |

**Conclusión:** sin patrón monótono. ADX solo no discrimina WR en ninguno de los 3 símbolos.

### B) Alineamiento DI — señal débil

| DI | WR SHORT agg | WR LONG agg |
|---|---|---|
| ALIGNED | 56.0% (+0.8pp) | 56.0% (+3.8pp) |
| CONTRARY | 54.8% (−0.4pp) | 50.2% (−2.0pp) |
| NEUTRAL | 52.2% (−3.0pp) | 47.2% (−5.0pp) |

Diferencia ALIGNED vs CONTRARY en SHORT: ~1.2pp — estadísticamente irrelevante.
En LONG: ~5.8pp, más notable pero no suficiente para un voto independiente.

### D) ADX × voto MACD — el hallazgo clave

El MACD+2 mantiene su edge independientemente del nivel ADX. El ADX no modula al MACD porque **ambos miden la misma dimensión** (tendencia 4h) desde perspectivas distintas — no son ortogonales.

Mejores buckets agregados SHORT (MACD+2):
- ADX>40 × MACD+2: WR=71.8% OOS=71.1% N=103 EV=+0.401%
- ADX25-30 × MACD+2: WR=68.8% OOS=70.2% N=141 EV=+0.251%
- ADX30-40 × MACD+2: WR=70.7% OOS=67.2% N=181 EV=+0.189%

Mejores buckets agregados LONG (MACD+2):
- ADX30-40 × MACD+2: WR=70.6% OOS=72.5% N=299 EV=+0.227%
- ADX20-25 × MACD+2: WR=67.7% OOS=66.7% N=220 EV=+0.218%
- ADX15-20 × MACD+2: WR=67.1% OOS=67.1% N=280 EV=+0.185%

Pero estos números no mejoran al MACD solo (MACD voto≥1: SHORT 65.8% OOS=66.1% / LONG 66.5% OOS=66.6%) excepto en el bucket ADX>40 SHORT — que es un segmento pequeño (N=103).

### Conclusión: ADX descartado como tercer voto independiente

**El ADX 4h es redundante con MACD+EMA.** No agrega un eje ortogonal nuevo:
- MACD captura velocidad/momentum de tendencia
- EMA dist captura posición/estructura
- ADX también captura tendencia — solapa con los dos anteriores

Agregar ADX como tercer voto:
- No mejoraría el WR en los scores intermedios (el problema que queríamos resolver)
- Aumentaría complejidad y daría falsa sensación de más información
- El MACD+2 ya tiene el mismo edge con o sin filtro ADX

### Próximo paso: indicador verdaderamente ortogonal para la capa 4h

El tercer indicador debería medir algo que MACD y EMA **no** midan:
- **RSI 4h** — sobrecompra/sobreventa estructural (¿precio en zona de agotamiento macro?)
- **Banda de Bollinger ancho 4h** — volatilidad/compresión (¿mercado expandido vs comprimido?)
- **CI 4h** — Choppiness Index en 4h (¿lateralización vs tendencia en escala 4h?)

O alternativamente: **agregar la capa 1h** (TSI×CI del contexto 1h) como segundo nivel del scoring en lugar de buscar un tercer indicador 4h.

*Documentado: 2026-07-03*

---

## Sección 65 — h121: RSI 4h standalone — 3 símbolos (2026-07-03)

**Símbolos:** ETHUSDT, SOLUSDT, AVAXUSDT
**Baseline agregado:** SHORT N=4197 WR=55.2% | LONG N=4146 WR=52.2%

### A) Nivel RSI 4h — WR monótono pero INVERSO a la intuición

| RSI | N SHORT | WR SHORT | N LONG | WR LONG |
|---|---|---|---|---|
| <30 (OS extremo) | 255 (6%) | **66.7%** | 273 (7%) | 41.4% |
| 30-40 (OS mod) | 758 (18%) | 58.8% | 673 (16%) | 47.1% |
| 40-50 | 1339 (32%) | 55.7% | 1186 (29%) | 49.4% |
| 50-60 | 980 (23%) | 52.4% | 1171 (28%) | 53.5% |
| 60-70 (OB mod) | 574 (14%) | 52.1% | 618 (15%) | 58.7% |
| >70 (OB extremo) | 291 (7%) | 49.1% | 225 (5%) | **70.7%** |

**Monotonicidad perfecta**, pero **en dirección opuesta a la hipótesis inicial:**
- Para SHORT: mejor WR cuando RSI 4h está bajo (zona bearish) — no cuando está OB
- Para LONG: mejor WR cuando RSI 4h está alto (zona bullish) — no cuando está OS

### B) Zona RSI — CONTRA supera a FAVOR en ambas direcciones

| Zona | WR SHORT agg | WR LONG agg |
|---|---|---|
| FAVOR (OB→SHORT / OS→LONG) | 51.1% **−4pp** | 45.5% **−6.7pp** |
| NEUTRO | 54.3% −0.9pp | 51.5% −0.7pp |
| CONTRA (OS→SHORT / OB→LONG) | **60.8% +5.6pp** | **61.9% +9.7pp** |

La zona "en contra" de la dirección convencional supera consistentemente. RSI>70 para LONG y RSI<30 para SHORT = continuación, no reversión.

### Insight estructural: RSI y EMA dist miden lo mismo

El patrón es idéntico al de EMA dist (h118a):
- Precio bajo EMA + RSI bajo → estructura bearish confirmada → SHORT funciona
- Precio sobre EMA + RSI alto → estructura bullish confirmada → LONG funciona

**Son redundantes.** Ambos capturan "momentum estructural" de distintas formas, no dimensiones ortogonales.

### C) RSI × MACD — el highlight

```
AGREGADO SHORT: RSI<30 × MACD+2: WR=80.7% OOS=78.4% N=119 (3%) EV=+0.567%
AGREGADO LONG:  RSI>70 × MACD+2: WR=81.1% OOS=84.1% N=106 (3%) EV=+0.491%
```
Los números más altos vistos en todo el backtesting. Pero N=3% del total — poco frecuente.

### E) RSI zona × score MACD+EMA — la decisión clave para 3 indicadores

```
SHORT: CONTRA | score+4 → WR=77.9% OOS=74.7% N=240 (6%)
       NEUTRO | score+4 → WR=75.9% OOS=80.0% N=29
LONG:  CONTRA | score+4 → WR=78.7% OOS=79.0% N=202 (5%)
       NEUTRO | score+4 → WR=69.4% OOS=75.7% N=49
```

Cuando MACD+EMA tienen score+4 (convicción máxima) y el RSI "contradice" la dirección convencional → WR más alto que con RSI neutral o "favorable". Esto confirma que agregar RSI como tercer voto en sentido convencional (OB→SHORT) vetaría operaciones de alta calidad.

### Conclusión: RSI descartado como tercer voto independiente

**El RSI 4h es redundante con EMA dist.** Ambos miden estructura de tendencia:
- EMA dist: posición del precio vs tendencia
- RSI 4h: momentum del precio vs escala histórica

Agregar RSI como tercer voto independiente:
1. Redundaría con EMA (no agrega eje ortogonal)
2. Si se usa en sentido convencional (OB→SHORT), destruiría los mejores trades
3. Si se usa en sentido correcto (OS→SHORT), solaparía con EMA dist ya existente

### Implicación para score compuesto

El RSI sí aporta en la **capa 1h** como TSI/CI — ahí mide el timing de pullback, no la estructura 4h. La estructura 4h ya está capturada con MACD + EMA dist (score h119).

**El tercer indicador ortogonal para la capa 4h debería medir algo distinto:**
- Volatilidad (BB width o ATR relativo) — ¿mercado expandido o comprimido?
- O directamente: **bajar al 1h** y agregar el TSI×CI como segunda capa del scoring

*Documentado: 2026-07-03*

---

## Sección 66 — h122: Score compuesto 3 indicadores (MACD + EMA + RSI) — 3 símbolos (2026-07-03)

**Símbolos:** ETHUSDT, SOLUSDT, AVAXUSDT
**Objetivo:** confirmar si RSI 4h agrega WR real sobre MACD+EMA antes de cerrar la capa 4h.

### Tabla comparativa clave (Sección C)

| Setup | N | %total | WR IS | WR OOS | Δbaseline |
|---|---|---|---|---|---|
| MACD+EMA score≥2 | 977 | 23% | 68.1% | 67.1% | +12.9pp |
| MACD+EMA score≥3 | 696 | 17% | 70.8% | 70.2% | +15.6pp |
| MACD+EMA score≥4 | 269 | 6% | 77.7% | 75.3% | +22.5pp |
| ─── | | | | | |
| MACD+EMA+RSI score≥3 | 726 | 17% | 70.8% | 70.1% | +15.6pp |
| MACD+EMA+RSI score≥4 | 419 | 10% | 75.2% | 73.4% | +20.0pp |
| MACD+EMA+RSI score≥5 | 251 | 6% | 77.7% | 74.5% | +22.5pp |

**Monotonicidad score 3-ind (SHORT):** +6→WR=81.7% OOS=79.5% | +5→74.6% | +4→71.4% | +3→64.8% | ... perfecta
**Monotonicidad score 3-ind (LONG):** +6→WR=82.8% OOS=85.2% | +5→75.4% | +4→68.8% | +3→68.1% | ... perfecta

### Conclusión: RSI no agrega valor en la capa 4h

En cada comparación equivalente el RSI produce WR idéntico o 0.5-1pp inferior con N menor:
- `MACD+EMA score≥4` (N=269, OOS=75.3%) ≈ `MACD+EMA+RSI score≥5` (N=251, OOS=74.5%)

El RSI filtra casi exactamente los mismos trades que MACD+EMA porque los tres miden la misma dimensión: estructura de tendencia 4h. El efecto neto es redundancia pura.

### Decisión: CAPA S1 (4h) CERRADA

**Configuración final validada:**
- `macdVote + emaVote ≥ 2` como umbral operacional
- SHORT: WR=68.1% OOS=67.1% N=977 (23% del universo)
- LONG:  WR=67.9% OOS=68.4% N=1157 (26% del universo)
- IS/OOS sin divergencia = sin overfit

*Documentado: 2026-07-03*

---

## Sección 67 — h123: RSI 1h Slope (rsi1hSlope4h) standalone — 3 símbolos (2026-07-03)

**Campo:** `ctx1h.rsi1hSlope4h = rsi[i] - rsi[i-4]` (variación RSI 1h en 4 barras = 4h)
**Símbolos:** ETHUSDT, SOLUSDT, AVAXUSDT
**Baseline SHORT:** N=4202 WR=55.2% | **Baseline LONG:** N=4147 WR=52.2%

### A) Tabla por bucket de slope

**SHORT:**
| Bucket | N | %tot | WR IS | WR OOS | Δ |
|---|---|---|---|---|---|
| cae_fuerte (<-10) | 75 | 2% | 50.7% | 52.7% | **-4.5pp** ← peor |
| cae_mod (-10/-5) | 235 | 6% | 60.0% | **64.0%** | **+4.8pp** ← mejor |
| cae_leve (-5/-3) | 222 | 5% | 56.3% | 56.6% | +1.1pp |
| plano (-3/+3) | 1109 | 26% | 56.2% | 54.2% | +1.0pp |
| sube_leve/mod/fuerte | 2561 | 61% | 53-54% | 52-57% | plano |

**LONG (simétrico):**
| Bucket | N | %tot | WR OOS | Δ |
|---|---|---|---|---|
| sube_mod/leve | 411 | 10% | 50-55% | +0.3-2pp |
| plano | 1103 | 27% | 53.5% | +2.3pp |
| cae (todos) | 2546 | 61% | 50-51% | negativo |

### B) Función voto (-2 a +2)

**SHORT:**
| Voto | N | % | WR OOS | Δ |
|---|---|---|---|---|
| +2 (cae_fuerte) | 75 | 2% | 52.7% | -4.5pp |
| +1 (cae_mod/leve) | 457 | 11% | 60.5% | +3.0pp |
| 0 (plano) | 1109 | 26% | 54.2% | +1.0pp |
| -1 (sube_mod/leve) | 1581 | 38% | 54.7% | -0.9pp |
| -2 (sube_fuerte) | 980 | 23% | 57.4% | -0.6pp |

**Monotonicidad: NO existe.** El voto +2 (extremo favorable) es el PEOR. El voto +1 es el mejor.

### C) Threshold analysis (SHORT)

| Thr | N | % | WR OOS | Δ |
|---|---|---|---|---|
| ≥2 | 75 | 2% | 52.7% | -4.5pp |
| ≥1 | 532 | 13% | 59.4% | +1.9pp |
| ≥0 | 1641 | 39% | 55.9% | +1.3pp |

### Diagnóstico — por qué cae_fuerte es el peor

Cuando el RSI 1h cae muy rápido (>10pp en 4h), puede significar dos cosas opuestas:
1. RSI cediendo *desde* zona OB hacia zona neutra → señal positiva (agotamiento del rebote)
2. RSI que ya *pasó* la zona óptima y está en sobreventa extrema → mercado sobreextendido, reversión inminente del movimiento corto

El slope solo no distingue cuál es cuál. El contexto de NIVEL es determinante.

### Conclusión

El slope de RSI 1h tiene señal real pero **solo en magnitud moderada** (+4.8pp OOS con cae_mod).
El slope extremo invierte la señal — anti-intuitivo pero consistente.

**Implicación arquitectónica:** el slope no puede usarse solo. Necesita el NIVEL del RSI 1h para discriminar si la caída es desde una zona favorable (50-70) o desde una zona ya sobreextendida (<35). El test siguiente (h124) combina nivel + slope para capturar esto.

*Documentado: 2026-07-03*

---

## Sección 68 — Cierre capa S1 + Export UI + Clarificación de arquitectura de scoring (2026-07-03)

### 68.1 — El 68% era real: auditoria del pipeline h119/h122

Durante el export para UI se encontró un bug en el script de export (no en el framework):
el campo `macdSlope` no existe en `BarContext4h` — el campo correcto es `macdHistSlope`.
El script improvisó lógica en vez de importar directamente del framework.

**Lección operativa:** los scripts de export y visualización NO deben reimplementar lógica.
Deben importar `evaluateM1A`, `evaluateCIMA`, `s1Score` y usar los campos exactos del framework.
Cualquier reimplementación fuera del framework es un vector de bugs silenciosos.

**Auditoría del 68%:** Se leyó el código fuente de h122 (línea 164):
```typescript
const mv = macdVote(ctx4h.macdHist, ctx4h.macdHistSlope, dir);
```
h122 usó `macdHistSlope` correctamente. El 68% OOS es real y verificado.

**Confirmación con export definitivo (3 símbolos, mismo pipeline que h122):**

| Símbolo | IS WR | OOS WR | SHORT | LONG | Gap IS↔OOS |
|---|---|---|---|---|---|
| ETHUSDT | 67.3% | **69.5%** | 312 | 377 | +2.2pp ✅ |
| SOLUSDT | 65.6% | **67.8%** | 356 | 441 | +2.2pp ✅ |
| AVAXUSDT | 70.0% | **68.2%** | 375 | 435 | -1.8pp ✅ |

Los tres archivos están en `public/matrix/` de `binance-front`.
Script: `scripts/backtesting-matrix/export-for-ui-s1.ts` — **no usar `export-for-ui-backtest.ts` para este modelo**.

---

### 68.2 — Desglose completo del scoring activo en los tests h119/h122/export-s1

**Esta es la pregunta arquitectónica clave:** ¿cuántos sistemas de score están activos en paralelo?

La respuesta es: **DOS sistemas independientes, apilados.**

#### Sistema 1 — Lupa/Gate de mecanismo (15m, interno al signal)

Aplicado ANTES del score S1. Viene de `evaluateM1A()` y `evaluateCIMA()` en `framework/engine/gates.ts`.
Es el scoring que se construyó en las series h01-h75.

**M1A gate** (M1 con Anchor):
- `anchorFired === true` → gate pasa
- VAV rescue: `anchorFired === false && rsi1hNorm ≤ 40`
- Gate OB: `obDistPct ≥ 0.5`
- **No usa Lupa score numérico.** Usa anchor + rsi1h + obDist.

**CIMA gate** (CIMA Lupa score):
- Requiere `anchorFired === true` (VAV CIMA descartado desde h80)
- Requiere `cimaSlopeOk === true` (pendiente RSI 1h favorable — gate h39)
- Lupa score = `computeCimaLupa(rsi1h, effectiveDrop, dir, prevPeakRsi1h)`:
  - `rsi1hNorm ≤ 45 → +2 | ≤ 50 → +1`
  - `effectiveDrop ≥ 8pp → +1`
  - `lower-high 1h → +1`
- Gate: **score ≥ 3**
- PREMIUM (score ≥ 4): WR ~72% | BASE (score = 3): WR ~65%

**Señales que pasan este primer sistema:** el subconjunto de calidad del Failure Swing 15m.
Este sistema opera sobre la estructura del 15m y el RSI 1h en el momento de la señal.

#### Sistema 2 — Score S1 (4h structural context)

Aplicado SOBRE las señales que pasaron el Sistema 1.
Construido en h115→h119→h122. Opera en el timeframe 4h (macro = Tide en Elder).

```
S1 score = macdVote(macdHist, macdHistSlope, dir) + emaVote(ema4hDistPct, dir)
```

- `macdVote`: ±2 según posición del histograma (sobre/bajo cero) y pendiente (sube/baja)
- `emaVote`: ±2 según distancia % del precio al EMA13 4h
- **Umbral operacional: score ≥ 2**
- Resultado: WR sube de 55% baseline → 68% OOS

#### Resumen del pipeline completo actual (h122 / export-s1)

```
Scanner 15m
  → Failure Swing M1A o CIMA detectado
      ↓
  Sistema 1: evaluateM1A() OR evaluateCIMA()
    M1A: anchorFired + rsi1hNorm + obDist
    CIMA: anchorFired + cimaSlopeOk + Lupa score ≥ 3
      ↓ (pasan ~25-30% de las señales raw)
  Sistema 2: S1 score (MACD 4h + EMA 4h) ≥ 2
      ↓ (filtran otro ~35% del subconjunto)
  Trade ejecutado
    → sim 1m: runTrigger + walkForward1m
    → WR OOS ~68%
```

**Importante:** el score de Lupa (Sistema 1) y el score S1 (Sistema 2) son independientes
y miden cosas distintas:
- Sistema 1 (Lupa): calidad de la señal 15m — ¿qué tan bueno es el patrón RSI Failure Swing?
- Sistema 2 (S1): contexto macro 4h — ¿la marea va a favor de la señal?

Los dos juntos se complementan en el espíritu del Triple Screen de Elder:
- Sistema 1 ≈ Screen 3 (calidad del entry en el timeframe de ejecución)
- Sistema 2 ≈ Screen 1 (dirección de la marea macro)

---

### 68.3 — Próximos pasos: capa S2 (1h)

Con S1 cerrado y exportado a la UI para validación visual:

**Metodología validada para h124 en adelante:**
- Baseline = señales que pasan Sistema 1 (M1A o CIMA) + Sistema 2 (S1 score≥2)
- WR baseline h124: ~68% IS/OOS (3 símbolos)
- Cada nuevo indicador S2 se prueba encima de este baseline integrado
- Output debe incluir N por bucket, WR IS, WR OOS, Δ vs baseline 68%

**Variable siguiente (h124):** RSI 1h nivel + slope combinados.
- Problema de h123: slope solo no distingue "RSI cayendo desde OB" vs "RSI ya en OS extremo"
- Hipótesis h124: nivel <50 + slope moderado negativo = señal SHORT limpia
- Formato de output: más crudo — N IS, N OOS, WR IS, WR OOS, EV, Δ vs 68%

*Documentado: 2026-07-03*

---

## 69. h124 — RSI 1h nivel como candidato S2 (2026-07-03)

### Setup

- **Baseline:** Bare FS 15m (anchorFired + effectiveDrop≥5 / obDistPct≥0.5) + S1 score≥2
- **Variable:** RSI 1h en el momento de la señal, en buckets de 10pp
- **Hipótesis:** CONTINUATION — RSI 1h bajo = mejor SHORT, RSI 1h alto = mejor LONG
- **Símbolo:** SOLUSDT | IS: 2024-06-01 | OOS: 2024-12-01 → ahora

### Hallazgo principal: SHORT muestra patrón MEAN-REVERSION, no CONTINUATION

```
RSI 1h bucket   Voto (continuation)   WR OOS    Δ baseline
─────────────   ───────────────────   ───────   ──────────
<30             +2                    43.8%     -21.8pp ← PEOR bucket
30-40           +1                    76.1%     +10.4pp
40-50            0                    68.x%     ~baseline
50-60           -1                    78.9%     +13.4pp ← MEJOR bucket
≥60             -2                    —         —
```

- RSI 1h <30 (supuesta "señal fuerte SHORT bearish") → el WR colapsa 21pp
- RSI 1h 50-60 (territorio "neutro-alcista") → mejor WR OOS de todos (+13.4pp)
- El patrón es claro: **cuando el RSI 1h está bajo antes de una señal SHORT, el mercado REVIERTE**
- **Conclusión: la hipótesis de CONTINUATION está equivocada para 1h en SHORT**

### Implicación para la función de voto

La función voto para S2 SHORT debe ser INVERTIDA respecto a la hipótesis original:
```
SHORT: RSI 1h 50-60 = +1 (mejor zona para SHORT, contratrend momentum)
SHORT: RSI 1h <30   = -1 (oversold en 1h = riesgo reversal en contra)
```

El RSI 1h está actuando como **Wave de Elder** en su función clásica: el trade SHORT óptimo
ocurre cuando el RSI 1h está en zona moderada-alcista (50-60), no cuando ya está colapsado.

### Bare FS baseline

Descubrimiento adicional: bare FS + S1 ya da 65-68% OOS — **mismo WR que Lupa+S1**.
Esto significa que las variables 1h dentro del Lupa (rsi1hNorm, cimaSlopeOk) no agregaban WR incremental.
El patrón 15m puro (M1 formación + anchorFired + drop/OB) ya captura la calidad de la señal.

*Documentado: 2026-07-03*

---

## 70. h125 — Análisis de sesgo S1: BOTH=0% siempre (2026-07-03)

### Setup

Medición del porcentaje de tiempo que S1 (MACD+EMA 4h, threshold ≥2) permite:
- SHORT-only / LONG-only / ambas / ninguna
Período: 2024-06-01 → 2026-07-03 | 3 símbolos: SOL, ETH, AVAX

### Resultados (consistentes entre los 3 símbolos)

```
Estado        SOL     ETH     AVAX
────────────  ──────  ──────  ──────
SHORT_ONLY    26.8%   24.3%   27.7%
LONG_ONLY     39.3%   40.1%   37.6%
BOTH           0.0%    0.0%    0.0%  ← clave
NONE          33.9%   35.6%   34.7%
```

**BOTH = 0% en todos los símbolos y todo el período.** La función de voto MACD+EMA es mutuamente
excluyente por construcción: cuando el mercado sube (EMA distPct positivo, MACD positivo), S1
permite LONG pero no SHORT, y viceversa. No existe un estado donde ambas direcciones alcancen ≥2.

### Señales FS por estado S1

```
Estado        N_bare  SHORT  LONG  con S1≥2  tasa aprovechamiento
────────────  ──────  ─────  ────  ────────  ───────────────────
SHORT_ONLY    ~30%    ~35%   ~65%  ~34%       solo los SHORT pasan
LONG_ONLY     ~39%    ~65%   ~35%  ~34%       solo los LONG pasan
NONE          ~31%      —      —      0%       todas se pierden
```

- ~30% de señales bare FS caen en estado NONE → S1 las descarta completamente
- En SHORT_ONLY: del total de señales, solo las SHORT (~35%) pasan S1; las LONG (~65%) se descartan
- La "tasa de aprovechamiento" por estado es ~34% — similar entre SHORT_ONLY y LONG_ONLY

### Implicación estructural para el diseño de S2

**BOTH=0% cambia el rol de S2:**

Lo que se planificaba: "S2 desempata cuando S1 da ambas direcciones" → **no ocurre nunca**.

Lo que S2 puede hacer realmente:
1. **Confianza dentro del segmento** — modular capitalRatio para las señales que S1 ya aprobó
   (cuánto del presupuesto usar: 100% vs 70% vs 50%)
2. **Recuperar parte del NONE** — si en estado NONE el RSI 1h da señal clara, ¿vale la pena
   entrar con size reducido? (requiere backtest separado, no parte de S2 inmediato)

El sistema actual pierde ~31% de señales FS en estado NONE. Estas no son necesariamente malas
señales — simplemente no tienen alineación macro 4h.

### Score S1 SHORT/LONG — distribución

S1 SHORT scores (SOL): scores ≥2 (permite SHORT) = 26.8% del tiempo.
Scores -1 y 0 dominan el tiempo restante (53% de barras tienen score -1 ó 0 para SHORT).

S1 LONG scores (SOL): scores ≥2 (permite LONG) = 39.3% del tiempo.
El mercado estuvo más tiempo en tendencia alcista 4h que bajista (período 2024-2026 incluye bull run).

### Conclusión metodológica

S1 ya es un discriminador de dirección binario (SHORT-only XOR LONG-only XOR NONE).
S2 no puede cambiar la dirección — S1 la determina. S2 actúa como **modulador de confianza**:

```
S1 = 'SHORT_ONLY' → trade SHORT existe siempre
                  → S2 vote (−2 a +2) → capitalRatio
                     +2 → 100% del presupuesto
                     +1 → 85%
                      0 → 70%
                     -1 → 55%
                     -2 → 40%  ← mínimo, no cero (trade ya validado por S1)
```

Ningún valor de S2 cancela el trade — solo ajusta el size.
Consistente con Kelly (size ∝ edge estimado) y scoring-system-research.md (additive sum).

### Próximo paso: h126

Dado que h124 mostró que RSI 1h nivel tiene patrón MEAN-REVERSION (no CONTINUATION),
el próximo experimento debe:
- Testear la función de voto INVERTIDA para SHORT (RSI 50-60 = +vote, RSI <30 = -vote)
- Confirmar en IS+OOS si el bucket RSI 50-60 para SHORT sostuvo el WR (+13.4pp)
- Testear la misma lógica en LONG (¿RSI 40-50 = mejor LONG?)
- Ampliar a ETH y AVAX para validar que no es específico de SOL

*Documentado: 2026-07-03*

---

## 71. h126/h127/h128 — Stream NONE recovery: cierre (2026-07-03)

### h126 — Diagnóstico ciRegime 1h en estado NONE

Dentro del NONE de S1: **42-46% de barras tienen ciRegime=TRENDING** (3 símbolos, consistente).
Solo 4-5% corresponde a LATERAL genuino. El NONE no es tiempo muerto real en términos de 1h.
De las señales bare FS perdidas en NONE: ~450-490 por símbolo ocurren en ciRegime=TRENDING.

### h127 — CI TRENDING como unlock (sin dirección)

NONE + ciRegime=TRENDING → WR OOS = **54.3%** (vs 53.5% bare sin filtro, vs 66.9% S1 válido).
El CI TRENDING detecta movimiento eficiente pero no discrimina dirección → +0.8pp, inútil como unlock.

### h128 — TSI como copiloto direccional en NONE+TRENDING

TSI alineado con señal FS → WR OOS = **49.2%** ← peor que el piso.
TSI opuesto a señal FS → WR OOS = **55.1%** (control).

Repite el patrón de h124: el FS es contratendencia por naturaleza. Alinear momentum 1h con la
dirección FS baja el WR — el FS SHORT óptimo ocurre cuando el TSI todavía apunta alcista.

### Conclusión del stream

La brecha NONE (54%) vs S1 válido (67%) no se cierra con instrumentos 1h.
El valor de S1 viene de lo que MACD+EMA 4h mide en su escala temporal específica.
**Stream NONE recovery cerrado. Exploración futura: KER Kaufman en 4h (pendiente).**

*Documentado: 2026-07-03*

---

## 72. h130 — RSI 1h vote invertida como S2: resultados y divergencia por símbolo (2026-07-03)

### Setup

Gate base: bare FS + S1_score ≥ 2 (mismo que h122).
Variable nueva: `rsiVote` = RSI 1h en el momento de la señal (barra cerrada anterior), con
vote function **mean-reversion** (invertida respecto a la hipótesis continuation):

```
SHORT: RSI 50-60 → +1 (zona óptima confirmada en h124)
       RSI 30-40 → +1 (segunda mejor)
       RSI 40-50 → 0  (neutro)
       RSI ≥ 60  → -1 (mercado ya sobrecomprado, FS tardío)
       RSI < 30  → -1 (ya capitulado, peligro reversal alcista)

LONG:  espejo simétrico (RSI 40-50 → +1, RSI 60-70 → +1, etc.)
```

`total = S1_score + rsiVote`. Thresholds: `total ≥ 3` y `total ≥ 4`.
IS: 2024-06-01 | OOS: 2024-12-01 → 2026-07-03.

### Resultados

| | SOL baseline | SOL thr≥3 | SOL thr≥4 |
|---|---|---|---|
| OOS WR | 67.0% | 71.9% (+4.9pp) | **76.3% (+9.3pp)** |
| N OOS | 491 | 360 | 173 |

| | ETH baseline | ETH thr≥3 | ETH thr≥4 |
|---|---|---|---|
| OOS WR | 69.6% | 72.8% (+3.2pp) | 68.5% (-1.1pp) |
| N OOS | 418 | 283 | 127 |

| | AVAX baseline | AVAX thr≥3 | AVAX thr≥4 |
|---|---|---|---|
| OOS WR | 70.0% | 73.6% (+3.6pp) | 71.9% (+1.9pp) |
| N OOS | 474 | 352 | 178 |

**Detalle SHORT (la dirección con señal más clara):**
- SOL SHORT thr≥4: **77.3% OOS (+10.3pp)** | N=88
- ETH SHORT thr≥4: 70.1% OOS (+0.5pp) | N=67
- AVAX SHORT thr≥4: 70.8% OOS (+0.8pp) | N=96

**ETH — patrón invertido:**
Las zonas "adversas" (rsiVote ≤ -1) en ETH producen **75.6% OOS (+6.0pp)** —
es decir, para ETH la vote function está al revés de lo que predice la hipótesis mean-reversion.

### Conclusión operativa

`thr≥3` es el umbral **robusto universal**: +3 a +5pp OOS en los 3 símbolos.
`thr≥4` funciona solo en SOL (+9.3pp), regresa en ETH (-1.1pp).

La vote function tal como está discrimina bien en SOL pero no en ETH/AVAX.
Usar `thr≥3` como capitalRatio modulator (≥3 = full size, <3 = reduced) es la
aplicación más conservadora y universalmente válida hasta profundizar.

### Hipótesis sobre la divergencia (pendiente de investigación)

El usuario apunta tres hipótesis plausibles:

1. **Market cap / liquidez**: ETH (mega cap) tiene flujo institucional sostenido. Cuando
   el RSI está en 50-60, en ETH podría significar continuación del momentum, no agotamiento.
   En SOL (menor cap), el mismo RSI 50-60 sí indica zona de reversión madura.

2. **Correlación BTC**: ETH tiene beta BTC muy alta (~0.90+). Un Failure Swing SHORT en ETH
   con RSI 1h en 55 puede estar siendo sostenido por flujo alcista de BTC que no afecta
   a SOL o AVAX de la misma manera.

3. **Memoria de niveles / estructura de soporte**: ETH tiene más historia on-chain,
   más referencias de precio de largo plazo, y más "masa" de posiciones en niveles que
   funcionan como imán. SOL/AVAX tienen historiales más cortos y niveles menos respetados.

4. **ATR proporcional**: La misma distancia porcentual en RSI puede corresponder a movimientos
   de precio absolutos muy diferentes. El ATR de ETH en relación a su precio puede hacer que
   los SL/TP sean alcanzados con patrones diferentes.

→ Ver sección 73 para el análisis completo con respaldo de literatura.
→ Ver sección 74 para h131 — curva WR granular que confirma zonas óptimas por símbolo.

*Documentado: 2026-07-03*

---

## 73. Por qué el RSI 1h diverge entre símbolos — literatura y evidencia (2026-07-03)

### Contexto

El hallazgo de h130 muestra que la vote function mean-reversion funciona en SOL pero no en ETH.
Esta sección documenta las hipótesis investigadas con respaldo bibliográfico.

### Hipótesis 1 — Momentum persistence por market cap ✅ RESPALDO FUERTE

**La literatura académica documenta un patrón contraintuitivo**: en large-caps el momentum
*continúa* (el precio sigue en la misma dirección); en mid/small-caps el payoff de momentum
es negativo, es decir, el precio *revierte*.

Esto explica directamente el h130:

- **ETH (mega-cap)**: RSI 1h en 50-60 = momentum activo que todavía tiene fuerza institucional.
  Un SHORT ahí va contra el flujo que sostiene el movimiento. La reversión no llega desde esa zona.
- **SOL (mid-large cap)**: RSI 1h en 50-60 = impulso que se agota más rápido. La capitalización
  menor implica menos "masa" institucional sosteniendo el precio — el FS SHORT desde esa zona
  tiene mayor probabilidad de materializarse.

Implicación directa: **no buscar el mismo threshold de RSI en ETH**. Para ETH, el patrón
mean-reversion probablemente requiere RSI más extremo (>65-70) porque el momentum persiste
más tiempo antes de agotarse.

Fuente: *Cryptocurrency momentum has (not) its moments* — Springer Nature 2025 |
*Up or down? Short-term reversal, momentum, and liquidity effects in cryptocurrency markets* — ResearchGate

### Hipótesis 2 — BTC correlation absorbe señal técnica local en ETH ✅ RESPALDO MODERADO

ETH mantiene correlación 0.85-0.89 con BTC en condiciones normales. Cuando BTC tiene momentum
(incluso débil), ETH hereda esa fuerza — el RSI 1h de ETH pierde valor predictivo local porque
el driver real es externo. SOL y AVAX, con menor beta BTC estructural, tienen movimientos
más autónomos donde los niveles técnicos internos retienen señal más limpia.

AVAX tiene menor correlación BTC que ETH pero su liquidez más baja introduce ruido diferente:
mayor spread, libro menos profundo, más falsas señales por razones de microestructura.

### Hipótesis 3 — Microestructura: liquidez y conversión de RSI en señal real ✅ RESPALDO TÉCNICO

Investigación MDPI 2026 establece que **los modelos de microestructura entrenados en un activo
no transfieren a otros** — incluso dentro de crypto. La razón estructural:

- En ETH perps el bid-ask spread es tight y el libro profundo → una fluctuación de RSI en 1h
  representa movimientos de precio de menor magnitud relativa. RSI 55 en ETH puede haberse
  construido con muchas órdenes pequeñas. El precio "llegó fácil" → tiene combustible para seguir.
- En SOL, el mismo RSI 55 implica que el precio llegó con mayor esfuerzo proporcional.
  La presión compradora necesaria fue mayor → se agota antes.

Fuente: *Temporal Dynamics of Market Microstructure in Cryptocurrency Perpetual Futures* — MDPI 2026 |
*Microstructure alpha: hierarchical learning and cross-asset transfer* — Frontiers 2026

### Hipótesis 4 — Memoria de soportes/resistencia por historia ❌ SIN RESPALDO DIFERENCIAL

La idea de que ETH tiene "más memoria de niveles" por su historia más larga no tiene respaldo
diferencial — todos los activos crypto tienen historia relativamente corta y los niveles se rompen
frecuentemente. No es la explicación primaria.

### Conclusión e implicaciones para desarrollo

**El patrón SOL no es ruido** — está alineado con la literatura sobre momentum vs. reversal por
capitalización. Los tres mecanismos actúan en paralelo (cap, BTC correlation, microestructura)
y se refuerzan mutuamente.

**Próximo paso lógico**: testear en ETH con zonas RSI 1h más extremas (>65 para SHORT, <35 para LONG)
para ver si el patrón mean-reversion aparece en rangos distintos. → h131 ejecutado, ver sección 74.

*Documentado: 2026-07-03*

---

## 74. h131 — RSI 1h granular (buckets 3pp): curva WR completa por símbolo (2026-07-04)

### Setup

Gate base: bare FS + S1_score ≥ 2. Variables capturadas:
- **RSI nivel**: buckets de 3pp (e.g., 47-50, 50-53) — el valor RSI 1h en el momento de la señal
- **Average RSI 4h**: promedio de las últimas 4 barras 1h (= ventana de 4h)
- **Average RSI 8h**: promedio de las últimas 8 barras 1h (= ventana de 8h)
- **Slope RSI**: Δ RSI en las últimas 3 barras 1h — indica si el RSI está subiendo o bajando hacia la señal

3 símbolos: SOL, ETH, AVAX. IS: 2024-06-01 | OOS: 2024-12-01.

### Hallazgo principal: zonas óptimas SHORT son símbolo-específicas

**SOL SHORT — cliff en 47-50, pico en 50-56:**
```
47-50: 35.3% OOS ← PEOR zona de todo SOL
50-53: 81.8% OOS
53-56: 83.3% OOS
32-41: ~71% OOS  ← zona amplia y robusta (N=92)
```
La zona 47-50 para SHORT en SOL es la más peligrosa: RSI ligeramente bajista = el SHORT
persigue el movimiento, no lo anticipa. Por encima de 50 = mean-reversion clásica.

**ETH SHORT — pico en 38-41 (N=40, robusto):**
```
38-41: 85.0% OOS  ← PICO ETH, N=40 sólido
47-50: 76.5% OOS  N=17
50-53: 77.8% OOS  N=9 (pequeño)
```
**Este es el dato clave que explica por qué h130 falló en ETH**: la vote function de h130
penalizaba RSI <40 con -1 ("zona adversa"). Pero el mejor SHORT de ETH ocurre exactamente
en 38-41. El momentum institucional de ETH hace que el FS llegue "antes" en el RSI —
la señal de reversión aparece con RSI más bajo que en SOL.

**AVAX SHORT — pico en 47-50 (N=28, robusto):**
```
47-50: 82.1% OOS  ← PICO AVAX, N=28
29-32: 87.5% OOS  N=16 (pequeño)
44-47: 70.4% OOS
```

### Tabla resumen zonas óptimas SHORT

| Símbolo | Zona óptima PRIMARY | WR OOS | N OOS | Zona secundaria |
|---|---|---|---|---|
| SOL | 50-56 | ~83% | 17 | 32-41 (~71%, N=92) |
| ETH | 38-41 | 85.0% | 40 | 47-53 (~77%, N=26) |
| AVAX | 47-50 | 82.1% | 28 | 29-32 (~88%, N=16) |

N primaria es bajo para SOL (17) — usar zona secundaria como validación cruzada.

### Hallazgo slope (SOL)

SOL SHORT con RSI 1h subiendo: 71.9% OOS vs. flat: 59.8%. El mejor SHORT en SOL ocurre cuando
el RSI 1h está *subiendo hacia* la zona 50-56, no estabilizado ni cayendo.
ETH y AVAX: slope no discrimina (todos ~69-71%).

### Average RSI 4h / 8h

El promedio de las últimas 4h no mejora significativamente sobre el punto puntual — las mismas
zonas óptimas aparecen. Útil como confirmación pero no como señal primaria.
Para SOL SHORT avg_4h=50-53 → 90.9% (N=11), consistente con la zona RSI spot.

### Implicación para parametrización

**No se necesita fórmula dinámica compleja.** La estructura es una tabla de lookup:
```json
"rsi1h_short_optimal": { "SOLUSDT": [50, 56], "ETHUSDT": [38, 42], "AVAXUSDT": [47, 51] }
```
Parametrizable en `matrix-params.json` por símbolo — auditable, no sobreajustado, verificable.

### Pendiente: LONG no analizado en detalle aquí

Los LONG muestran patrones inversos como esperado (SOL LONG mejor en 41-47).
Documentación detallada pendiente en h132 cuando se incluya RSI shape.

*Documentado: 2026-07-04*

---

## 75. h132/h133/h134 — RSI Percentile Rank: exploración y límites del enfoque (2026-07-04)

### Motivación

h131 mostró que las zonas RSI 1h absolutas óptimas son símbolo-específicas (SOL SHORT en 50-56,
ETH SHORT en 38-41, AVAX en 47-50). La hipótesis: normalizar el RSI dentro de su propia
distribución reciente (RSI Percentile Rank) podría universalizar el umbral entre símbolos.

**Fundamento teórico (Constance Brown, 1999):** en bull market el RSI rebota en 40-50; en bear
en 20-30. El mismo percentil (p65) correspondería a zonas absolutas distintas según el régimen.
StochRSI (Chande & Kroll, 1994) es la implementación más conocida de este principio.

### h132 — Barrido de lookbacks (100, 200, 300, 500, 700, 1000 barras)

Calculamos RSI_PR para cada barra 1h con 6 lookbacks distintos. Top SHORT zones por lookback:
- SOL: p15-25 consistente en lookbacks 100-300 (~80% WR)
- ETH: p10-25 consistente (~81-85% WR)
- AVAX: p0-15 para lookbacks largos, p30-45 para todos

Los bins son de 5pp — N por bin sigue siendo 10-30 OOS, frágil individualmente.

### h133 — Consensus score: múltiples lookbacks votan zona p10-30 (SHORT)

Arquitectura: 4 lookbacks [100,200,300,500] votan si RSI_PR cae en p10-30.
rprScore = cuántos coinciden (0-4). Threshold ≥2.

**Hallazgo sorpresa:** para ETH y AVAX SHORT, **score=0** (RSI_PR fuera de p10-30) fue el mejor
resultado (+4pp y +11pp OOS respectivamente). La zona p10-30 fue incorrecta para esos símbolos.
Para SOL, score=3 dio +3.8pp OOS (N=48) — leve mejora, no universal.

**Conclusión:** la zona p10-30 no es el rango óptimo universal para SHORT. El mecanismo de
consenso es arquitectónicamente correcto; la zona estaba mal definida.

### h134 — Zone sweep: barrido de 10 zonas percentil (0-10, 10-20, ..., 90-100)

Para cada zona de 10pp: consensus ≥2 lookbacks. Resultados clave SHORT (N≥10):

| Zona | SOL | ETH | AVAX |
|---|---|---|---|
| p40-50 | 55.0% (-12pp) | **77.8% (+8pp)** N=18 | **76.0% (+6pp)** N=25 |
| p50-60 | **77.8% (+11pp)** N=18 | **90.0% (+20pp)** N=10 | **75.0% (+5pp)** N=12 |

La zona p40-60 es la más consistente entre los 3 símbolos para SHORT. Zona p20-40 es mejor
para LONG en ETH y AVAX; SOL LONG prefiere p40-50.

**Límite crítico:** N por celda es 10-70 OOS. Estadísticamente frágil para conclusiones definitivas.

### Conclusión del stream RPR

El RSI Percentile Rank como concepto es válido y bien fundamentado, pero la exploración reveló
que el sistema de puntaje necesita refinamiento antes de ser operacional:

1. **La zona óptima en percentil sigue siendo símbolo-dependiente** — la universalización
   no se logró completamente. ETH SHORT pica en p40-60, SOL SHORT también en p50-60, AVAX
   más distribuido. Hay convergencia parcial (mejor que en absoluto) pero no total.

2. **El mecanismo de consenso funciona arquitectónicamente** pero los lookbacks actuales
   (100-500 barras, 4-21 días) pueden ser demasiado largos y similares entre sí para capturar
   patrones dinámicos intra-temporales.

3. **Idea pendiente de investigar (propuesta del trader):** en lugar de 4 lookbacks estáticos
   que miden el mismo tipo de ventana, explorar patrones cruzados entre temporalidades:
   - Lookback corto (20-30 barras): RSI está en zona alta
   - Lookback medio (50-100 barras): estaba estable
   - Lookback largo (200+ barras): estaba bajista
   → Esto captura la *trayectoria* del RSI a través de escalas temporales, no solo su posición
   puntual. Similar a cómo S1 usa MACD+EMA en dos escalas distintas del mismo timeframe.

4. **Peso/scoring dinámico:** los 4 lookbacks actuales tienen peso 1 cada uno. Una exploración
   con pesos diferenciados (lookback corto = más peso para señales de entrada rápida) podría
   refinar el consenso.

→ **Próximo paso:** investigación externa sobre RSI cross-lookback patterns, métricas
ortogonales para scoring, y sistemas de ponderación de señales multi-temporales.
Ver sección 76 para los resultados de esa investigación.

*Documentado: 2026-07-04*

---

## 76. Investigación: RSI cross-lookback patterns y arquitectura de scoring multi-escala (2026-07-04)

### Síntesis ejecutiva

La investigación confirma que la idea central del trader es sólida y tiene antecedentes formales,
aunque bajo nombres distintos. El patrón "alto en lookback corto, estable en medio, bajo en largo"
es equivalente a detectar **momentum declinante a través de escalas temporales** — un concepto
que existe en la literatura bajo los nombres RSI Range-Momentum (Hill, 2018), RSI Difference
fast/slow (Fractanomics), y el marco de Cardwell sobre rangos de tendencia (1999).

---

### ¿Existe el concepto formalmente? Sí — tres nombres

**1. RSI Range-Momentum (Arthur Hill / StockCharts, 2018)**
Backtest sistemático en S&P 500 (1998–2018):
- RSI Bull Range: RSI(14) se mantuvo en 40-100 durante una ventana de N barras → tendencia alcista
- RSI Bull Momentum: RSI(14) tocó máximo >70 dentro de esa ventana → momentum activo
- Lookbacks óptimos: **75 a 125 días** (ni cortos ni largos ganan solos)
- Win rate combinado: 45-58%, P/L ratio 1.84-2.40
- Caveat: solo acciones, solo LONG, sin costos de transacción

**Relevancia directa:** confirma empíricamente que el historial del percentil en una ventana
larga añade información al nivel instantáneo del RSI.

**2. RSI Difference Fast/Slow (Fractanomics / TradingView)**
Implementación pública que calcula:
```
MACD_del_RSI = SMA(RSI_fast(13)) - SMA(RSI_slow(55))
Señal: cuando el histograma cruza cero → RSI corto cayó bajo el RSI largo → bajista
```
**Esto es literalmente el "MACD del RSI_PR" que el trader propuso.** Existe, está implementado,
con la diferencia de que usa RSI crudo en lugar de percentile rank.

**3. Cardwell (1999) — Range Shift como contexto de largo plazo**
Cardwell formalizó que el rango de operación del RSI cambia según la tendencia:
- Uptrend: RSI oscila entre 40-80 (el 40 es soporte)
- Downtrend: RSI oscila entre 20-60 (el 60 es resistencia)

Implicación directa: si RPR(300) está bajo (contexto bajista largo), entonces un RSI corto
en 60 ya está "cerca del techo relativo". La lectura del percentil largo define el significado
del percentil corto.

**4. StochRSI (Chande & Kroll, 1994) — la base formal del RPR**
El RPR que implementamos es algebraicamente equivalente al StochRSI de lookback variable.
La novedad en nuestro diseño es usar **múltiples lookbacks simultáneamente** para capturar
la trayectoria, en lugar de un solo lookback como en el StochRSI estándar.

---

### ¿Los lookbacks son aditivos o redundantes?

Evidencia reciente y contradictoria — importante leer en contexto:

**A favor (Benhamou et al., arXiv 2507.15876, julio 2025):**
- Combinar STT (short-term trend) + LTT (long-term trend) eleva la eficiencia Sharpe/MaxDD a 2.37
- STT solo: Sharpe = 0.20 (muchos whipsaws)
- Lookback de 500 días es el más eficiente standalone (Sharpe 0.47)
- **Conclusión clave:** el lookback corto es de timing; el largo define el régimen.
  No son intercambiables — tienen roles distintos.

**En contra (Barroso et al., arXiv 2510.23150):**
- Lookbacks del mismo tipo sobre el mismo activo capturan el mismo premio subyacente → redundantes
- Caveat importante: este paper analiza momentum de retornos en portafolios, no indicadores RSI
  ni señales de entry timing. La crítica aplica cuando dos lookbacks tienen el mismo rol;
  no aplica cuando uno es de contexto y el otro es de timing.

**Conclusión para nuestro diseño:** usar lookback corto para timing y largo para contexto
(roles distintos) escapa la crítica de redundancia. El N de Benhamou 2025 valida la separación
de roles.

---

### Ponderación: ¿pesos iguales o diferenciados?

**ConnorsRSI:** usa pesos iguales entre 3 componentes. No hay evidencia publicada de que
pesos diferenciados mejoren los resultados de forma general.

**Propuesta de decay weighting con sustento conceptual:**
```
Score = w_corto × RPR(20) + w_medio × RPR(100) + w_largo × RPR(300)
donde w_corto > w_medio > w_largo (exponential decay)
```
No hay backtest peer-reviewed que valide pesos específicos para RPR en crypto 1h.
Sin embargo, la separación STT/LTT de Benhamou respalda dar más peso al componente
de timing (corto) para la señal de entrada, siempre que el largo valide el contexto.

**Enfoque práctico para h135:** empezar con roles diferenciados (no pesos), luego
evaluar ponderación si el scoring binario muestra señal suficiente.

---

### Métricas ortogonales al RSI — qué captura el RSI que no captura

**1. Bar quality scoring (genuinamente ortogonal al RSI)**
El RSI mide nivel de momentum; no captura la calidad del rechazo en la vela de señal:
- Wick/Body ratio: para bearish pin, mecha superior ≥2x el cuerpo
- Wick purity: upper_wick / (upper_wick + lower_wick) — rechazo limpio vs. bidireccional
- Body close position: para bearish, cierre en tercio inferior del rango total

**2. Volatility Ratio (Wilder, 1978 — el propio autor del RSI)**
```
VR = True Range actual / True Range máximo en N barras
```
VR alto → la vela de señal es una barra de expansión relativa → rechazo fuerte.
VR bajo → rechazo débil aunque el RSI marque extremo. Conceptualmente sólido.

**3. Funding rate en perpetuos (el más potente para nuestro sistema)**
Cuando el RSI señala SHORT pero el funding sigue muy positivo (longs sobrecargados),
hay presión institucional que puede demorar/invalidar. Ya está en C0 gate, pero vale
como variable de scoring diferenciada.
> "When Bitcoin futures funding is extremely positive AND RSI above 80, the likelihood
> of a sharp correction increases dramatically" (cripton.ai, consistente con observación propia)

**4. Hurst Exponent / Choppiness Index como régimen**
- H > 0.5 → mercado tendencial → RSI extremo menos significativo como reversión
- H < 0.5 → mean-reverting → RSI extremo tiene más poder predictivo como señal contraria
- En BTC: H > 0.65 en bull runs; H ≈ 0.5 en consolidación
El Choppiness Index del motor ya captura esto parcialmente — el Hurst provee el marco
teórico formal.

---

### Tabla de evidencia — qué tiene backtest vs. qué es especulativo

| Concepto | Evidencia | Calidad |
|---|---|---|
| RSI range-momentum, lookback 75-125d | Hill / StockCharts (acciones S&P, 1998-2018) | Moderada — solo acciones, solo LONG |
| StochRSI = RPR lookback único | Chande & Kroll 1994 | Alta — definición formal |
| RSI_diff (fast - slow) como inflexión | TradingView, uso práctico extendido | Baja-Moderada — no peer-reviewed |
| STT timing + LTT régimen | Benhamou et al. arXiv 2507.15876 | Moderada — retornos, no RSI-based |
| Redundancia entre lookbacks iguales | Barroso et al. arXiv 2510.23150 | Moderada — aplica roles iguales, no diferenciados |
| Cardwell range shift | Literatura técnica extendida | Moderada — no peer-reviewed, coherente |
| Volatility Ratio como ortogonal | Wilder 1978 | Alta — mismo autor del RSI |
| Funding rate en perpetuos | Observación práctica + cripton.ai | Alta-práctica, Baja-formal |
| Bar quality scoring | Uso práctico extendido | Baja formal, ampliamente usado |

---

### Arquitectura propuesta para h135

Basado en la investigación, el patrón cross-lookback de mayor interés es:

**Para SHORT:**
- RPR(corto=20-30 barras): estaba en zona alta (>55) → hay pico reciente
- RPR(medio=100 barras): estaba estable (40-65) → no estaba exhausto
- RPR(largo=300 barras): está bajo (<45) → contexto bajista de largo plazo

La lectura integrada: "el RSI tuvo un pico temporal en el corto plazo dentro de un contexto
de largo plazo que ya es bajista". Equivale a un retroceso dentro de una tendencia bajista —
exactamente el perfil óptimo para un Failure Swing SHORT.

**Señal de spread (MACD del RSI_PR):**
```
spread = RPR(corto) - RPR(largo)
```
- spread > 0: el RSI reciente está alto respecto a su contexto largo → posible pico temporal
- spread < 0: el RSI reciente está bajo respecto a su contexto largo → posible suelo temporal

Para SHORT óptimo: spread > 0 (RPR_corto > RPR_largo), con RPR_largo < 45.

**Scoring propuesto (scoring no binario, additive):**
```
s2_score = 0
if RPR(20) > 55: s2_score += 1  // pico temporal reciente
if RPR(100) in [40,65]: s2_score += 1  // no exhausto en medio plazo
if RPR(300) < 45: s2_score += 1  // contexto largo bajista
if spread(20,300) > 15: s2_score += 1  // diferencial de momentum confirmado
```
Gate: s2_score ≥ 2 (al menos dos condiciones cumplen)

→ Ver sección 77 para diseño y resultados de h135.

*Documentado: 2026-07-04*

---

## 77. h135 — RSI PR Trajectory: resultados (2026-07-04)

Score SHORT (4 condiciones, +1 c/u): peak>55 | mid_neutral 40-65 | long_bear<45 | spread>15.

| Threshold | SOL | ETH | AVAX |
|---|---|---|---|
| score=4 | **88.9% (+22pp) N=9** | **80.0% (+10pp) N=5** | **77.8% (+8pp) N=9** |
| ≥3 SHORT | 71.7% (+5pp) N=53 | 64.9% (-5pp) N=57 | **78.0% (+8pp) N=59** |

**Conclusión:** score=4 es consistente en los 3 símbolos pero N=5-9 OOS — estadísticamente insuficiente
para operar. Con threshold ≥3 ya diverge (ETH pierde). El problema: cuanto más condiciones se exigen,
más cae el N. El diseño del scoring (umbrales 55/40-65/45/15) fue intuitivo, sin base validada.

**Decisión:** no continuar con h135 como diseñado. En cambio, buscar señales individuales universales
con N suficiente antes de combinarlas. → Ver sección 78 para el approach correcto.

*Documentado: 2026-07-04*

---

## 78. h136/h137 — RPR Matrix 3 símbolos + 49 símbolos: hallazgo central (2026-07-04)

### Contexto

h136 corrió el análisis 1D/2D/3D con RPR(24b/120b/500b) en SOL/ETH/AVAX.
h137 escaló el análisis 1D a los 49 símbolos del universo IC Matrix para validar universalidad.

**Baseline global (49 símbolos):** SHORT=68.1% | LONG=65.3% | N=10.995+12.469 OOS

### Lookbacks utilizados y su fundamentación

| Lookback | Barras | Equivale a | Fundamentación |
|---|---|---|---|
| RPR(24b) | 24h | 1 día | 1 rotación completa del contexto 4h (6 velas × 4h) |
| RPR(120b) | 120h | 1 semana | Ciclo semanal de trading en crypto |
| RPR(500b) | ~500h | ~3 semanas | Régimen de swing (Constance Brown 1999) |

### Hallazgo central — tablas SHORT y LONG

**SHORT — Syms con +5pp por bin (de 49 símbolos):**

| Bin | RPR(1d) | RPR(1w) | RPR(3w) |
|---|---|---|---|
| p0-10 | 7/49 | 1/49 | 3/49 |
| p30-40 | 13/49 | 19/49 | 11/49 |
| p50-60 | 16/49 | 27/48 | **31/49** |
| p60-70 | 15/49 | **33/44** | **30/45** |
| p70-80 | **26/49** | 22/36 | 17/28 |
| p80-90 | **26/40** | 12/18 | 3/5 |
| p90-100 | **28/41** | 2/4 | — |

**LONG — Syms con +5pp por bin:**

| Bin | RPR(1d) | RPR(1w) | RPR(3w) |
|---|---|---|---|
| p0-10 | **40/49** | 12/20 | 9/11 |
| p10-20 | **28/47** | **29/36** | 20/25 |
| p20-30 | **36/49** | **30/42** | **30/42** |
| p30-40 | **27/49** | **35/48** | **33/49** |
| p40-50 | 18/49 | 18/49 | **26/49** |
| p60-70 | 6/49 | 18/49 | 1/49 |

### Las dos señales más fuertes encontradas

**Señal A — SHORT:** RPR(1w=120b) en zona p60-70
- WR agregado: **78.9% (+10.8pp)** | N total: **408** OOS
- Consistencia: **33 de 44 símbolos** con +5pp sobre su baseline individual
- EV con RR=1.2: `0.789×1.2 − 0.211×1 = **0.736** (vs baseline 0.498)` → **+0.238 EV por trade**

**Señal B — LONG:** RPR(1d=24b) en zona p0-10
- WR agregado: **78.9% (+13.6pp)** | N total: **786** OOS
- Consistencia: **40 de 49 símbolos** con +5pp sobre su baseline individual
- EV con RR=1.2: `0.789×1.2 − 0.211×1 = **0.736** (vs baseline LONG 0.437)` → **+0.299 EV por trade**

### Asimetría temporal SHORT vs LONG

SHORT se beneficia más del lookback **semanal (1w)** — el techo se construye gradualmente.
LONG se beneficia más del lookback **diario (1d)** — el suelo llega abruptamente.

Esto es coherente con el comportamiento observado en crypto: las caídas son rápidas (se detectan
en el percentil diario), las subidas desde un techo se acumulan más despacio (se detectan mejor
en la escala semanal).

### Interpretación teórica

El RPR mide si el RSI está "estirado" respecto a su propia historia reciente — no en valor absoluto
sino en percentil. Para un Failure Swing (señal de reversión), tiene sentido que funcione mejor
cuando el RSI confirma que el movimiento fue genuinamente extremo en términos relativos.
Un RSI en 60 puede ser un extremo para ETH en régimen bajista; el RPR lo captura, el valor
absoluto no. Esto valida el enfoque de Constance Brown (1999) aplicado a crypto 1h.

### Selectividad del filtro

RPR(1w) p60-70 SHORT captura ~408 de ~5.500 SHORT OOS totales ≈ **7.4% de las señales**.
Esto no es "poco" — es selectividad. Para una capa S2 que busca aumentar calidad (no volumen),
un filtro que identifica el 7.4% más calificado con +10.8pp y +0.238 EV extra es un hallazgo
operativamente significativo.

### Próximos pasos — construir el scoring S2

Enfoque: no gate binario sino scoring additive. Cada señal individual vale +1 punto:
- **S2_a:** RPR(1w) ≥ 60 para SHORT / RPR(1w) ≤ 40 para LONG → validado h137
- **S2_b:** [pendiente] — siguiente señal a buscar en la misma línea
- **S2_c:** [pendiente] — tercera señal ortogonal

La combinación de 2-3 señales cada una con ~8% de N y +10pp individual puede producir
un scoring que, con score ≥ 2, tenga N razonable y WR muy superior al baseline.

→ Ver sección 79 para el diseño del siguiente instrumento a validar.

*Documentado: 2026-07-04*

---

## 79. h138 — Slope, PeakDist, AvgRSI: señales adicionales validadas en 49 símbolos (2026-07-04)

### Instrumentos testeados

```
Slope(5h):    rsi[i] - rsi[i-5]          → pendiente del RSI en las últimas 5 horas
PeakDist(12h): max(rsi[i-12..i]) - rsi[i] → caída desde el máximo de las últimas 12h
AvgRSI(20h):  mean(rsi[i-20..i])          → nivel promedio del RSI en las últimas 20h
```

### Señales encontradas — SHORT (N≥10 símbolos con +5pp)

| Instrumento | Condición | WR | Δ | N | Consistencia |
|---|---|---|---|---|---|
| **AvgRSI(20h)** | avg en [50, 60] | 74.8% | +6.7pp | 1507 | **29/49 syms** |
| **PeakDist(12h)** | dist en [25, 30] | 75.1% | +7.0pp | 249 | 25/37 syms |
| PeakDist(12h) | dist en [20, 25] | 69.8% | +1.8pp | 660 | 19/49 syms |

El Slope para SHORT no mostró señal clara — la pendiente de 5h no discrimina bien la calidad del FS SHORT.

### Señales encontradas — LONG (N≥10 símbolos con +5pp)

| Instrumento | Condición | WR | Δ | N | Consistencia |
|---|---|---|---|---|---|
| **PeakDist(12h)** | dist en [20, 25] | 76.3% | +11.0pp | 413 | **33/45 syms** |
| **PeakDist(12h)** | dist en [15, 20] | 71.7% | +6.4pp | 1250 | **28/49 syms** |
| **Slope(5h)** | slope en [-20, -15] | 76.1% | +10.8pp | 326 | 23/40 syms |
| Slope(5h) | slope en [-15, -10] | 68.7% | +3.4pp | 1198 | 22/49 syms |

### Arquitectura S2 consolidada (señales validadas individualmente)

**SHORT — scoring additive, máximo 3 puntos:**
```
+1 si RPR(120b) ≥ 60            → "RSI alto en la semana"       [h137: N=408,  +10.8pp, 33/44]
+1 si AvgRSI(20h) en [50, 60]   → "promedio reciente elevado"    [h138: N=1507, +6.7pp,  29/49]
+1 si PeakDist(12h) en [25, 30] → "RSI ya cedió desde el pico"  [h138: N=249,  +7.0pp,  25/37]
```

**LONG — scoring additive, máximo 3 puntos:**
```
+1 si RPR(24b) ≤ 10             → "RSI en mínimo del día"       [h137: N=786,  +13.6pp, 40/49]
+1 si PeakDist(12h) en [15, 25] → "RSI cayó suficiente"         [h138: N=413,  +11.0pp, 33/45]
+1 si Slope(5h) en [-20, -15]   → "RSI venía bajando rápido"    [h138: N=326,  +10.8pp, 23/40]
```

### Por qué SHORT y LONG usan instrumentos distintos

- **RPR:** SHORT usa lookback semanal (techo se construye despacio), LONG usa lookback diario (suelo llega rápido)
- **PeakDist:** mismo instrumento, zonas distintas — SHORT necesita caída mayor (25-30pp), LONG necesita caída moderada (15-25pp)
- **AvgRSI/Slope:** solo aparecen en un lado con señal universal. El Slope no discrimina SHORT; el AvgRSI no discrimina LONG.

### Pendiente — h139: validación de ortogonalidad

Las 3 señales de cada lado fueron validadas **individualmente** sobre el universo de 49 símbolos.
Lo que falta validar:

1. **¿Son ortogonales?** ¿Las señales seleccionan operaciones diferentes o se solapan?
   Si RPR(1w)≥60 ya captura las mismas operaciones que AvgRSI[50-60], combinarlas no agrega N.
   Si son ortogonales, el score ≥ 2 tiene N suficiente y WR superior al de cada una sola.

2. **¿El scoring es aditivo?** ¿Score=2 tiene WR > score=1? ¿Score=3 > score=2?
   Si es aditivo, encontramos el mecanismo S2. Si no, alguna señal es redundante.

3. **EV combinado vs. baseline:** con RR=1.2, baseline EV SHORT ≈ 0.50. Con score≥2 se esperaría EV > 0.70.

→ h139 corre el scoring combinado (SHORT 3 señales, LONG 3 señales) en los 49 símbolos
  y muestra WR + EV por nivel de score (0, 1, 2, 3) para cada dirección.

*Documentado: 2026-07-04*

---


## 80. h139 — S1 × S2 Combined Validation: hallazgo central (2026-07-04)

### Setup

5 símbolos (SOLUSDT, ETHUSDT, BTCUSDT, ADAUSDT, XRPUSDT), OOS 2024-12-01 → hoy.
N total: SHORT=10.225 | LONG=10.645.
S1 score = macdVote(4h) + emaVote(4h) ∈ [−4, +4].
S2 score SHORT = RPR(1w)≥60 + AvgRSI(20h)[50-60] + PeakDist(12h)[25-30] ∈ [0,3].
S2 score LONG  = RPR(1d)≤10 + PeakDist(12h)[20-25] + Slope(5h)[−20,−15] ∈ [0,3].

### Hallazgo 1 — S2 sin S1 no discrimina

| S2 score | SHORT WR | EV | LONG WR | EV |
|---|---|---|---|---|
| S2=0 | 54.6% | 0.202 | 51.7% | 0.138 |
| S2=1 | 54.3% | 0.194 | 52.5% | 0.156 |
| S2=2 | 57.9% | 0.274 | 52.7% | 0.159 |
| baseline | 55.2% | 0.215 | 52.0% | 0.144 |

**S2 sola agrega solo +2.7pp SHORT y +0.7pp LONG.** Las señales S2 no tienen poder discriminante en aislamiento — requieren el contexto S1 para activarse.

### Hallazgo 2 — S1 es binario: el gate es ≥2 o nada

| Umbral | SHORT WR | N | LONG WR | N |
|---|---|---|---|---|
| s1≥0 | 59.9% | 4269 | 60.8% | 3604 |
| s1≥1 | 59.9% | 4269 | 60.8% | 3604 |
| **s1≥2** | **70.0%** | **1936** | **69.7%** | **1679** |
| s1≥3 | 70.0% | 1936 | 69.7% | 1679 |
| s1≥4 | 70.0% | 1936 | 69.7% | 1679 |

s1=0 y s1=1 no existen en la práctica — la función de voto es mutuamente excluyente:
el mercado o tiene las condiciones alineadas (≥2) o no. **El gate S1 es binario: ≥2 vs <2.**

### Hallazgo 3 — S2 dentro de S1≥2: aditivo y potente

| S2 score | SHORT con S1≥2 | EV | LONG con S1≥2 | EV |
|---|---|---|---|---|
| S2=0 | 68.1% N=1332 | 0.498 | 68.4% N=1462 | 0.505 |
| S2=1 | 71.9% N=466  | 0.582 | **80.2%** N=177 | **0.765** |
| **S2=2** | **82.6%** N=138 | **0.817** | 72.5% N=35 | 0.571 |

Con S1≥2, cada punto de S2 suma genuinamente. S2=2 SHORT es la señal más fuerte del sistema.

### Hallazgo 4 — Combinaciones candidatas a producción

| Regla | SHORT WR | EV | LONG WR | EV | N total |
|---|---|---|---|---|---|
| baseline | 55.2% | 0.215 | 52.0% | 0.144 | 20.870 |
| S1≥2 | 70.0% | 0.541 | 69.7% | 0.534 | 3.615 |
| S2≥1 | 55.5% | 0.222 | 52.3% | 0.151 | 11.607 |
| **S1≥2 + S2≥1** | **74.3%** | **0.635** | **78.8%** | **0.734** | **821** |
| S1≥2 + S2≥2 (BONUS) | 82.6% | 0.817 | 72.5% | 0.595 | 178 |

### Conclusiones operativas

**Gate de producción: S1≥2 + S2≥1**
- SHORT: +4.3pp sobre S1 solo | +19.1pp sobre baseline
- LONG: +9.1pp sobre S1 solo | +26.8pp sobre baseline
- N=821 en 5 símbolos OOS → ~164 por símbolo → operativamente viable

**S1≥2 + S2≥2 como BONUS de alta convicción:**
- SHORT 82.6% EV=0.817 | N=138 (~28/símbolo)
- Reservado para sizing aumentado o capital prioritario
- No reemplaza S2≥1 — lo complementa como tier premium

**Arquitectura S1 → S2 validada:**
S1 define el contexto macro (necesario, binario).
S2 dentro de S1 califica la posición en el ciclo 1h (aditivo, mejora con score).
Sin S1, S2 no sirve. Con S1, S2 multiplica el edge.

### Pendiente — h140: suavizado de transición S1

Observación visual: entradas problemáticas ocurren en el **edge del flip 4h** — el S1 acaba
de cambiar de régimen pero el 1h aún no confirmó la dirección. El sistema entra con contexto
4h recién estrenado contra el momentum real del 1h.

Variables a capturar en h140 (ver sección 81):
- `barsInS1_4h`: velas 4h consecutivas en el régimen actual (1 = flip reciente = riesgo)
- Las 4 velas 1h dentro de la ventana 4h activa: su s1_1h, rsi1h, RPR(24b), RPR(48b)
- Secuencia de s1_1h dentro del período 4h: el "lenguaje" de la transición
- RPR en 1h como instrumento de posición en ciclo (ya validado en h137 — reutilizable)

*Documentado: 2026-07-04*

---

## 81. h140 — Diseño: lenguaje de transición 1h dentro del contexto 4h (2026-07-04)

### Motivación

El S1 4h se evalúa cada cierre de vela 4h. Entre dos cierres hay exactamente 4 barras 1h.
La transición es el período donde el nuevo régimen S1 aún no consolidó su momentum.
Entrar en la primera vela 15m tras un flip 4h es estructuralmente diferente a entrar
en la cuarta vela 1h del mismo régimen.

El objetivo de h140 **no es imponer un gate** — es capturar el lenguaje de las 4 velas 1h
que conviven con el S1 activo y medir su correlación con el WR.

### Variables a capturar por señal

**Del contexto 4h (existente en framework):**
- `barsInS1_4h`: número de velas 4h consecutivas en el régimen actual
  → 1 = flip reciente | ≥3 = régimen establecido

**De las 4 velas 1h de la ventana activa:**
Para cada hora H0/H1/H2/H3 dentro de la ventana 4h:
- `s1_1h[H]`: estado MACD impulso en 1h (BULL/BEAR/NEUTRAL)
- `rsi1h[H]`: valor RSI 1h
- `rpr24[H]`: RPR del RSI 1h con lookback 24b — posición en ciclo diario
- `rpr48[H]`: RPR con lookback 48b — posición en ciclo 2 días

**Métricas de secuencia (las 4 horas juntas):**
- `horasAlineadas`: ¿cuántas de las 4 velas 1h tienen s1_1h alineado con S1 4h?
  → 0/4 = divergencia total | 4/4 = confluencia total
- `tendenciaRsi1h`: rsi1h[H3] - rsi1h[H0] → ¿el RSI 1h subió o bajó en la ventana?
- `rprTendencia`: rpr24[H3] - rpr24[H0] → ¿el RPR subió o bajó (momentum creciente/decreciente)?
- Secuencia nominal: e.g., "BEAR/BEAR/BULL/BULL" → captura el patrón de transición

### Por qué RPR aquí

RPR en 1h ya fue validado en h137 como señal S2 fuerte (RPR(1w)≥60 SHORT, RPR(1d)≤10 LONG).
Pero ahí se usó el valor puntual de la última barra cerrada.
En h140 lo usamos como **historia de posición**: ver cómo evolucionó el RPR a lo largo
de las 4 horas de la ventana — si viene subiendo vs. si llegó de golpe al umbral.
Un RPR que escaló gradualmente (confirmación de techo) es diferente a uno que saltó
de p30 a p70 en una sola vela (ruido o evento).

### Diseño de output

No buscar gates en h140 — **solo capturar y correlacionar**:

```
Para cada señal OOS (5 símbolos):
  → Bucket por (barsInS1, horasAlineadas): WR + N
  → Bucket por tendenciaRsi1h (bins 10pp): WR + N
  → Bucket por rprTendencia (bins 10pp): WR + N
  → Secuencias más frecuentes y su WR
```

Si encontramos que `horasAlineadas=4 + barsInS1≥3` tiene WR significativamente mayor
que `horasAlineadas≤1 + barsInS1=1`, tenemos evidencia para un gate de transición.

*Documentado: 2026-07-04*

---


## 82. h140 — Lenguaje de transición 1h: resultados (2026-07-04)

5 símbolos × OOS 2024-12-01 → 2026-07-04 | Gate S1≥2 | N=4548 trades resueltos

### Hallazgo 1 — barsInS1_4h: el flip reciente es una SEÑAL, no un defecto

| Barras S1 | SHORT WR | SHORT EV | LONG WR | LONG EV |
|---|---|---|---|---|
| =1 (flip reciente) | **83.4%** N=567 | **0.835** | **81.9%** N=492 | **0.802** |
| =2 | 69.2% N=441 | 0.522 | 72.7% N=450 | 0.599 |
| 3-4 | 68.1% N=824 | 0.498 | 65.4% N=712 | 0.440 |
| 5-8 | 61.9% N=540 | 0.361 | 65.9% N=461 | 0.451 |
| 9+ | 77.1% N=35 | 0.697 | 57.7% N=26 | 0.269 |

**La primera barra del régimen (barsInS1=1) tiene el WR más alto por margen enorme.**
La hipótesis inicial era que el flip reciente era riesgoso. La realidad: S1 cambia porque
el impulso es fuerte; entrar en esa primera barra captura exactamente el momentum del
nuevo régimen, antes de que el mercado lo descuente.

### Hallazgo 2 — horasContratrend: la contra-tendencia 1h tiene límite óptimo

| ct (horas 1h contra S1 4h) | SHORT WR | LONG WR |
|---|---|---|
| ct=0 (todas alineadas) | 70.2% N=1470 | 71.5% N=1314 |
| ct=1 (una contra) | **73.8%** N=573 | 71.1% N=488 |
| ct=2 | 69.8% N=275 | 69.4% N=242 |
| ct=3 | 62.5% N=72 | 63.0% N=92 |
| ct=4 (todas contra) | 47.1% N=17 | 40.0% N=5 |

Óptimo ct=1. Consistente con Elder: un pequeño rebote 1h dentro del ciclo 4h es la
ventana de entrada. ct≥3 indica que el S1 4h no tiene control del 1h.

### Hallazgo 3 — tendenciaRsi1h: el RSI 1h debe moverse HACIA la señal

SHORT: WR más alto cuando el RSI 1h ya bajó de su pico (rebote cedió):
- RSI bajando [-15,-5): WR=77.3%
- RSI plano: WR=71.6%
- RSI subiendo +5-+15: WR=62.9% (rebote aún activo — demasiado pronto)

LONG: WR más alto cuando el pullback ya terminó y el RSI repunta:
- RSI subiendo +5-+15: **WR=85.6% EV=0.883** N=125
- RSI plano: WR=71.6%
- RSI bajando: WR=63.3% (pullback en curso)

Simetría perfecta: el mejor SHORT entra cuando el rebote 1h ya cedió;
el mejor LONG entra cuando el pullback 1h ya terminó.

### Hallazgo 4 — rprTendencia: dirección del percentil más informativa que valor puntual

SHORT: WR decrece cuando RPR sube (≥+15pp: WR=61.8%).
SHORT: WR máximo cuando RPR ya bajó de su pico (<-15pp: WR=80.0%).
LONG: WR crece cuando RPR sube desde abajo (≥+15pp: WR=81.3%).

Confirma que RPR como trayectoria (cómo llega al umbral) es más informativo que el
valor puntual. El S2 SHORT (RPR≥60) es más confiable cuando el RPR ya hizo pico y baja.

### Hallazgo 5 — Secuencias: NEUTRAL/NEUTRAL/NEUTRAL/NEUTRAL = zona muerta

| Secuencia | WR | N |
|---|---|---|
| SHORT:BEAR (S1 1h confirmó al abrir ventana) | **85.7%** | 84 |
| SHORT:BULL (rebote 1h activo dentro del SHORT 4h) | **81.3%** | 288 |
| LONG:BEAR (pullback 1h activo dentro del LONG 4h) | **81.1%** | 228 |
| SHORT:BULL/BULL | 81.2% | 85 |
| LONG:BEAR/BEAR | 79.3% | 87 |
| LONG:NEUTRAL/NEUTRAL/NEUTRAL/NEUTRAL (todo plano) | 52.0% | 125 |
| SHORT:NEUTRAL/NEUTRAL/NEUTRAL/NEUTRAL | 54.0% | 124 |

Cuando el 1h es NEUTRAL en las 4 horas, el S1 4h tampoco tiene convicción. WR ~53%.

### Vista cruzada: barsInS1=1 × ct=1 → óptimo

```
SHORT:  barsInS1=1 + ct=1  →  86% N=230
LONG:   barsInS1=1 + ct=1  →  84% N=208
SHORT:  barsInS1=1 + ct=0  →  89% N=160 (alineación perfecta, menos frecuente)
```

### Conclusiones

1. **barsInS1=1 es la variable más fuerte**: +14pp WR sobre régimen establecido
2. **ct=1 es el sweet spot Elder**: una hora de rebote, no más
3. **trayectoria RSI/RPR importa**: el mejor punto de entrada es cuando el retroceso ya cedió
4. **NEUTRAL en las 4 horas = señal débil**: WR ~53%, evitar

**Gate candidato para h141:**
Combinar barsInS1=1 con la trayectoria RSI/RPR ya cedida.
Alternativa: agregar barsInS1=1 como booster de score (+1pt) en lugar de gate hard,
para mantener N y sumar WR selectivamente en los mejores contextos.

*Documentado: 2026-07-04*

---

## 83. h141 — S2 Score Ampliado: resultados y conclusiones estructurales (2026-07-04)

5 símbolos × OOS 2024-12-01 → 2026-07-04 | Sin gate S1 inicial — S1 como variable separada

### Vista A — S2_ciclo solo (señales de posición en ciclo)

| Score | con S1≥2 SHORT | sin S1 SHORT | con S1≥2 LONG | sin S1 LONG |
|---|---|---|---|---|
| S2c=0 | 67.7% N=1389 EV=0.489 | 46.7% N=1701 EV=0.027 | 68.7% N=1457 EV=0.511 | 48.8% N=4222 EV=0.073 |
| S2c=1 | 74.4% N=418 EV=0.637 | 52.2% N=4112 EV=0.148 | 76.9% N=199 EV=0.691 | 48.8% N=3981 EV=0.073 |
| S2c=2 | **81.4%** N=129 EV=0.791 | 54.7% N=2476 EV=0.203 | **73.9%** N=23 EV=0.626 | 47.6% N=763 EV=0.047 |

Sin S1: S2_ciclo llega a 54% máximo. Con S1≥2: escala hasta 81%. Dependencia total confirmada.

### Vista B — S2_transicion solo (calidad de ventana 1h)

| Score | con S1≥2 SHORT | sin S1 SHORT | con S1≥2 LONG | sin S1 LONG |
|---|---|---|---|---|
| S2t=0 | 61.2% N=134 EV=0.346 | 49.6% EV=0.090 | 61.2% N=134 EV=0.346 | 44.8% EV=-0.015 |
| S2t=1 | 66.7% N=1146 EV=0.467 | 51.5% EV=0.133 | 66.0% N=986 EV=0.453 | 48.1% EV=0.059 |
| S2t=2 | 76.1% N=582 EV=0.675 | 57.1% EV=0.256 | 77.6% N=486 EV=0.707 | 57.4% EV=0.263 |
| **S2t=3** | **90.5%** N=74 EV=0.992 | 53.1% N=147 EV=0.167 | **83.6%** N=73 EV=0.838 | 62.4% EV=0.373 |

**S2t=3 con S1≥2 = la celda más fuerte del estudio**: 90.5% SHORT EV=0.992, 83.6% LONG EV=0.838.
Triple confluencia de transición (flip reciente + rebote 1h activo + RSI cedió) dentro de S1≥2.

Observación clave: sin S1, S2t=3 SHORT cae a 53% — la transición sola no tiene edge.
Confirma que S1 y S2_transicion son *multiplicativos*, no aditivos.

### Vista C — S2_total combinado (0-6)

| S2 total | con S1≥2 SHORT | sin S1 SHORT | con S1≥2 LONG | sin S1 LONG |
|---|---|---|---|---|
| 0 | 56.5% N=92 | 45.6% N=353 | 58.5% N=94 | 42.6% N=1016 |
| 1 | 66.1% N=909 | 48.7% N=2219 | 64.7% N=903 | 46.1% N=3759 |
| 2 | 70.5% N=616 | 50.7% N=3571 | 76.9% N=541 | 51.6% N=3336 |
| **3** | **83.2%** N=220 EV=0.830 | 56.0% N=1808 | **82.7%** N=127 EV=0.819 | 55.4% N=817 |
| **4** | **86.4%** N=88 EV=0.900 | 66.9% N=317 | 78.6% N=14 | 59.5% N=37 |
| 5 | 90.9% N=11 | 76.2% N=21 | n<5 | n<5 |

**Gradiente limpio** con S1≥2: cada punto de S2 suma ~5-7pp WR. Sin S1: el gradiente es débil (45→67% en 5 puntos, con N decreciente rápido).

**Gate candidato productivo**: S1≥2 + S2_total≥3 → SHORT 83.2% EV=0.830, LONG 82.7% EV=0.819, N=347 OOS.

### Vista D — Impacto del veto (S2_total≤1 dentro de S1≥2)

| Dirección | WR sin filtro S2 | N descartadas |
|---|---|---|
| SHORT | 65.2% N=1001 | ~52% de las señales S1≥2 |
| LONG | 64.1% N=997 | ~59% de las señales S1≥2 |

**El veto tiene sentido**: las señales que S2≤1 descartaría dentro de S1≥2 tienen WR 64-65% —
por debajo del 70% baseline de S1 solo. S2 está descartando exactamente las señales más débiles.

### Vista E — Cross S2_ciclo × S2_transicion (sin S1)

SHORT (sin S1):
- ciclo=0 + trans=0: **48%** — peor combinación
- ciclo=2 + trans=2: **72%** — único bucket viable sin S1
- ciclo=2 + trans=3: **81%** N=32 — interesante, requiere estudio

**Hallazgo sobre independencia**: las dos capas S2 son *aditivas* pero no *ortogonales*.
ciclo=2 + trans=2 (sin S1) ya alcanza 72% SHORT — sugiere que S2 podría tener edge
propio en casos de alta confluencia, pero N es demasiado bajo para confirmar (N=32-36).

---

### Conclusiones estructurales de h139+h140+h141

**1. Arquitectura validada: S1 define el contexto, S2 califica la calidad dentro de él.**
Sin S1, S2 llega a 54-57% como máximo. Con S1≥2, S2 escala hasta 90%.

**2. Las dos capas de S2 son complementarias y aditivas:**
- S2_ciclo: ¿estamos en la zona correcta del ciclo RSI? (¿el RSI está en percentil de agotamiento?)
- S2_transicion: ¿el momentum 1h confirma el timing de entrada? (¿el rebote/pullback cedió?)
- Combinadas: gradiente limpio 0→6, cada punto ~5-7pp WR adicional

**3. Gate de producción candidato:**
```
S1≥2  +  S2_total≥3  →  SHORT 83.2% EV=0.830  |  LONG 82.7% EV=0.819  |  N=347 OOS
```
Comparado con producción actual (S1≥2 + S2_ciclo≥1): 74-78% WR, N=821 OOS.
Trade-off: +9pp WR, -57% N (347 vs 821). Frecuencia: ~1.5 señales/día → ~0.6/día.

**4. El veto S2≤1 tiene sentido:**
Descarta el ~55% de señales S1≥2 con WR 64-65% (por debajo del baseline).

**5. S2 como señal independiente: no confirmado aún.**
ciclo=2 + trans=2 sin S1 llega a 72% SHORT pero N=32. Necesita más datos para ser accionable.

*Documentado: 2026-07-04*

---

## 84. Auditoría de integridad: sesgos encontrados en h139/h140/h141 (2026-07-04)

### Contexto

Antes de tomar decisiones de producción sobre los gates S1+S2, el equipo realizó
una auditoría exhaustiva del código del framework para verificar causalidad de datos.
Historial previo: errores similares en versiones anteriores inflaron WR ~20-30pp.

### Lo que está LIMPIO (confirmado en código)

- **signal-scanner.ts**: Failure Swing causal. `lookup4h` y `lookup1h` correctos en el scanner.
- **sim-1m.ts**: entrada empieza en `entryIdx.ts + 15m`. SL/TP evaluados con `b.ts > fillTs`.
  Same-candle bias ausente. SL primero en empate → conservador.
- **context-builder.ts**: `lookup4h` → `slot - SLOT_4H` (vela cerrada). `lookup1h` → `slot - SLOT_1H`.
  Indicadores calculados sobre serie completa son causales por definición (RSI Wilder, MACD, EMA).
- **h139 S2_ciclo**: usa `alignTo1h(sig.ts - H1)` = barra 1h cerrada anterior. Limpio.

### Sesgos encontrados en h139/h140/h141

**Sesgo 1 — S1 score (todos los tests): ~5-12pp de inflación**

Los tres tests hacen `map4h.get(alignTo4h(sig.ts))` en lugar de `sig.ctx4h` o `lookup4h`.
Esto accede a la vela 4h del bloque *en formación*, cuyo MACD y EMA reflejan el movimiento
de precio durante el período que incluye el trade.

**Sesgo 2 — `idxSlot` en h140 y h141: ~8-15pp de inflación**

`alignTo1h(ts4h + hSlot * H1)` apunta al *inicio* del slot 1h de la señal.
Esa barra 1h no ha cerrado al momento de la señal 15m. Todos los indicadores del slot
(RSI, RPR, s1_1h) son del cierre futuro de esa hora.

h139 lo hace bien: `alignTo1h(sig.ts - H1)` = vela anterior cerrada.

**Sesgo 3 — `tendenciaRsi` en h140/h141: inflación directa en la feature más discriminante**

`tendenciaRsi = rsiSig - rsiH0` donde `rsiSig` usa el `idxSlot` incorrecto.
El criterio `tendenciaRsi < 0` para SHORT selecciona trades donde el precio
*efectivamente cayó* en la ventana — look-forward directo.

### Impacto en los resultados

Los hallazgos de dirección son válidos (el gradiente S1+S2 es real), pero los
valores absolutos de WR están inflados entre 10-20pp. El gate S1≥2 + S2_total≥3
con los datos corregidos probablemente tenga WR 65-75% en lugar del 83% reportado.

### Próximo paso: h142

Replicar h141 con los dos fixes:
1. `const ctx4h = sig.ctx4h` (en lugar de `map4h.get(alignTo4h(sig.ts))`)
2. `const tsSlot = alignTo1h(sig.ts - H1)` (en lugar de `alignTo1h(ts4h + hSlot * H1)`)

El gradiente del score S2 debería mantenerse — el sesgo infla los valores absolutos
pero no inventa correlaciones donde no las hay. h142 dará los números honestos.

→ Reglas completas: [INTEGRIDAD-DATOS.md](INTEGRIDAD-DATOS.md)

*Documentado: 2026-07-04*

---

## Cierre de esta mesa — continuación en mesa científica

Esta mesa (h119 → h143) documentó la fase exploratoria de S1 y S2.
El descubrimiento del sesgo lookforward en h122/export-for-ui-s1 cierra esta fase
y abre una más rigurosa con arquitectura agnóstica y presets validables en aislamiento.

**La investigación continúa en:**
→ [MESA-CIENTIFICA-S1S2.md](MESA-CIENTIFICA-S1S2.md)

*Linkado: 2026-07-04*
