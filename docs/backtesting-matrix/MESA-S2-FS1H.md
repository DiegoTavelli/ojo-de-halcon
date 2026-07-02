# Mesa de Trabajo — S2 Failure Swing 1h

## Contexto y referencias

Este archivo continúa desde `MESA-DE-TRABAJO-2026-06-30.md`, sección 40.
Documenta la visión y plan de desarrollo del sistema S2 dinámico basado en Failure Swing en 1h.
El contenido base del Dual RSI System está en la sección 39 del MESA principal.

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
