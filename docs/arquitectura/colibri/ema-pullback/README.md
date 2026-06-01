# EMA Pullback — Estrategia de Entrada en Tendencia

> Iniciada: 2026-06-01
> Estado: **diseño arquitectónico — pendiente de backtesting**
> Motivación: el scanner BB solo detecta extremos (counter-trend). En mercados en tendencia
> pierde todas las entradas de continuación. Esta estrategia cubre ese gap.

---

## ⚠️ Hallazgo crítico post-investigación (2026-06-01)

**El EMA 20 pullback sin filtros tiene WR ~48% — prácticamente moneda al aire.**
El 60-75% WR documentado es el resultado DESPUÉS de aplicar filtros de régimen (CI).

**El CI no es un extra — ES lo que crea el edge.** Sin el switch lateral/trending,
la estrategia no justifica su construcción. El sistema dual-mode es el core, no el complemento.

→ Ver análisis completo: `certezas-dudas.md`

---

## El problema que resuelve

El scanner actual (BB 20p, 2σ) es inherentemente counter-trend:
- Dispara cuando el precio toca la banda extrema (percentil 95%)
- En tendencia: el precio nunca llega al extremo opuesto → **0 señales durante las mejores oportunidades**

**Observado en SOL 2026-06-01:** caída de $83 → $79 en varias horas. Múltiples puntos de
entrada SHORT en el medio de la tendencia (pullbacks al EMA 20). El BB no detectó ninguno
hasta que el precio rebotó a la banda superior, tarde en el movimiento.

```
BB scanner (actual):
  Señal en precio = banda extrema → siempre contra la tendencia

EMA Pullback (nuevo):
  Señal en precio = retesteo del EMA 20 en tendencia confirmada → a favor de la tendencia
```

Son complementarios: cada uno activo cuando el otro es ciego.

---

## Arquitectura — diseño de dos sistemas paralelos

```
ACTUAL (sigue funcionando):
  colibri-scanner.cjs  →  POST /colibri/signal  →  Motor NestJS
  (BB touch detector)                               (filtros + worker + trade)

NUEVO (paralelo, mismo endpoint):
  ema-scanner/         →  POST /colibri/signal  →  Motor NestJS
  (EMA pullback)                                    (mismos filtros + worker)
```

El motor no necesita cambios. Ambos scanners usan el mismo protocolo `ColibriSignal`.
El campo `signal_source: 'BB' | 'EMA_PULLBACK'` diferencia el origen para analytics.

### Estructura interna del scanner (socket pattern)

```
scripts/motor/src/ema-scanner/
  ├── ema-scanner.module.ts
  ├── ema-scanner.service.ts          ← orquestador, loop cada 1min por símbolo
  │
  ├── engines/
  │   ├── regime.engine.ts            ← CI(14): calcula régimen de mercado
  │   ├── trend-state.engine.ts       ← EMA 20 slope, candles en tendencia, bias
  │   └── pullback.engine.ts          ← detecta pullback al EMA con condiciones
  │
  ├── filters/
  │   ├── rsi-pullback.filter.ts      ← RSI 50-58 distingue pullback de reversión
  │   └── volume-dryup.filter.ts      ← vol declinante confirma pullback auténtico
  │
  └── signal-emitter.ts               ← formatea ColibriSignal y POST al motor
```

Cada engine es una **función pura testeable**. El `ema-scanner.service.ts` los orquesta
igual que `RsiPatternFilter` orquesta los sub-evaluadores en Colibrí.

---

## La señal — cómo se detecta

### Condiciones para SHORT en downtrend (simétrico para LONG)

```
1. RÉGIMEN TRENDING (CI opcional en producción, no en backtesting):
   CI(14) < 40 → mercado en tendencia, BB touches son trampas

2. EMA 20 EN PENDIENTE BAJANTE:
   precio < EMA 20 por ≥ 5 velas consecutivas
   EMA 20 con slope negativo (cierra más bajo que hace 3 velas)

3. PULLBACK AL EMA:
   precio se acercó al EMA 20 desde abajo (dentro de ±0.3% del EMA)
   sin cruzar el EMA hacia arriba (no hay ruptura, es solo retesteo)

4. RSI EN ZONA DE PULLBACK:
   RSI 15m subió a zona 50-58 durante el pullback
   RSI no superó 60 sostenidamente (si cruza 60 = posible reversión, no pullback)

5. VOLUMEN DECLINANTE:
   vol de las últimas 2-3 velas del pullback < promedio de las 10 velas previas
   (compradores sin fuerza = pullback agotándose)

6. VELA DE RECHAZO (opcional, mejora el score):
   última vela cierra por debajo del EMA
   mecha superior visible (precio intentó romper y fue rechazado)
   CLV < 0 de la vela de rechazo (cierre en mitad baja del rango)

→ Si condiciones 1-5 cumplen: generar ColibriSignal
→ La vela de rechazo suma puntos al score (no es obligatoria para la señal)
```

### Post-señal: reutiliza el 100% del sistema actual

```
ColibriSignal (EMA_PULLBACK)
    ↓
Motor NestJS — misma cadena
    ├── Filtro per-símbolo (mismo)
    ├── RSI Pattern Filter (detectará M1/M2/M3 según el contexto RSI)
    ├── Worker de confirmación (mismo)
    └── Guard + Pressure post-entrada (mismo)
```

La señal BB marca el "momento de interés". El RSI Pattern Filter y los workers
siguen siendo los gatekeepers de la entrada real. La diferencia es solo el trigger.

---

## Relación con el Choppiness Index (CI)

El CI no es obligatorio para el funcionamiento básico. Actúa como selector de modo:

```
CI > 61.8 → régimen lateral → BB scanner activo, EMA scanner inactivo
CI < 40   → régimen tendencia → EMA scanner activo, BB scanner reducido/inactivo
CI 40-61.8 → transición → ambos con score reducido
```

**Para backtesting inicial**: sin CI (modo ciego). Los dos scanners se ejecutan independientemente
sobre los datos históricos. Primero validamos que cada señal tenga edge por sí sola,
luego agregamos el selector de régimen.

**Para producción eventual**: el CI convierte los dos scanners en un sistema adaptativo que
cambia de modo según el mercado. Coexistencia o switch — se decide con los datos del backtest.

---

## Backtesting — integración con el sistema actual

### Principio: cambiar solo el detector de señal

```
ACTUAL (BB backtest):
scripts/backtesting/pilar2-direccional/colibri/sim/
  ├── backtest-runner.ts     ← lee klines → detecta BB signals → RSI filter → TP/SL
  ├── rsi-pattern.sim.ts     ← REUSAR sin cambios
  ├── klines-cache.ts        ← REUSAR sin cambios
  └── decline-5m.sim.ts      ← REUSAR sin cambios

NUEVO (EMA pullback backtest):
scripts/backtesting/pilar2-direccional/ema-pullback/sim/
  ├── backtest-runner.ts     ← COPIA del colibri, cambia solo el detector
  ├── ema-signal.sim.ts      ← NUEVO: detecta EMA pullback en lugar de BB touch
  ├── rsi-pattern.sim.ts     ← MISMO archivo (symlink o copia)
  └── klines-cache.ts        ← MISMO archivo (symlink o copia)
```

**La única función nueva es `detectEmaPullbackSignal()`** que reemplaza la detección de BB touch.
Todo lo posterior — RSI filter, TP/SL, stale check, output JSON — idéntico.

### Modo blind (fase 1)

Sin CI, sin modo switch. El backtest simplemente recorre el histórico y genera una señal
cada vez que detecta un pullback al EMA 20 válido. El sistema de backtest existente
evalúa si hubiera entrado y si hubiera ganado. Igual que fue la primera estrategia.

---

## Coexistencia con el Dual BB actual

El scanner BB actual (`colibri-scanner.cjs`) tiene arquitectura no modular (un solo archivo CJS).
El EMA scanner se construye con la arquitectura socket desde cero.

**Esto resuelve dos cosas en paralelo:**
1. Nueva estrategia con mejor detección de señal
2. Referencia de arquitectura para refactorizar el BB scanner en el futuro

Una vez que el EMA scanner esté validado, el BB scanner puede ser refactorizado siguiendo
el mismo patrón — engines, filters, emitter — sin cambiar el comportamiento.

---

## Documentos en esta carpeta

| Archivo | Qué documenta |
|---|---|
| [README.md](README.md) | Este archivo — visión general y arquitectura |
| [signal-detection.md](signal-detection.md) | Lógica exacta de detección de señal EMA pullback |
| [regime-engine.md](regime-engine.md) | Choppiness Index — cálculo, thresholds, integración |
| [backtest-plan.md](backtest-plan.md) | Plan de backtesting — qué medir, cómo comparar con BB |
| [certezas-dudas.md](certezas-dudas.md) | Qué está respaldado por literatura y qué hay que validar |

---

*Creado: 2026-06-01*
*Fuentes: investigación en literatura de scalping, Choppiness Index, EMA pullback, regime detection*
*Ver también: `../signals/README.md` | `../entry-mechanisms/README.md`*
