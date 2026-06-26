# 07 — Aplicación al IC Matrix

## El problema que queremos resolver

El IC Matrix detecta picos RSI y entra. El sistema es robusto globalmente
(WR 88%+ OOS) pero tiene un punto ciego: no distingue **qué forma tenía el RSI**
antes del pico. Un recovery bounce desde oversold tiene la misma firma puntual
que una distribución genuina.

Los módulos 01-06 proveen las herramientas. Este documento las integra.

---

## Capa de contexto RSI — nuevo componente

Propuesta: agregar un módulo `rsi-shape-context` que corre en paralelo al
scanner actual y produce un objeto de contexto por señal:

```typescript
interface RsiShapeContext {
  // Trayectoria
  trajectory: 'FROM_ABOVE' | 'FROM_BELOW' | 'NEUTRAL';
  trajectoryConfidence: 'HIGH' | 'MEDIUM' | 'LOW';
  barsSinceExtremeZone: number;    // cuántas velas desde que salió de >65 o <35

  // Forma
  shape: ShapeType;                // M_TOP, W_BOTTOM, V_BOTTOM, etc.
  pivotSequence: PivotToken[];     // últimos 4 tokens: ['HP','LP','LV',...]

  // Velocidad
  approachVelocity: number;        // velocidad llegando al pico (neg = bajando)
  dropVelocity: number;            // velocidad después del pico (neg = bajando)
  isRisingApproach: boolean;       // llegó subiendo rápido (sospechoso para SHORT)

  // Divergencia (si precio disponible)
  hasBearishDivergence?: boolean;
  hasBullishDivergence?: boolean;
}
```

---

## Ajuste de score Lupa según contexto de forma

El contexto RSI no reemplaza el score Lupa actual — lo **modifica**.
Se propone una escala de ajuste:

```typescript
function applyRsiShapeAdjustment(
  baseScore: number,
  ctx: RsiShapeContext,
  direction: 'SHORT' | 'LONG',
): { adjustedScore: number; adjustments: string[] } {

  let delta = 0;
  const adjustments: string[] = [];

  // ─── Trayectoria ───
  if (direction === 'SHORT') {
    if (ctx.trajectory === 'FROM_ABOVE' && ctx.trajectoryConfidence === 'HIGH') {
      delta += 1;
      adjustments.push('+1 trajectory FROM_ABOVE (HIGH)');
    }
    if (ctx.trajectory === 'FROM_BELOW' && ctx.trajectoryConfidence === 'HIGH') {
      delta -= 2;
      adjustments.push('-2 trajectory FROM_BELOW (recovery bounce)');
    }
    if (ctx.trajectory === 'FROM_BELOW' && ctx.trajectoryConfidence === 'MEDIUM') {
      delta -= 1;
      adjustments.push('-1 trajectory FROM_BELOW (MEDIUM confidence)');
    }
  }

  // ─── Forma ───
  if (direction === 'SHORT') {
    if (ctx.shape === 'M_TOP' || ctx.shape === 'DESCENDING_PEAKS') {
      delta += 1;
      adjustments.push(`+1 shape ${ctx.shape}`);
    }
    if (ctx.shape === 'V_BOTTOM' || ctx.shape === 'W_BOTTOM' || ctx.shape === 'ASCENDING_VALLEYS') {
      delta -= 2;
      adjustments.push(`-2 shape ${ctx.shape} (adverso para SHORT)`);
    }
  }

  // ─── Velocidad de aproximación ───
  if (direction === 'SHORT' && ctx.isRisingApproach) {
    delta -= 1;
    adjustments.push('-1 RSI llegó subiendo rápido (recovery signature)');
  }
  if (direction === 'SHORT' && ctx.approachVelocity < -1.0) {
    delta += 1;
    adjustments.push('+1 RSI llegó cayendo rápido (distribución)');
  }

  // ─── Divergencia ───
  if (direction === 'SHORT' && ctx.hasBearishDivergence) {
    delta += 2;
    adjustments.push('+2 divergencia bearish precio/RSI');
  }
  if (direction === 'SHORT' && ctx.hasBullishDivergence) {
    delta -= 1;
    adjustments.push('-1 divergencia bullish activa (contexto adverso)');
  }

  // ─── Secuencia de tokens ───
  const seq = ctx.pivotSequence.slice(-2).join(',');
  if (direction === 'SHORT') {
    if (['LP,LV', 'LP,LP', 'HP,LP'].includes(seq)) {
      delta += 1;
      adjustments.push(`+1 pivot sequence bearish: [${seq}]`);
    }
    if (['HV,HP', 'LV,HV', 'HV'].includes(seq)) {
      delta -= 1;
      adjustments.push(`-1 pivot sequence bullish: [${seq}]`);
    }
  }

  return {
    adjustedScore: Math.max(0, baseScore + delta),
    adjustments,
  };
}
```

---

## Caso ENAUSDT 2026-06-25 — Simulación retrospectiva

Si el módulo `rsi-shape-context` hubiera estado activo:

```
Pico RSI: 51.2
Contexto detectado:
  trajectory: FROM_BELOW (HIGH confidence)
    → RSI cruzó desde <35 hace 3 velas, barsAgo=3
  shape: V_BOTTOM (valley en 45, recovery inmediata a 51)
  isRisingApproach: true (velocity +1.8 pts/vela en los 3 bars antes del pico)
  pivotSequence: [LV, HV] → bullish pattern
  hasBearishDivergence: false
  hasBullishDivergence: true (precio hizo HH mientras RSI hacía LH desde el flush)

Score base CIMA (Lupa V2): 2 (rsi1h ok, drop ok)
Ajustes:
  -2  trajectory FROM_BELOW (HIGH)
  -2  shape V_BOTTOM
  -1  RSI llegó subiendo rápido
  -1  pivot sequence bullish [LV, HV]
  -1  divergencia bullish

Score ajustado: 2 - 7 = -5 → VETO (score < 0)
```

La señal habría sido vetada antes de ejecutar.

---

## Prioridad de implementación

### Fase 1 — Validar hipótesis (1 test, 1 semana)
Agregar `rsiShapeContext` al extractor del framework de backtesting.
Correr el sweep de CIMA signals OOS separando por:
- `trajectory === 'FROM_BELOW'` vs `'FROM_ABOVE'`
- `shape === 'V_BOTTOM'` vs resto

Si WR de `FROM_BELOW` < 85% y `FROM_ABOVE` > 95% → hipótesis confirmada.

### Fase 2 — Implementar en producción (1 día)
Si Fase 1 confirma, agregar el módulo al `ic-matrix.service.ts` como
capa adicional antes del Trigger 1m. No reemplaza nada — solo ajusta
el score Lupa y puede veto si score < 2.

### Fase 3 — Divergencia (2-3 días)
Agregar tracking paralelo de pivotes precio + RSI para detectar divergencia.
Es el ajuste de mayor calidad (+2 score cuando confirmado) pero requiere
más datos.

---

## Lo que NO hacer

1. **No parchear con umbrales fijos** — el `cima-origin-gate.ts` demostró
   que `min(RSI_last_N_bars) < threshold` no discrimina. La trayectoria
   con state machine es más precisa.

2. **No sobreajustar** — si la Fase 1 muestra diferencia pequeña (<3pp WR),
   no implementar. El sistema actual con 88%+ WR es sólido. Solo implementar
   si el delta es estadísticamente significativo.

3. **No agregar todos los módulos a la vez** — trayectoria primero,
   validación de backtest, luego forma y velocidad, nueva validación.
   Iteración: una variable a la vez.
