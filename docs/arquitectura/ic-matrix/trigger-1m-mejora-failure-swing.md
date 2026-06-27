# Trigger 1m — Sistema Bidireccional FS15m ↔ MFS1m

> Iniciado: 2026-06-23 — análisis forense BNBUSDT.
> Actualizado: 2026-06-23 — síntesis completa, modelo de dos traders institucionales.
> Estado: **diseño maduro — pendiente de segunda corrida backtest e implementación**.

---

## Marco conceptual — dos traders en diálogo

Pensar el sistema como dos traders institucionales especializados en timeframes distintos
que se comunican en tiempo real. No hay jerarquía: hay roles.

**Trader 15m (FS):** ve la estructura macro. Detecta agotamiento RSI en 15m, califica
la calidad del setup (Lupa), y da la orden de vigilancia. Sabe *qué* buscar pero no *cuándo* exactamente.

**Trader 1m (Trigger):** no tiene contexto macro propio. Recibe un briefing del 15m
y ejecuta cuando el 1m le muestra el micro-setup perfecto. Puede decirle al 15m
"el 1m no está listo todavía, esperá un pico nuevo" — y el 15m escucha.

```
FS15m ──── briefing ────► Trigger1m
                              │
                              ├─ OK, entro         → ORDER
                              ├─ Esperando micro-setup (estado interno)
                              └─ Rebote fuerte detectado ──► FS15m: "buscá nuevo pico"
                                                                │
                                                    FS15m espera y relanza
                                                    cuando ese pico falla en 15m
```

La comunicación no es de un solo uso. Es un canal activo mientras la ventana vive.

---

## El briefing — qué sabe el Trigger cuando arranca

Cuando FS15m lanza el Trigger, le pasa todo el contexto que tiene:

```typescript
interface TriggerBriefing {
  mechanism:   'M1A' | 'CIMA';        // cómo se detectó el pico
  m1Rsi:       number;                 // RSI del pico 15m (ej. 72 M1A, 53 CIMA)
  drop15m:     number;                 // pp de caída post-pico (ej. 8.3pp)
  lupaScore:   number;                 // calidad total del setup (1-13)
  capitalRatio: number;               // fracción de capital asignada
  invalidationLevel?: number;         // precio de invalidación (solo M1A)
  peakCount:   number;                // distribución previa (Cardwell)
  rsi1h:       number;                // RSI 1h al momento de la señal
}
```

Con este briefing el Trigger1m puede razonar: ¿cuánta fuerza tenía la señal original?
¿Qué tan extendida fue la caída? ¿Es un pico de distribución limpio o un CIMA débil?

---

## Estados internos del Trader 1m

El Trigger1m no es una máquina de dos estados (esperando / confirmado).
Tiene estados propios que reflejan lo que ve en el 1m:

```
WAITING_ACTIVATION
  │  (primer tick del Trigger)
  ▼
READING_RSI_1M
  │
  ├─ RSI 1m ya está en zona media (45-65) → CONVERGENCE_ZONE → evalúa score
  │
  ├─ RSI 1m muy bajo (<35) Y sigue bajando → FREE_FALL → NO ENTRAR
  │
  ├─ RSI 1m muy bajo (<35) Y empieza a subir → REBOUND_DETECTED
  │     │
  │     ├─ rebote < umbral dinámico → MICRO_FLOOR → seguir observando
  │     │
  │     └─ rebote fuerte (RSI sube hacia zona media o más alto) → REBOUND_TRACKING
  │           │
  │           ├─ RSI llega a zona media (≥activationRsi + Δ_min) → FAIRPOINT_APPROACH
  │           │     └─ RSI cruza FairPoint bajando → ENTRY_SIGNAL
  │           │
  │           └─ RSI sigue subiendo ≥55-65 → MINISWING_FORMING
  │                 │
  │                 ├─ RSI comienza a caer (peak confirmado) → MINISWING_PEAK_CONFIRMED
  │                 │     └─ RSI cruza FairPoint(miniPeak, activationRsi) bajando → ENTRY_SIGNAL
  │                 │
  │                 └─ RSI llega a zona alta y se detiene → RETURN_TO_FS15M
  │
  └─ TIMEOUT → devuelve control a FS15m (arquitectura existente)
```

---

## El principio del FairPoint — Wilder aplicado a 1m

Wilder define el FairPoint como el nivel intermedio entre el pico y el mínimo anterior.
Es el punto donde el momentum cambia de manos — ni exceso bajista ni exceso alcista.

En el MFS-1m:
```
activationRsi1m  → el piso (mínimo RSI cuando arrancó el Trigger)
miniPeak1m       → el pico del rebote (máximo RSI dentro del Trigger)

FairPoint = (miniPeak1m + activationRsi1m) / 2

Condición de entrada: RSI 1m cruzó miniPeak Y ahora bajó al FairPoint
```

Este mecanismo es idéntico al que usa el FS15m para confirmar M2 (FairPoint entre M1 y pullback).
La simetría es intencional: el mismo principio funciona en ambos timeframes porque mide
lo mismo — agotamiento de momentum y vuelta al equilibrio.

---

## Comportamiento según mecanismo y contexto

### M1A (lupa_score ≥ 5, m1Rsi ≥ 60)

El pico 15m fue fuerte (RSI ≥60, drop ≥5pp, confirmado en vela cerrada).
El Trigger puede activar en WATCHING_FRESH_DROP (vela abierta 15m).

```
Si RSI 1m al activarse está en zona media (40-60):
  → El Trigger arrancó en momento oportuno. Evalúa convergencia Block A+B normal.
  → FairPoint con miniPeak que se forma naturalmente.

Si RSI 1m al activarse está en oversold (<35):
  → Precio en caída fuerte todavía. No apresurarse.
  → Esperar rebound. Δ_min = drop15m × 0.5 (proporcional a la señal 15m).
  → Si miniPeak < 55: FairPoint clásico. Entrada moderada.
  → Si miniPeak ≥ 55: el rebote llegó lejos. MiniSwing propio. Esperar pico 1m.

Si RSI 1m al activarse está en zona alta (≥55):
  → El precio frenó y está rebotando fuerte desde antes del Trigger.
  → miniRallyConfirmed desde tick 0. Evalúa FairPoint directamente.
  → Este es el caso más limpio para M1A: el rebote ya está maduro.
```

### CIMA (lupa_score ≤ 4, m1Rsi ∈ [48,62))

La señal 15m fue débil (zona media, validada por filtros contextuales).
El Trigger arranca tras WAITING_M1_CONFIRMATION (inicio limpio de siguiente vela 15m).

```
Si RSI 1m al activarse está en oversold (<35):
  → Caída post-CIMA fue agresiva. El mercado no respetó la señal débil.
  → Dos posibles escenarios:
    A) RSI 1m queda bajo sin rebotar → distribución sin comprador → NO ENTRAR
       (devolver control a FS15m: buscar nuevo setup)
    B) RSI 1m rebota hacia zona media → rebote real post-caída
       → Si rebote < 50: FairPoint clásico, entrada con caution
       → Si rebote ≥ 55: rebote superó zona CIMA original
         → MiniSwing forming. Esperar pico 1m. Ese pico es el nuevo M1 en 1m.
         → Entrada cuando ese pico falla (baja al FairPoint desde el miniPeak)

Si RSI 1m al activarse está en zona media (40-55):
  → Setup más ordenado para CIMA. Precio cayó moderadamente.
  → Δ_min = drop15m × 0.5. FairPoint clásico.
  → Si miniPeak supera m1Rsi original → CIMA quedó obsoleta → MINISWING_FORMING.

Si RSI 1m al activarse está arriba (≥55):
  → El precio ya rebotó antes del Trigger (inusual para CIMA).
  → miniRallyConfirmed desde tick 0. Evaluar si ya pasó el pico o sigue subiendo.
  → Si RSI bajando → FairPoint directamente.
  → Si RSI subiendo → MINISWING_FORMING, seguir.
```

---

## El canal de retorno — Trigger → FS15m

El caso clave que no existía antes: cuando el Trigger detecta que el 1m no está listo
pero el rebote es demasiado fuerte para ignorarlo, en lugar de expirar pasivamente
**le dice al FS15m que busque el nuevo pico**.

```
Condición de retorno:
  - Estado MINISWING_FORMING Y RSI 1m supera umbral_retorno (ej. 60)
  - O estado FREE_FALL Y RSI 1m nunca inició rebound en los primeros 5 min

Qué hace FS15m al recibir el retorno:
  - No reabre Lupa (el score ya existe)
  - No recalcula C0/C1 (el contexto macro es el mismo)
  - Simplemente entra en modo WAITING_REBOUND_PEAK:
    - Monitorea RSI 15m hasta que forme un nuevo pico local (RSI15m sube y empieza a bajar)
    - Cuando ese pico se confirma → relanza Trigger1m
    - El Trigger relanzado hereda el lupaScore original y el nuevo m1Rsi del rebote
```

Este camino es más rápido que esperar un nuevo ciclo completo de Lupa porque
el contexto macro (S1, S2, C0) ya fue validado. Solo falta el timing fino del pico.

---

## Umbral Δ_min dinámico — proporcional, no estático

La primera corrida del backtest mostró que 3pp fijo es trivial cuando activationRsi < 30.

La fórmula correcta ancla el umbral a la fuerza de la señal original:

```
Δ_min = drop_15m × 0.5

Ejemplos:
  drop_15m = 6pp → Δ_min = 3pp  (señal moderada, permite micro-rebotes)
  drop_15m = 10pp → Δ_min = 5pp (señal fuerte, exige rebote real)
  drop_15m = 14pp → Δ_min = 7pp (señal muy fuerte, el 1m debe moverse de verdad)
```

La idea: si la caída en 15m fue proporcional a la señal, el rebote en 1m debe
tener al menos la mitad de esa fuerza para ser considerado real y no ruido.

**Caso especial MINISWING_FORMING:** cuando miniPeak supera el umbral_retorno,
Δ_min deja de ser relevante — estamos esperando el pico propio del rebote, no un FairPoint simple.

---

## Activación temprana — 3 puntos como alerta, 5 como entrada

El score del Trigger actual (Block A + B ≥ 5) es el umbral de entrada.

Propuesta de mejora sin cambiar la arquitectura:

```
Score ≥ 3 → EARLY_ALERT:
  Trigger sabe que el setup se está formando.
  Activa READING_RSI_1M con atención máxima.
  No ejecuta todavía.
  
Score ≥ 5 AND mfsConfirmed → ENTRY
  La combinación de ambas condiciones (score del Trigger + MFS) es la entrada.
  
Score ≥ 7 → STRONG_SIGNAL
  Capital completo (capitalRatio × 1.0 en lugar de × 0.75).
```

Esta graduación permite al Trigger saber cuándo "calentarse" sin ejecutar prematuramente.
El 1m puede usar esa información para priorizar el monitoreo cuando hay señal temprana.

---

## CIMA en vela fresca — evolución futura

Hoy CIMA espera WAITING_M1_CONFIRMATION (1 vela 15m cerrada extra).
Esta espera es el sustituto de la vela fresca de M1A — un guard conservador por defecto.

Con MFS-1m como mecanismo de precisión, CIMA puede activar el Trigger en vela abierta:
- El MFS-1m reemplaza la función del WAITING_M1_CONFIRMATION
- CIMA con rebote en 1m ≥ Δ_min → MFS confirma → entrada, sin esperar vela siguiente
- CIMA sin rebote en 1m → MFS nunca confirma → TIMEOUT → FS re-evalúa

Esto elimina el delay artificial de CIMA sin agregar ruido, porque el MFS-1m
es más preciso que simplemente esperar una vela.

**Condición para activar:** validar primero con backtest que CIMA en vela fresca
con MFS activo no baja WR vs CIMA con WAITING_M1_CONFIRMATION.

---

## Métricas de RSI 1m que el Trigger debe leer

El Trader 1m trabaja con lecturas de RSI en tiempo real, no con niveles.

Las preguntas que se hace en cada tick:

```
1. ¿Desde dónde arrancó? (activationRsi1m)
2. ¿Hasta dónde llegó? (miniPeak1m — se actualiza continuamente)
3. ¿El rebote fue real? (miniPeak - activationRsi ≥ Δ_min)
4. ¿El rebote está formando un pico propio? (RSI subió ≥ umbral Y empezó a bajar)
5. ¿El RSI cruzó el FairPoint hacia abajo? (confirmación MFS)
6. ¿Hace cuánto está bajo sin rebotar? (detección de FREE_FALL prolongado)
```

No hay preguntas sobre niveles absolutos. Todo es relativo al punto de partida (activationRsi1m).
Esto hace el mecanismo universal — funciona igual si RSI arrancó en 20 o en 45.

---

## Invariantes del sistema — lo que no cambia

Independientemente de lo que haga el MFS-1m:

1. **Score Block A+B ≥ 5 sigue siendo necesario** — el MFS no reemplaza el score, lo complementa.
2. **El capital es el del lupaScore original** — el MFS no ajusta capital, solo timing de entrada.
3. **SL/TP son los de la señal 15m** — el MFS no toca los niveles de riesgo.
4. **TIMEOUT existente se respeta** — si la ventana 12h expira, FS re-evalúa.
5. **invalidationLevel del M1A se mantiene** — price breach sigue siendo causa de cierre.

---

## Estado del backtest

### Primera corrida completada (RSI=7, Δ_min=3pp fijo)
9 casos SL_HIT. 5/9 bloqueados. Problema: Δ_min trivial en oversold.

### Pendiente segunda corrida
- Δ_min dinámico (drop_15m × 0.5) — requiere fetch klines 15m por caso
- Agregar 3 casos CIMA TP_HIT: ATOM 06-14, ENA 06-19, NEAR 06-23
  → Verificar que MFS no bloquea entradas ganadoras

### Dataset CIMA actual — insuficiente
5 casos totales (2 SL, 3 TP). Para validar CIMA necesitamos ≥15 casos.
Estrategia: acumular datos en OOS con motor en producción durante 2-4 semanas.

---

## Mapa de implementación — cuando el backtest valide

```
Archivo a modificar: scripts/motor/src/ic-matrix/trigger/ic-matrix-trigger.service.ts

1. Enriquecer TriggerContext con: mechanism, drop15m, peakCount, m1RsiWindow
2. Agregar estado MfsState al ActiveTrigger
3. En cada tick (cada 60s): actualizar MfsState antes de evaluar Block A+B
4. Gate de entrada: total ≥ 5 AND mfsConfirmed
5. Canal de retorno: emitir evento 'REBOUND_STRONG' → ic-matrix.service.ts
6. En ic-matrix.service.ts: nuevo handler WAITING_REBOUND_PEAK
```

El canal de retorno es el único cambio de arquitectura real.
Todo lo demás es lógica interna del Trigger, sin tocar el resto del motor.

---

## Literatura que sustenta el diseño

- **Wilder (1978):** el FairPoint como nivel de equilibrio entre extremos. El MFS-1m es
  la aplicación directa de ese principio en el timeframe de ejecución.

- **Elder (1993) — Triple Screen:** "context timeframe + execution timeframe". El FS15m
  es el contexto. El Trigger1m es la ejecución. La comunicación bidireccional es la
  extensión natural: el trader de ejecución puede pedirle al de contexto que espere.

- **Cardwell (1994):** peaks múltiples en la misma zona RSI = distribución acumulada.
  El peakCount del briefing lleva esta información al Trigger para que sepa si está
  en un pico de distribución maduro (más confianza) o aislado (menos).

- **Wyckoff:** causa antes del efecto. Si CIMA tuvo una caída agresiva que llevó RSI 1m
  a 16, el rebote hasta 74 es la causa del próximo movimiento bajista, no el movimiento bajista en sí.
  El MFS-1m es el mecanismo que identifica el final de esa causa.

- **Soros — reflexividad:** el sistema no puede conocer los parámetros óptimos de antemano.
  Por eso el mecanismo es proporcional (Δ_min = drop_15m × 0.5) y no estático.
  El mercado dicta la escala, el algoritmo respeta esa escala.
