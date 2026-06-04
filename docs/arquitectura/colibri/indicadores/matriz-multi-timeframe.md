# Matriz Multi-Timeframe — Sistema de Derivación de Estrategias

**Fecha:** 2026-06-03  
**Estado:** Diseño conceptual — base teórica sólida, implementación futura  
**Base teórica:** Elder Triple Screen (1986) + Cardwell RSI + CI/ADX regime detection

> Este documento describe el sistema que queremos construir: una matriz que vive en tiempo
> real evaluando múltiples indicadores en múltiples timeframes, y que determina
> determinísticamente qué estrategia tiene mayor probabilidad de funcionar en cada momento.

---

## La idea central

No estamos prediciendo el futuro. Estamos construyendo un **mapa del estado actual del mercado**
con suficiente resolución como para decir: "dadas estas condiciones en estas temporalidades,
la estrategia X tiene un edge confirmado y la Y no."

La diferencia con lo que tenemos ahora:
```
HOY:  Scanner detecta señal → motor la acepta o rechaza (decisión binaria)

FUTURO: Matriz evalúa estado continuo del mercado → cuando estado es favorable
        para una estrategia, el motor ya sabe que puede activarla → señal confirma timing
```

---

## Base teórica — Elder Triple Screen (1986)

Alexander Elder diseñó el sistema más riguroso de multi-timeframe para trading:

```
PRINCIPIO FUNDAMENTAL:
  "No single indicator can provide reliable signals. 
   The market must be screened through multiple timeframes,
   each with a different role."

ESTRUCTURA (ratio de 5x entre capas):
  Pantalla 1 (timeframe × 5): Dirección macro — ¿trending o lateral?
  Pantalla 2 (timeframe × 1): Régimen actual — ¿pullback, sobreextensión, acumulación?
  Pantalla 3 (timeframe / 5): Timing de entrada — ¿es este el momento exacto?
```

**Aplicado a nuestro sistema intraday (timeframe base 1h):**
```
Pantalla 1 — 4h/Daily:  MACD + RSI 4h + CI 4h  → contexto macro
Pantalla 2 — 1h:        CI14 + ADX14 + RSI 1h   → régimen actual
Pantalla 3 — 15m:       RSI 15m + BB touch + mecha → timing de entrada
```

---

## Las tres capas de la matriz

### CAPA 1 — Macro Context (4h)

**Pregunta:** ¿Hay una fuerza direccional dominante en las últimas 16-20 horas?

```
Indicadores:
  MACD 4h (12,26,9):
    Histograma > 0 y creciendo  → macro alcista activo
    Histograma < 0 y cayendo    → macro bajista activo
    Histograma cerca de 0       → macro neutral/lateral

  RSI 4h:
    > 55:  macro con momentum alcista
    < 45:  macro con momentum bajista
    40-55: macro sin dirección clara

  CI 4h (si disponible):
    > 62:  lateral macro → precio oscila en rango amplio
    < 50:  trend macro → precio avanza con eficiencia

OUTPUTS DE CAPA 1:
  MACRO_BULL:    MACD > 0 creciendo + RSI 4h > 55
  MACRO_BEAR:    MACD < 0 cayendo  + RSI 4h < 45
  MACRO_NEUTRAL: todo lo demás
```

**Función de la capa 1:** establece qué estrategias son válidas en dirección.
- MACRO_BULL → priorizar LONGs sobre SHORTs
- MACRO_BEAR → priorizar SHORTs
- MACRO_NEUTRAL → ambas direcciones tienen edge similar

**Ya tenemos esto parcialmente:** el BTC 4h MACD bias ya existe en el bb-scanner.
Lo que falta: calcular Capa 1 por símbolo (no solo BTC), y agregar RSI 4h + CI 4h.

---

### CAPA 2 — Regime Detection (1h)

**Pregunta:** ¿En qué tipo de mercado estamos AHORA en el símbolo específico?

```
Indicadores:
  CI 14 (1h):
    > 62:  lateral confirmado
    50-62: zona gris
    < 50:  trending

  ADX 14 (1h):
    < 20:  sin dirección activa → lateral genuino
    20-25: dirección débil
    > 25:  trend activo

  RSI 1h — plateau detector:
    overboughtPlateau (≥3c en [58,72]): precio acumuló tiempo en techo
    oversoldPlateau (≥3c en [28,42]):   precio acumuló tiempo en piso
    center_cross: RSI cruzó 50 → cambio de momentum

OUTPUTS DE CAPA 2 (combinación CI + ADX):
  LATERAL_PURE:   CI > 62 + ADX < 25  → BB_DUAL activo
  GRIS_CLEAN:     CI 50-62 + ADX < 20 → BB_DUAL reducido o T1/ET
  GRIS_NOISY:     CI 50-62 + ADX ≥ 20 → T1/ET preferido
  TRENDING:       CI < 50             → solo T1/ET
```

---

### CAPA 3 — Entry Timing (15m)

**Pregunta:** ¿Es ESTE candle el momento de entrada dentro del régimen detectado?

```
Indicadores:
  RSI 15m:
    Slope (δ últimas 3 velas): dirección del momentum a corto plazo
    Nivel: ¿confirma la sobreextensión de la Capa 2?

  BB (20,2) en 15m:
    Precio toca bbUpper/bbLower: señal de precio en extremo
    Mecha ≥ 40%: rechazo intra-vela confirmado

  Pattern RSI (del compositor):
    PLATEAU_OB_ACTIVE:  +2 scoring SHORT
    CENTER_CROSS_DOWN:  +1 scoring SHORT
    FAILURE_SWING_TOP:  → T1 SHORT si CI < 50

OUTPUTS DE CAPA 3:
  ENTRY_CONFIRMED:  señal de precio + RSI confirman
  ENTRY_WAIT:       régimen OK pero timing no ideal
  ENTRY_SKIP:       señal en contra del régimen
```

---

## La matriz completa — cómo derivan las estrategias

```
┌──────────────┬────────────────┬──────────────────────────────────────────────┐
│  CAPA 1 (4h) │  CAPA 2 (1h)   │  ESTRATEGIA DERIVADA                         │
├──────────────┼────────────────┼──────────────────────────────────────────────┤
│ MACRO_BULL   │ LATERAL_PURE   │ BB_DUAL LONG preferido sobre SHORT            │
│              │                │ SHORT solo con plateau MUY fuerte (≥6c)       │
├──────────────┼────────────────┼──────────────────────────────────────────────┤
│ MACRO_BULL   │ TRENDING       │ T1/ET LONG (con el macro)                     │
│              │                │ SHORT vetado (contra macro)                   │
├──────────────┼────────────────┼──────────────────────────────────────────────┤
│ MACRO_BEAR   │ LATERAL_PURE   │ BB_DUAL SHORT preferido                       │
│              │                │ LONG solo con plateau OS muy fuerte           │
├──────────────┼────────────────┼──────────────────────────────────────────────┤
│ MACRO_BEAR   │ TRENDING       │ T1/ET SHORT (con el macro)                    │
│              │                │ LONG vetado                                   │
├──────────────┼────────────────┼──────────────────────────────────────────────┤
│ MACRO_NEUTRAL│ LATERAL_PURE   │ BB_DUAL ambas direcciones (backtest: ~71% WR) │
├──────────────┼────────────────┼──────────────────────────────────────────────┤
│ MACRO_NEUTRAL│ GRIS_CLEAN     │ BB_DUAL reducido + T1/ET (zona de coexistencia│
│              │ (ADX<20)       │ backtest: ~64% WR) ← hermandad de modelos     │
├──────────────┼────────────────┼──────────────────────────────────────────────┤
│ MACRO_NEUTRAL│ GRIS_NOISY     │ T1/ET preferido (ADX indica dirección         │
│              │ (ADX≥20)       │ emergente que invalida BB_DUAL)               │
├──────────────┼────────────────┼──────────────────────────────────────────────┤
│ MACRO_NEUTRAL│ TRENDING       │ T1/ET puro                                    │
└──────────────┴────────────────┴──────────────────────────────────────────────┘
```

**Capa 3 agrega el timing** dentro de cualquier combinación de Capa 1+2.
Sin Capa 3 confirmada → esperar aunque el régimen sea perfecto.

---

## Sobre la simetría del plateau

**Sí, es completamente simétrico por diseño.**

```
PLATEAU OVERBOUGHT (RSI 1h en [58,72] por ≥3 velas):
  → Precio acumuló tiempo en la parte ALTA del lateral
  → BB_DUAL SHORT: precio toca bbUpper con mecha → reversión al mid-band
  → Cardwell: el RSI está en el extremo superior del rango lateral (>65 = sobreextensión)

PLATEAU OVERSOLD (RSI 1h en [28,42] por ≥3 velas):
  → Precio acumuló tiempo en la parte BAJA del lateral
  → BB_DUAL LONG: precio toca bbLower con mecha → reversión al mid-band
  → Cardwell: extremo inferior del rango lateral (<35 = sobreventa en lateral)
```

En los análisis anteriores usé más ejemplos de SHORT porque:
1. El post-mortem del 2026-06-03 tenía 4 SHORTs perdedores (fue el detonante del análisis)
2. Los mercados en 13 meses tuvieron más señales SHORT en los datos piloto

El sistema y la lógica son idénticos en ambas direcciones.

---

## MACD como puente entre capas

El MACD merece un rol especial porque funciona en dos capas simultáneamente:

```
MACD en 4h (Capa 1 — dirección macro):
  Histograma creciendo = momentum alcista macro
  Histograma cayendo   = momentum bajista macro
  Cruce de líneas      = cambio de dirección macro

MACD en 1h (Capa 2 — confirmación de régimen):
  Si MACD 1h y CI 1h coinciden:
    MACD histograma = 0 + CI > 62 → lateral confirmado por dos vías independientes
    MACD histograma creciendo + CI cayendo → trend emergente con momentum
  
  Si MACD 1h y CI 1h contradicen:
    MACD fuerte pero CI alto → mercado indeciso (señal mixta → no operar BB_DUAL)
    MACD neutro pero CI bajo → posible squeeze resolviéndose (señal ET)
```

**Ventaja del MACD sobre ADX para esta capa:** el MACD es DIRECCIONAL (sube = alcista).
El ADX no tiene dirección. Para Capa 1 necesitamos dirección → MACD es el instrumento correcto.
Para Capa 2 (fuerza sin dirección) → ADX es el correcto.

```
MACD = qué tan fuerte Y hacia dónde
ADX  = qué tan fuerte (sin dirección)
CI   = qué tan eficiente (sin dirección)
RSI  = qué tan extremo el momentum (con dirección implícita)
```

Los cuatro miden aspectos diferentes e independientes. La convergencia de todos
da la mayor certeza posible sin adivinar el futuro.

---

## Lo que ya existe vs lo que falta construir

```
YA TENEMOS:
  ✅ CI14 en SqueezeService (1h endpoint)
  ✅ BTC MACD 4h bias en bb-scanner (solo BTC)
  ✅ RSI 1h plateau en SignalContextService
  ✅ RSI 15m series en RsiService
  ✅ BB 15m en bb-scanner
  ✅ RegimeService básico (CI zones, log de régimen en terminal)

FALTA AGREGAR:
  ❌ ADX14 en SqueezeService (por símbolo, no solo CI)
  ❌ MACD 4h por símbolo (no solo BTC)
  ❌ CI 4h por símbolo (para Capa 1 propia del símbolo)
  ❌ RegimeState completo con las 3 capas por símbolo
  ❌ Scoring que combina las 3 capas
  ❌ RSI ThesisWatcher Capa 2 (rsiAtEntry + rsiExtremePost) ← PENDIENTE CRÍTICO
```

---

## Pendiente crítico: RSI ThesisWatcher para BB_DUAL

El usuario preguntó que le recuerde esto. **Está documentado pero no implementado.**

Está en: `docs/arquitectura/colibri/bb-dual-v2/rsi-engine-bb-dual/README.md` — Parte 5

Lo que falta:
```typescript
// En ThesisState (bb-dual):
rsiAtEntry: number;      // RSI 15m al abrir la posición
rsiExtremePost: number;  // mejor RSI post-entrada en dirección correcta

// En evaluateThesis() (cada 60s con posición abierta):
// [SHORT] si rsi15m_now > rsiAtEntry → momentum NO se agotó → breakTicks += 2
// [SHORT] si rsi15m_now ≤ 50 → declinando hacia mid-band → breakTicks reset
```

Es la "inteligencia post-entrada" que diferencia un ThesisWatcher inteligente
de uno que solo mira el CI. **Debe implementarse antes de volver a producción.**

---

## Arquitectura del sistema en el motor

```
RegimeMatrix (nuevo servicio):
  tick cada 60s por símbolo:
    → Calcula Capa 1 (MACD 4h + RSI 4h)
    → Calcula Capa 2 (CI 1h + ADX 1h + RSI 1h plateau)
    → Calcula Capa 3 proxy (RSI 15m slope + posición en BB)
    → Combina → RegimeMatrixState por símbolo

  Expone:
    getState(symbol): RegimeMatrixState
    getStrategyScore(symbol, strategy): number 0-100
    onStateChange(symbol, callback): evento cuando cambia de estado

ColibriService (receptor de señales):
  Al recibir señal del scanner:
    1. matrixService.getState(symbol) → ya calculado, no recalcula
    2. matrixService.getStrategyScore(symbol, 'BB_DUAL') → confidence
    3. Si confidence > umbral → ejecutar
    4. Si confidence < umbral → reject con 'LOW_MATRIX_CONFIDENCE'

Motor → Scanner (ciclo):
  Scanner detecta oportunidad de precio (toque de banda + mecha)
  Motor evalúa si la oportunidad es válida según la matriz
  Si válida → ejecutar con capital según confidence score
```

---

## Hoja de ruta de implementación

```
FASE 0 — Producción estable (antes de todo):
  1. [ ] SL/TP 1%/1% fijo en BB_DUAL
  2. [ ] Fix LIMIT_NO_FILL
  3. [ ] RSI ThesisWatcher Capa 2 (rsiAtEntry + rsiExtremePost)

FASE 1 — Completar Capa 2 (lo que más impacto tiene ahora):
  4. [ ] ADX14 en SqueezeService + endpoint
  5. [ ] bb-dual-detector.ts: gate ADX < 25
  6. [ ] RegimeState: CI + ADX + plateau unificados

FASE 2 — Agregar Capa 1:
  7. [ ] MACD 4h por símbolo en RegimeMatrix
  8. [ ] RSI 4h por símbolo en SignalContextService
  9. [ ] Routing por Capa 1: ajustar dirección preferida

FASE 3 — Compositor completo:
  10. [ ] Scoring multi-capa por estrategia
  11. [ ] Capital adaptativo según confidence
  12. [ ] Hermandad T1/ET + BB_DUAL en zona gris

FASE 4 — Validación y calibración:
  13. [ ] Backtest con scoring multi-capa
  14. [ ] Calibrar umbrales de confidence por estrategia
```

---

## Lo que este sistema NO puede hacer — honestidad

```
No puede predecir el futuro.
No puede saber cuánto va a durar el lateral actual.
No puede determinar la dirección exacta antes de que se muestre.

Lo que SÍ puede:
  → Saber en tiempo real en qué tipo de mercado estamos (con 1-5h de lag)
  → Saber qué estrategia tiene edge estadístico en esas condiciones
  → Asignar más capital cuando las condiciones son óptimas
  → Negarse a operar cuando las condiciones son desfavorables
  → Cerrar posiciones cuando el régimen cambia en contra

Eso es suficiente para construir un sistema profesional.
La certeza absoluta no existe — la probabilidad bien calibrada sí.
```

---

*Documento creado: 2026-06-03*  
*Base: Elder Triple Screen + Cardwell + CI/ADX + RSI compositor*  
*Referencias: `adx.md`, `choppiness-index.md`, `rsi-cardwell.md`, `compositor-senales.md`*  
*Backtest validado: `ci-adx-dual-gate-analyzer.cjs`, `rsi-pattern-compositor.cjs`*
