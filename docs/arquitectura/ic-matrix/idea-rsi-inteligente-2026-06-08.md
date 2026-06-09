# Idea: RSI Inteligente + Triple Screen Anticipatorio
**Fecha:** 2026-06-08  
**Estado:** CONCEPTO — descarga de sesión, pendiente de desarrollo  
**Origen:** análisis del problema "llegamos tarde" al pico RSI

---

## El problema que intentamos resolver

El sistema actual es **reactivo y olvidadizo**:
- Espera que el RSI 15m llegue a ≥60 para disparar
- Cuando la señal 1h llega, el RSI 15m ya cayó a 42
- El mecanismo no tiene memoria del pasado — cada tick evalúa solo el presente
- El Triple Screen de Elder está mal aplicado: la pantalla 2 (1h) y la pantalla 3 (15m) 
  usan el mismo threshold (≥60), no hay separación real de roles

---

## Lo que vemos visualmente pero el sistema no ve

Cuando miramos un chart de 15m con RSI vemos:
```
Hace 13 velas: RSI llegó a 69 (pico fuerte)
Hace 8 velas:  RSI rebotó a 62 (pico más bajo — lower high)
Ahora:         RSI en 48 y bajando
```

Eso no es ruido — es una historia:
- **Lower highs en RSI** = la presión vendedora aumenta en cada rebote
- **RSI < 50** = ya cruzó la línea media, sesgo bajista confirmado
- El precio muy probablemente está haciendo lo mismo: lower highs y lower lows

Nosotros lo leemos visualmente en segundos. El sistema no lo ve porque solo mira el RSI actual, no el patrón.

---

## La idea central: RSI con memoria por timeframe

En lugar de evaluar solo `rsiActual >= 60`, mantener un **lector RSI** por símbolo y por TF que:

1. **Registra los últimos N picos RSI** (máximos locales) y sus valores
2. **Registra los últimos N valles RSI** (mínimos locales)
3. **Evalúa el patrón:** ¿los picos son cada vez más bajos? ¿los valles también?
4. **Detecta la estructura:** alcista / bajista / lateral / transitando

```
Estructura bajista RSI = lower highs + lower lows en la secuencia de picos/valles
Estructura alcista RSI = higher highs + higher lows
```

Esto es la **distribución de Wilder** aplicada al RSI en sí mismo — el RSI tiene su propia microestructura.

---

## El preguntar a Elder

Con el lector RSI activo en cada TF, el sistema puede hacer una pregunta compuesta:

```
¿Estamos cerca de un SHORT?

4h:  S1 = BEAR o NEUTRAL → estructura vendedora confirmada en macro
1h:  Lector RSI → últimos 3 picos cada vez más bajos, RSI < 50 → tendencia bajista en 1h
15m: Lector RSI → RSI rebotando desde valle, aproximándose a zona 50-60 → posible pico próximo

Respuesta Elder: SÍ — estamos en precondición de SHORT
  → abrir ventana activa ahora, con threshold reducido (¿45? ¿49?)
  → el pico siguiente en 15m ≥ X dispara Lupa y entrada
```

Esto invierte la lógica actual:
- **Hoy:** esperamos que el pico ocurra → reaccionamos
- **Propuesto:** detectamos que las condiciones maduran → nos posicionamos a esperar el pico

---

## La información que porta la vela del pico (15m o 1h)

Cuando el RSI forma un pico, la vela de ese momento trae información que hoy NO usamos completamente:

| Dato de la vela del pico | Lo que dice |
|---|---|
| RSI del pico (ya lo usamos) | Intensidad del extremo |
| ¿Es lower high vs pico anterior? | Si SÍ → la estructura se debilita, señal más fuerte |
| ¿Cuántos picos previos hubo? | Distribución múltiple (ya en Lupa como peakCount) |
| ¿El RSI viene de un valle bajo? | Qué tan "fresco" es el rebote |
| ¿La vela de 1h que contiene este pico 15m ya es bajista? | Confirmación multi-TF en tiempo real |

**El insight clave:** la vela 15m que hizo el pico 1h ya existe. No hay que esperar el cierre de la vela 1h. El pico 1h ocurrió dentro de una de las 4 velas 15m — esa vela tiene toda la información del pico.

---

## Arquitectura conceptual del RSI Inteligente

```
Por cada símbolo activo, mantener:

RsiMemory {
  tf: '4h' | '1h' | '15m'
  
  peaks: Array<{
    ts: number
    rsi: number
    price: number
  }>  // últimos 5 picos (máximos locales ≥ threshold)
  
  troughs: Array<{
    ts: number
    rsi: number
    price: number
  }>  // últimos 5 valles (mínimos locales)
  
  // Estructura detectada
  structure: 'BEARISH' | 'BULLISH' | 'LATERAL' | 'TRANSITIONING'
  
  // El pico más reciente
  lastPeak: { ts, rsi, price } | null
  
  // ¿El último pico fue lower high?
  isLowerHigh: boolean
}
```

Con esta memoria activa por TF, el sistema puede responder:

```typescript
function elderScreens(symbol: string): {
  ready: boolean;
  confidence: number;
  direction: 'SHORT' | 'LONG' | null;
} {
  const mem4h  = getRsiMemory(symbol, '4h');
  const mem1h  = getRsiMemory(symbol, '1h');
  const mem15m = getRsiMemory(symbol, '15m');
  
  // Short: 4h bajista + 1h bajista + 15m rebotando desde abajo
  const shortReady =
    mem4h.structure  === 'BEARISH' &&
    mem1h.structure  === 'BEARISH' &&
    mem1h.isLowerHigh &&
    mem15m.currentRsi < 55; // rebotando, pero sin llegar al extremo
    
  return { ready: shortReady, direction: 'SHORT', confidence: ... };
}
```

---

## Relación con el sistema actual

**Lo que no cambia:**
- Los filtros C0 (S1 4h), FreshGate, Lupa score — siguen siendo la validación final
- El Trigger 1m para afinar la entrada
- El SL/TP desde la tabla estadística

**Lo que agrega:**
- Una capa previa de "maduración" — el sistema sabe que se está formando una oportunidad
- La apertura de ventana ocurre antes de que el pico suceda, no después
- El threshold 15m puede ser más bajo (≥49 en lugar de ≥60) porque el contexto multi-TF ya validó la dirección

**Diagrama del flujo propuesto:**
```
RSI Memory 4h → estructura BEAR
  ↓
RSI Memory 1h → lower highs confirmados, RSI < 50
  ↓
Elder pregunta: ¿SHORT inminente?
  ↓ SÍ
Abrir ventana activa (antes del pico, no después)
  ↓
RSI Memory 15m → detecta primer pico ≥ 45 (threshold reducido)
  ↓
Lupa evalúa el pico (score con contexto heredado)
  ↓
Score ≥ threshold heredado → Trigger 1m → ENTRADA
```

---

## Por qué esto es difícil de backtestar directamente

La "vela 1h fresca" es el problema técnico central:
- En backtesting, las velas siempre están cerradas — no existe el concepto de "parcial"
- El porcentaje de caída intra-hora (lo que Diego ve en vivo) no es reproducible en backtest
- Sin embargo: el patrón de lower highs en 1h SÍ es backtesteable sobre velas cerradas

**Aproximación backtesteable:**
```
En lugar de "vela 1h fresca cayendo X%":
  → detectar si los últimos 2-3 picos RSI 1h son cada vez más bajos
  → si SÍ, abrir ventana con threshold 15m reducido
  → medir WR con ese threshold reducido vs baseline
```

Esto es exactamente el Test 2 de la mesa de trabajo (threshold heredado),
que quedó pendiente de corregir.

---

## Pasos de desarrollo propuestos

### Fase 1 — Validación en backtest (próxima sesión)
1. Corregir el Test 2 del backtest `ic-matrix-lupa-1h.ts`
2. Medir: cuando el 1h tuvo lower highs RSI + RSI < 50, ¿qué WR tienen los picos 15m en 45-58?
3. Determinar el threshold óptimo heredado

### Fase 2 — Prototipo RsiMemory (si Fase 1 confirma)
1. Implementar registro de picos/valles en el motor productivo (in-memory, por símbolo)
2. Agregar detección de `structure: BEARISH/BULLISH` basada en lower highs
3. El scanner 1h usa RsiMemory para decidir si abre ventana y con qué threshold

### Fase 3 — Elder anticipatorio (futuro)
1. La función `elderScreens()` como capa previa al scanner
2. Cuando Elder dice "SHORT inminente", el motor ya está esperando el pico 15m

---

## Lo que NO hacer (riesgos a evitar)

- No bajar el threshold sin validación estadística — 49 puede ser ruido en mercados laterales
- No eliminar el Lupa score — es el guardián de calidad, solo el input cambia
- No implementar en producción sin ≥500 trades backtestados en OOS
- El RSI 1h fresco en producción requiere manejo especial (la vela cierra cada hora) — no confundir con el backtesteable

---

*Próxima acción: corregir Test 2 y obtener estadística del threshold heredado.*
*Cuando haya datos: decidir si implementar Fase 2 o seguir con el sistema actual.*
