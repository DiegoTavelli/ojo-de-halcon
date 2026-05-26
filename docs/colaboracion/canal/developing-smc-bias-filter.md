# Developing: SMC Bias como Filtro de Tendencia en Colibrí

> Sesión 2026-05-25 — Diego + Claude
> Estado: investigación activa, implementación parcial, pendiente de completar

---

## Problema que origina esta investigación

Hoy LINK tuvo 3 trades SHORTs consecutivos con pérdidas. AVAX tuvo 3-4 entradas
en la misma dirección, muchas re-entradas en la misma ola. El denominador común:
**el motor entraba en señales BB válidas en 15m pero en contexto de tendencia alcista
clara en timeframes superiores.**

En 1h LINK estaba "walking the upper band" desde el 24 a la noche. En 15m el BOS
verde (alcista) estaba activo todo el día. El scanner detectaba toques de BB superior
en 15m (señal SHORT técnicamente correcta) pero eran pullbacks dentro de una tendencia
alcista — no reversiones reales.

---

## Experiencias del día — casos documentados

### LINK — 3 trades SHORT perdedores

| Trade | Hora UTC | Entry | bb_pct | smc | Outcome | PnL |
|---|---|---|---|---|---|---|
| 1 | 09:41 | 9.524 | 0.65 | BOS alcista 15m | SL_HIT | -$9.15 |
| 2 | 10:21 | 9.541 | 1.053 | precio fuera BB sup | SL_HIT | -$8.50 |
| 3 | 11:23 | 9.550 | 0.384 | BB expandida por spike | SL_HIT | -$1.01 |

**Diagnóstico:** Trade 1 y 2 en la misma ola alcista. Trade 3 con BB distorsionada
por spike de volumen de las 08:00 UTC — `bb_pct=0.384` no significaba "zona baja real"
sino "zona baja de una banda muy ancha por spike previo".

### AVAX — re-entradas en cadena

| Trade | Hora UTC | Entry | bb_pct | Outcome | PnL |
|---|---|---|---|---|---|
| 1 | 09:48 | 9.368 | 0.855 | SL_HIT | -$8.18 |
| 2 (manual) | ~14:31 | 9.472 | 1.589 | Cerrado manual +$3.5 | +$3.28 |
| 3 (motor) | 14:43 | 9.442 | 0.833 | RECONCILER/SL | -$1.42 |

**Diagnóstico:** trade 2 bien cronometrado (CHoCH en 1m en el pico), casi llegó al TP.
Re-entradas del motor en trades 3+ fueron re-entradas en la misma ola sin gate.

### DOT — positivo

| Trade | Hora UTC | Entry | Outcome | PnL |
|---|---|---|---|---|
| 1 | 10:39 | 1.267 | TP (RECONCILER) | +$17.94 |

DOT entró bien, tendencia bajista alineada, un solo trade, ganó. Contraste claro vs
LINK/AVAX donde la tendencia estaba en contra.

---

## Soluciones implementadas hoy (2026-05-25)

### 1. SL Gate — re-entrada bloqueada post-SL_HIT

**Estado:** implementado y en producción.

**Lógica:**
- Cuando `outcome = SL_HIT` → activar `sl_gate_active: true` en `colibri-state.json`
- Próxima señal misma dirección: evalúa `bb_pct` del buffer 15m actual
- `bb_pct > 0.4` → SKIP (`ALERT:COLIBRI:SL_GATE`)
- Loop de validación cada 2 min: cuando `bb_pct ≤ 0.4` → limpiar gate automáticamente
  (`ALERT:COLIBRI:SL_GATE_CLEARED`)

**Problema detectado:** el gate se limpia por `bb_pct ≤ 0.4` pero una señal SHORT
legítima llega con `bb_pct ~0.9-1.0` (toca la banda superior). El gate nunca se
limpiaría vía señal. Por eso el loop de validación usa `getCurrentBbPct()` del buffer
para monitorear proactivamente.

**Limitación conocida:** es reactivo, no proactivo. Bloquea la segunda entrada en la
misma ola, pero no detecta que la ola completa está en tendencia contraria.

**Archivos modificados:**
- `scripts/motor/src/colibri/colibri.service.ts` — `onClose()` activa gate, `onSignal()`
  chequea gate en step 3.5, `validateStateVsBinance()` loop de limpieza
- `scripts/motor/src/colibri/entry-filters/rsi-pattern.filter.ts` — método
  `getCurrentBbPct(symbol)` agregado

**Nota de arquitectura:** `getCurrentBbPct` en `RsiPatternFilter` es un parche —
calcula bb_pct 15m sobre el buffer existente para el monitor del gate. En el diseño
limpio esto debería venir de `SmcService` con un timeframe mayor, no de un cálculo
adhoc en el filtro de RSI.

---

## Lo que aprendimos hoy — conceptos SMC validados

### BOS vs CHoCH — cómo leerlos

```
BOS verde (alcista)  = precio rompió un máximo previo hacia arriba
                     = estructura alcista confirmada
                     = SHORTs van en contra de la tendencia

CHoCH bajista        = primer quiebre de estructura alcista (señal temprana)
                     = posible cambio, NO confirmación todavía
                     = recién cuando rompe el mínimo previo → BOS bajista → cambia estructura

BOS rojo (bajista)   = precio rompió mínimo previo hacia abajo
                     = estructura bajista confirmada → SHORTs alineados
```

**En la entrada de AVAX de hoy:** BOS verde activo en 15m, `swingBias 1h = BULLISH`.
El CHoCH bajista del 1m (la caída de 12:15) fue la señal temprana que el motor detectó
como reversal, pero en 15m y 1h la estructura seguía alcista. El motor entró en el
CHoCH de 1m que es demasiado micro.

### BB multi-timeframe — "Walking the Band"

El problema de usar solo BB 15m para detectar toques es que en tendencia fuerte el
precio puede "caminar" la banda superior durante horas — tocándola repetidamente sin
revertir. Cada toque en 15m parece una señal SHORT válida pero son pullbacks dentro
de la tendencia.

**Detección de "walking the band" en 1h:**
- `bb_pct_1h > 0.65` por 3+ velas cerradas consecutivas → tendencia alcista sostenida
- En ese estado: SHORTs en 15m tienen WR degradado (confirmado por datos del analyzer)

### smc4hBias — hallazgo del analyzer (datos reales 365d)

Corrimos el analyzer sobre todos los símbolos. El `smc4hBias` del backtest muestra:

| Símbolo | SHORT + smc4h BULLISH WR | SHORT + smc4h BEARISH WR | Acción |
|---|---|---|---|
| AVAX | 56.1% (N=114) | 63.9% (N=144) | **Penalizar -2 score** |
| LINK | 56.9% (N=109) | 61.9% (N=160) | **Penalizar -1 score** |
| NEAR | 62.0% (N=92) | 56.0% (N=168) | **No tocar — invierte** |
| SOL | 60.2% (N=108) | 54.8% (N=157) | **No tocar — invierte** |
| DOT | 57.6% (N=85) | 58.9% (N=185) | **No tocar — flat** |

**Conclusión clave:** el efecto NO es uniforme. Para AVAX y LINK tiene sentido penalizar
SHORTs cuando 4h es BULLISH. Para NEAR y SOL el efecto se invierte — el análisis
sugiere que esas coins tienen más reversiones exitosas contra la tendencia 4h.

**Por qué no es un veto global:** aplicar un veto uniforme "SHORT vetado si 4h BULLISH"
destruiría NEAR y SOL. Debe ser per-símbolo en los filtros existentes.

---

## Diseño propuesto — SmcBiasFilter limpio

### Problema de arquitectura actual

`smc4hBias` existe en el backtest pero **no está en `ColibriSignal`**. El scanner
no lo envía actualmente. Para usarlo en producción hay dos opciones:

**Opción A — El scanner calcula y envía `smc4hBias`:**
- Scanner pide velas 4h a Binance, corre SMC engine, envía el bias en la señal
- Costo: latencia extra en cada señal del scanner
- Ventaja: datos frescos en cada señal

**Opción B — El motor lo calcula vía SmcService en el momento de la señal:**
- `SmcService` ya existe con caché por `symbol:interval` (TTL 1h para velas 1h)
- `ColibriService.onSignal()` llama `SmcService.getSmc({symbol, interval: '1h'})`
  antes del filtro per-símbolo
- Agrega `smc1hBias` al objeto de señal enriquecido antes de pasarlo al filtro
- Ventaja: arquitectura limpia, reutiliza infraestructura existente, caché evita latencia

**Preferencia: Opción B.** SmcService ya lo tiene todo. No es un parche — es el
uso correcto del servicio que fue diseñado para esto.

### Flujo propuesto con SmcBiasFilter

```
onSignal(signal):
  1. Chequear global enabled
  2. Chequear params del símbolo
  3. Chequear posición abierta
  3.5. SL gate check (ya implementado)
  3.6. [NUEVO] Enriquecer señal con SmcService:
       smc1h = await SmcService.getSmc({symbol, interval: '1h'})
       signal.smc1hBias = smc1h.swingBias  // 'BULLISH'|'BEARISH'|'NEUTRAL'
  4. Filtro per-símbolo (recibe señal enriquecida con smc1hBias)
  5. Capital check
  6. EntryFilters (RsiPattern, etc.)
  7. Ejecutar
```

Los filtros per-símbolo (avax.filter.ts, link.filter.ts) ya saben cómo usar el campo —
es exactamente igual a como usan `btcBias` hoy. Mínimo cambio en filtros existentes.

### Cambios requeridos para implementar

1. **`colibri.config.ts`** — agregar `smc1hBias?: 'BULLISH' | 'BEARISH' | 'NEUTRAL'`
   a `ColibriSignal`

2. **`colibri.service.ts`** — inyectar `SmcService`, en step 3.6 llamarlo y enriquecer
   la señal. La señal pasa al filtro ya con el campo disponible.

3. **`colibri.module.ts`** — importar `SmcModule` si no está importado

4. **`avax.filter.ts`** — agregar penalización SHORT + smc1h BULLISH: `-2 score`

5. **`link.filter.ts`** — agregar penalización SHORT + smc1h BULLISH: `-1 score`

6. **NEAR, SOL, DOT** — no tocar (datos no justifican cambio)

### SL Gate — migración pendiente

El monitor del sl_gate en `validateStateVsBinance()` usa `getCurrentBbPct()` de
`RsiPatternFilter` (parche). Una vez implementado el SmcService en el flujo de señal,
el gate debería limpiarse cuando `SmcService.getSmc({interval:'1h'}).swingBias`
cambia de BULLISH a NEUTRAL/BEARISH — no por `bb_pct`.

Esto es más semántico: el gate se limpia cuando la tendencia real cambió, no cuando
el precio alcanzó cierto percentil de banda.

---

## Preguntas abiertas — para próximas sesiones

1. **¿Cuándo limpiar el SL gate?** ¿Por bb_pct 15m (actual, rápido) o por swingBias 1h
   (más correcto, más lento)? Trade-off: velocidad de recuperación vs precisión.

2. **¿smc1h o smc4h para el filtro?** El backtest tenía `smc4hBias`. Para el motor
   ¿usamos 1h (más reactivo) o 4h (más estable)? Necesitamos comparar ambos en
   backtest una vez que tengamos el campo en la señal.

3. **Para NEAR y SOL — ¿qué feature discrimina?** El efecto invertido sugiere que
   esas coins tienen dinámica distinta. Puede ser `btcBias × smc4hBias` combinados
   (la matriz 2D del analyzer podría revelarlo).

4. **bb_width_pct como filtro de señales débiles:** el trade 3 de LINK (vol=4.95x,
   bb_pct=0.384) fue distorsionado por un spike de volumen anterior que infló las
   bandas. Un filtro de `bb_width_pct` muy alto en el momento de la señal podría
   detectar esto: "bandas demasiado anchas = toque sin fuerza real". Ya está en el
   pendiente como feature a agregar al scanner.

5. **Garza (LONG lento en divergencia alcista):** estrategia pendiente de backtest.
   En el contexto de hoy, cuando AVAX/LINK suben con tendencia clara, Garza sería
   el instrumento correcto (LONG en la corrección) en lugar de SHORT contra tendencia.
   Ver `para-ingeniero.md` para el diseño completo.

---

## Próximo paso inmediato

Implementar SmcBiasFilter (Opción B) y penalizaciones en avax.filter.ts y link.filter.ts.
Prerequisito: confirmar que `smc4hBias` no viene del scanner → agregar enriquecimiento
en `ColibriService.onSignal()` vía SmcService existente.

**Estimado:** 1 sesión de desarrollo — ~40 líneas de código real + build + validación.
