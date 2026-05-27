# RsiContextEngine — Diseño del módulo

## Nombre y responsabilidad

**Nombre:** `RsiContextEngine`
**NestJS class:** `RsiContextEngineService`
**Archivo:** `scripts/motor/src/rsi/rsi-context-engine.service.ts`

**Responsabilidad única:**
Recibe datos RSI (1h y opcionalmente 4h) + datos de precio para un símbolo
y devuelve un `RsiContext` que describe el estado actual del mercado en términos
de patrones RSI activos. No decide si entrar — eso es el score system (Capa 1).
Solo describe QUÉ está pasando en el RSI para que otros módulos seleccionen
sus parámetros.

---

## Posición en la arquitectura

```
CAPA 1 — Score system (existente, no tocar)
  BB touch + SMC + funding → ¿ENTRO? SÍ / NO

CAPA 1B — RSI 1h gate (existente)
  40-60 gate, midline direction (pendiente) → ¿BLOQUEO?

CAPA 2 — RsiContextEngine (nuevo módulo)
  Detecta patrones RSI activos → devuelve RsiContext
  El contexto selecciona preset de parámetros (TP, SL)

CAPA 3 — Executor
  Coloca órdenes con los parámetros del preset seleccionado
```

**El RsiContextEngine NO:**
- No modifica el score
- No veta la entrada (eso es el gate existente)
- No llama a Binance directamente — recibe los datos ya calculados

---

## Interfaz de salida: RsiContext

```typescript
export interface RsiPatternActive {
  type:
    | 'DCB'                  // Dead Cat Bounce
    | 'DIVERGENCE_BEARISH'   // Precio HH, RSI LH
    | 'DIVERGENCE_BULLISH'   // Precio LL, RSI HL
    | 'FAILURE_SWING_1H'     // Wilder 4 pasos en 1h
    | 'PLATEAU_DECISION'     // Aplanchado en zona neutral
    | 'PLATEAU_OVERSOLD'     // Aplanchado en zona <40
    | 'PLATEAU_OVERBOUGHT'   // Aplanchado en zona >60
    | 'NEGATIVE_REVERSAL'    // Cardwell downtrend confirmado
    | 'POSITIVE_REVERSAL'    // Cardwell uptrend confirmado
    | 'CONVERGENCE_STRONG';  // Precio + RSI alineados 5+ velas
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  detail: string;            // Para el log: "rsi1h=42.3 priorPeak=67.1 ..."
}

export interface RsiSlopeState {
  immediate: number;          // delta 2 velas
  context: number;            // regresión lineal 3 velas
  classification: 'STRONG_UP' | 'RISING' | 'FLAT' | 'FALLING' | 'STRONG_DOWN';
}

export interface RsiContext {
  symbol: string;
  rsi1h: number;              // RSI 1h actual
  rsi1hSma: number;           // SMA(14) del RSI 1h
  slope: RsiSlopeState;
  patterns: RsiPatternActive[];   // Patrones activos (puede haber más de uno)
  preset: RsiPreset;          // Preset resultante combinando todos los patrones
  analyzedAt: string;         // ISO timestamp
}
```

---

## Presets resultantes

Los presets no definen si entrar — definen los parámetros de la operación.

```typescript
export type RsiPresetId =
  | 'DEFAULT'         // Sin patrón especial → parámetros estándar del sistema
  | 'EXTENDED_TP'     // DCB o Divergencia activa → TP más profundo
  | 'DEEP_EXTENDED'   // DCB + Divergencia coincidentes → TP máximo
  | 'CAUTIOUS'        // Señales mixtas → reducir exposición (SL más ajustado)

export interface RsiPreset {
  id: RsiPresetId;
  tp_pct: number;       // Take Profit %
  sl_pct: number;       // Stop Loss %
  sl_monitor_pct: number;  // % negativo donde activar vigilancia temprana
  description: string;  // Para el log
}

// Tabla de presets
const PRESETS: Record<RsiPresetId, RsiPreset> = {
  DEFAULT: {
    id: 'DEFAULT',
    tp_pct: 1.0,
    sl_pct: 1.0,
    sl_monitor_pct: 0.9,
    breakeven_at_pct: null,       // sin breakeven dinámico
    description: 'Sin patrón especial — parámetros estándar',
  },
  EXTENDED_TP: {
    id: 'EXTENDED_TP',
    tp_pct: 2.5,
    sl_pct: 1.0,
    sl_monitor_pct: 0.9,
    breakeven_at_pct: 1.0,        // al llegar a +1% → mover SL a entry
    description: 'DCB o Divergencia activa — TP 2.5%, SL 1%, breakeven en +1%',
  },
  DEEP_EXTENDED: {
    id: 'DEEP_EXTENDED',
    tp_pct: 3.5,
    sl_pct: 2.0,
    sl_monitor_pct: 1.8,
    breakeven_at_pct: null,       // estructura diferente — definir por separado
    description: 'DCB + Divergencia CONFIRMED (vela 1h cerrada) — estructura completa pendiente',
  },
  CAUTIOUS: {
    id: 'CAUTIOUS',
    tp_pct: 0.8,
    sl_pct: 0.8,
    sl_monitor_pct: 0.6,
    breakeven_at_pct: null,
    description: 'Señales mixtas o contexto ambiguo — reducir exposición',
  },
};
```

### Lógica de selección de preset

```typescript
function selectPreset(patterns: RsiPatternActive[], direction: 'LONG' | 'SHORT'): RsiPreset {
  const hasDCB = patterns.some(p => p.type === 'DCB' && p.confidence !== 'LOW');
  const hasDivergence = patterns.some(p =>
    (direction === 'SHORT' && p.type === 'DIVERGENCE_BEARISH') ||
    (direction === 'LONG'  && p.type === 'DIVERGENCE_BULLISH')
  );
  const hasFailureSwing1h = patterns.some(p => p.type === 'FAILURE_SWING_1H');
  const hasOpposingPattern = patterns.some(p =>
    (direction === 'SHORT' && p.type === 'DIVERGENCE_BULLISH') ||
    (direction === 'LONG'  && p.type === 'DIVERGENCE_BEARISH') ||
    (direction === 'LONG'  && p.type === 'DCB')
  );

  if (hasOpposingPattern) return PRESETS.CAUTIOUS;

  if ((hasDCB && hasDivergence) || (hasDCB && hasFailureSwing1h)) {
    return PRESETS.DEEP_EXTENDED;
  }

  if (hasDCB || hasDivergence || hasFailureSwing1h) {
    return PRESETS.EXTENDED_TP;
  }

  return PRESETS.DEFAULT;
}
```

---

## Formato de log

Cada vez que el RsiContextEngine produce un contexto:

```
┌─ 🧠 RSI CONTEXT [1h] ──────────────────────────────────┐
|  AVAXUSDT  SHORT
|  rsi1h=42.33  sma=50.57  slope=FALLING (-3.2)
|  Patrones: DCB(HIGH) DIVERGENCE_BEARISH(MEDIUM)
|  Preset → DEEP_EXTENDED  tp=3.5%  sl=2.0%
└─────────────────────────────────────────────────────────┘
ALERT:COLIBRI:RSI_CONTEXT sym=AVAXUSDT dir=SHORT preset=DEEP_EXTENDED patterns=DCB,DIVERGENCE_BEARISH
```

---

## EXTENDED_TP — Gestión de la operación

### Estructura de riesgo/beneficio

```
Entrada:         precio entry (BB touch)
SL:              -1.0% desde entry  ← igual que DEFAULT, riesgo no cambia
TP:              +2.5%
Breakeven:       cuando precio llega a +1.0% → SL se mueve a entry price

Resultado posible:
  Peor caso:     precio llega a +1% (activa breakeven) → luego revierte → 0% (empate)
  Caso normal:   precio llega a +2.5% → TP hit → +2.5%
  Peor real:     precio no llega a +1% y cae → SL hit → -1.0%
```

**El SL downside no cambia.** La diferencia con DEFAULT es que si el mercado va a favor,
el sistema protege la ganancia en el nivel del TP default (+1%) y deja correr hasta 2.5%.

El mecanismo de vigilancia temprana (profit lock a -0.9%) queda sin cambios —
protege el downside, no interfiere con el upside.

### DEEP_EXTENDED — pendiente de diseño

La estructura completa de DEEP_EXTENDED (SL 2%, TP 3.5%) cambia el riesgo real
y requiere diseño específico. Anotado como pendiente — no implementar hasta
validar manualmente 5+ casos de DCB CONFIRMED + Divergencia CONFIRMED coincidentes.

---

## Confirmación CONFIRMED por vela fresca (early confirmation)

### El problema de timing

Un DCB en 1h puede tardar hasta 60 minutos en cerrar su vela de confirmación.
Si esperamos el cierre, la señal 15m ya pasó. La solución es usar los datos
intra-candle de la vela 1h actual vía las velas 15m que la componen.

### Condiciones para CONFIRMED early (vela 1h abierta)

```
Condición RSI (pérdida de fuerza intra-candle):
  3+ velas 15m consecutivas con RSI slope negativo
  dentro de la vela 1h actual

Condición precio (movimiento confirmando dirección):
  precio ya se movió ≥0.3% en la dirección del trade
  desde el BB touch / punto de entrada
  → confirma que el movimiento arrancó, no es ruido

Condición contexto:
  DCB en Fase 2 (bounce activo, RSI 40-55, RSI < SMA 1h)
  + lo anterior

Resultado: CONFIRMED early → EXTENDED_TP (nunca DEEP_EXTENDED)
```

### Por qué 0.3% y no más

Con TP 2.5%, un precio que ya se movió 0.3% en dirección deja 2.2% por capturar.
R:R sigue siendo favorable (2.2 : 1.0).
Si usáramos 0.5%+ el sistema estaría persiguiendo la entrada — inaceptable para scalping.

### Riesgo a registrar en el log

El SL es siempre desde entry price, no desde el BB touch original.
Si el precio se movió 0.3% antes de confirmar el contexto, la entrada real
es 0.3% peor que el BB touch. Esto debe quedar explícito en el log:

```
rsi_context_early_confirmation=true
price_moved_at_context=0.31%
effective_sl_from_entry=1.0%
effective_sl_from_bb_touch=1.31%
```

### CONFIRMED por vela cerrada vs vela fresca

```
Vela 1h CERRADA confirmando DCB:
  → EXTENDED_TP o DEEP_EXTENDED (si coincide con Divergencia)
  → Mayor certeza, sin riesgo de reversión intra-candle

Vela 1h ABIERTA (fresh candle):
  → EXTENDED_TP únicamente
  → 3+ velas 15m bajistas + precio ≥0.3% a favor
  → Riesgo: última vela 15m puede revertir antes del cierre 1h
```

---

## Regla operacional — CONFIRMED vs FORMING

### Decisión de arquitectura (Mayo 2026)

```
RsiContextEngine devuelve tres estados por patrón:

  CONFIRMED → preset activo (EXTENDED_TP o DEEP_EXTENDED)
              El patrón 1h completó sus condiciones.
              La señal 15m llegó tarde en el ciclo del patrón 1h → alta calidad.
              → Cambiar parámetros de la operación.

  FORMING   → DEFAULT preset obligatorio.
              El patrón 1h está en progreso pero no confirmado.
              NO cambiar parámetros. NO especular.
              → Log: rsi_context_forming=<PATTERN_TYPE> (para análisis post-trade).
              → Acumular datos: ¿el patrón confirmó dentro de 2h post-entrada?

  ABSENT    → DEFAULT preset.
              Sin patrón activo identificado.
```

### Por qué no actuar sobre FORMING

El timing mismatch es estructural:

```
DCB 1h:  tarda 2-4 horas en confirmar (Fase 3 = bounce falla 2+ velas 1h)
15m FS:  confirma en 15-30 minutos

→ El 15m casi siempre confirma MIENTRAS el DCB 1h sigue en FORMING.
→ Usar FORMING para cambiar preset = especulación sin respaldo empírico.
```

Actuar sobre FORMING mezclaría dos cosas distintas:
la confirmación técnica del patrón (lo que tenemos) con la predicción de que
completará (lo que no sabemos). El sistema Colibrí no especula — valida.

### FORMING como mecanismo de aprendizaje

Cada operación con contexto FORMING queda en el log con:
```json
{
  "rsi_context_status": "FORMING",
  "rsi_context_pattern": "DCB",
  "rsi_1h_at_entry": 42.3,
  "rsi_1h_sma_at_entry": 50.6
}
```

Post-trade analysis (20-30 casos):
```
¿Cuándo FORMING_DCB al momento de entrada, el patrón confirmó dentro de 2h?
  Si > 70% → FORMING puede justificar EXTENDED_TP con datos reales detrás.
  Si < 70% → seguir con DEFAULT, FORMING no es predictivo suficiente.
```

El criterio de activación de FORMING como preset está basado en datos reales,
no en intuición. Hasta tener esos datos → DEFAULT siempre.

---

## Timing de ejecución en el flujo

```
BB dispara señal
  → Score system (Capa 1) → ENTRAR
  → RSI 15m: no confirmado → PENDING_ENQUEUE
                   ↓
       [ACÁ] RsiContextEngine calcula contexto
             → adjunta RsiContext al PendingSignal
             → No está en el camino crítico (tenemos al menos 60s)

Cada 60s el pending ticks:
  → Si DCB estaba FORMING → RsiContextEngine re-evalúa
    (el 1h puede haber avanzado hacia CONFIRMED)
  → RSI 15m confirma:
       RsiContext = CONFIRMED → entrada con preset activo
       RsiContext = FORMING   → entrada con DEFAULT + log
       RsiContext = ABSENT    → entrada con DEFAULT

Executor recibe señal + preset ya determinado → sin latencia adicional en ejecución.
```

**El RsiContext se calcula al enqueue y se re-evalúa en cada retry.**
Al momento de ejecutar, el preset ya está listo — el executor no espera nada nuevo.

---

## Fase de implementación

### Fase 1 — MVP (DCB + Slope)
- DCB detection con estados CONFIRMED / FORMING / ABSENT
- RSI slope (sin costo extra de API, usa datos RSI 1h existentes)
- Presets DEFAULT / EXTENDED_TP (DEEP_EXTENDED solo post-validación manual)
- Log completo del contexto en cada señal y cierre
- Acumulación de datos FORMING para análisis post-30 trades

### Fase 2 — Divergencia Regular (post-análisis Fase 1)
- Pivot detection algorithm
- Bearish / Bullish divergence con filtros (amplitude ≥8, extreme zone)
- DEEP_EXTENDED cuando DCB CONFIRMED + Divergencia CONFIRMED coinciden

### Fase 3 — Contexto completo (post-50 trades)
- Failure Swing 1h
- Cardwell Reversals
- Convergence detector
- Preset CAUTIOUS cuando señales contradictorias detectadas
- Decisión sobre FORMING como preset (basada en datos acumulados)

---

## Notas de implementación

**API calls necesarias por símbolo:**
- RSI 1h: reusar la misma consulta del gate existente (sin costo adicional)
- Precio 1h para pivot detection (Fase 2): 1 llamada extra, ~50 velas
- Fase 1 (solo DCB + Slope): sin llamadas adicionales

**No bloquea la entrada:**
Si RsiContextEngine falla (timeout, error) → cae a DEFAULT automáticamente.
El módulo enriquece la operación, nunca la bloquea.

**Criterio para activar DEEP_EXTENDED (SL 2% / TP 3.5%):**
Validar manualmente 5+ casos donde DCB CONFIRMED + Divergencia CONFIRMED
coinciden → verificar que SL 2% + TP 3.5% hubiera mejorado resultado.
Solo activar en producción con esa evidencia.
