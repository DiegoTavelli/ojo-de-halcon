# Trigger 1m — Mejora: Mini Failure Swing RSI (MFS-1m)

> Diagnóstico inicial: 2026-06-23. Análisis forense BNBUSDT SHORT 2026-06-23.
> Ampliado: 2026-06-23 — backtest 9 casos, imagen BNB 1m, modelo de inteligencia dinámica.
> Estado: **diseño en evolución — primera corrida de backtest completada, modelo refinándose**.

---

## Principio central — trayectoria y forma, no nivel ni delta binario

El Failure Swing 15m no funciona porque el RSI *está* en un nivel.
Funciona porque el RSI *hizo* algo: subió a un pico, luego cayó.

El MFS-1m aplica el mismo principio dentro de la ventana del Trigger, pero con una
dimensión adicional: **no alcanza saber si hubo un rebote — hay que entender qué tan
fuerte fue y cómo se relaciona con la señal 15m que lo originó.**

Un Δ_min binario (ej. "rebotó 3pp → entra") es insuficiente.
Lo que importa es la forma y fuerza relativa del rebote en 1m vs la señal original en 15m.

---

## Diagnóstico forense — BNBUSDT SHORT 2026-06-23

### Flujo real del trade

```
Mecanismo: CIMA (lupa_score=3). ts_signal ~00:00 UTC, ts_entrada ~01:48 UTC.

  00:00  590.42  ← CIMA detectado (RSI 15m ~53, drop ≥5pp, S1=BEAR)
  00:30  592.58  ← PRICE_BREACH → Option B → barrera RSI
  01:33  591.96  ↓ precio empieza caída fuerte
  01:46  589.05  ← mínimo local
  01:48  589.22  ← ENTRADA SHORT ← RSI 1m ~16 (oversold absoluto)
  01:48→02:50    → precio rebota de 589 a 592 (RSI 1m: 16 → 70-75)
  02:50  592.47  ← SL HIT — RSI 1m ~70-75 ← AHÍ era la entrada correcta
```

### Lo que muestra la imagen 1m (2026-06-23)

- **Entrada real (01:48 ART):** RSI 1m en ~16. Fondo absoluto de la caída de 15 minutos.
- **SL hit (02:50 ART):** RSI 1m en ~70-75. Pico del rebote completo post-caída.
- **Entre los dos puntos:** parábola completa — precio subió de 589 a 592,
  formando 4-5 pivots en 1m, RSI escalando de 16 hasta 70-75. Ahí se agotó el rebote.

**El sistema midió que el precio estaba cayendo, no que el rally se había agotado.**
El SL exit hubiera sido la entrada SHORT perfecta: RSI 1m en sobrecompra real, agotando
el rebote completo post-caída. La entrada 74 minutos antes a RSI 16 fue el peor timing.

### La discrepancia clave

| Timeframe | RSI al momento de entrada | Significado |
|---|---|---|
| 15m (CIMA) | ~53 (zona media débil) | señal débil de reversión |
| 1m (Trigger) | ~16 (oversold absoluto) | fondo de caída activa |
| 1m (SL hit) | ~70-75 (overbought) | pico del rebote = entrada real |

La señal CIMA 15m fue correcta en dirección pero débil en timing.
El rebote en 1m fue desproporcionadamente fuerte vs la señal (15m peak ~53 → 1m rebound ~74).
Esa discrepancia es exactamente el contexto que el MFS-1m debe entender.

---

## Primera corrida de backtest — resultados

**9 casos SL_HIT reales (jun-2026). RSI(7), Δ_min=3pp fijo.**

| Caso | Mecanismo | activationRsi1m | miniPeak | MFS bloqueó | Nota |
|---|---|---|---|---|---|
| SOL 06-10 | **M1A** (lupa=9) | 34.4 | 42.0 | ✓ Sí | Alt +12min @ 65.06 (peor) |
| OP 06-10 | **M1A** (lupa=7) | 25.8 | 45.1 | ✗ No | FP=35.4, confirmó @ min 2 |
| CRV 06-10 | **M1A** (lupa=8) | 32.6 | 40.1 | ✓ Sí | Alt +3min @ 0.2117 (similar) |
| NEAR 06-13 | **M1A** (lupa=7) | 42.9 | 55.9 | ✗ No | FP=49.4, confirmó @ min 5 |
| NEAR 06-14 | **CIMA** (lupa=2) | 41.5 | 74.1 | ✓ Sí | Alt +8min @ 2.080 (mejor) |
| TIA 06-14 | **M1A** (lupa=6) | 27.3 | 30.5 | ✗ No | Δ=3.1pp trivial — confirmó fácil |
| SEI 06-20 | **M1A** (lupa=7) | 52.5 | 52.5 | ✓ Sí | Sin rally, alt +10min @ 0.05393 |
| RUNE 06-20 | **M1A** (lupa=5) | 30.9 | 36.0 | ✗ No | Δ=5.1pp, confirmó @ min 2 |
| BNB 06-22 | **CIMA** (lupa=3) | 24.5 | 24.5 | ✓ Sí | Sin rally, nunca confirmó |

**5/9 bloqueados. 4/9 hubieran entrado igual.**

### Identificación de mecanismo en el JSON
`lupa_score ≤ 4` → CIMA. `lupa_score ≥ 5` → M1A (con o sin boost rsi1h).
El campo `mechanism` del JSON solo dice `"TRIGGER_1M"` — no distingue. Usar `lupa_score`.

### Patrón de los 4 no bloqueados

TIA y RUNE: activationRsi muy bajo (27-30) + Δ_min=3pp trivialmente alcanzado con micro rebote.
OP y NEAR 06-13: miniPeak llegó alto (45, 55) pero FairPoint confirmó rápido (min 2-5).
En todos los casos: el rebote fue real pero el FairPoint se alcanzó cerca de la entrada real.
**Δ_min=3pp fijo no filtra correctamente cuando activationRsi es muy bajo.**

---

## El problema del delta binario — por qué no alcanza

Un Δ_min de 3pp no distingue entre:

```
Caso A — rebote trivial:
  activationRsi = 27  →  miniPeak = 30  (Δ=3pp)
  FairPoint = 28.5
  RSI baja a 28.5 → mfsConfirmed → entra
  → Micro oscilación de 3pp en oversold. No es failure swing, es ruido.

Caso B — rebote real pero insuficiente para la señal:
  activationRsi = 24  →  miniPeak = 45 (Δ=21pp, fuerte)
  FairPoint = 34.5
  RSI baja a 34.5 → mfsConfirmed → entra @ SL (caso OP)
  → El rebote fue real, pero confirmó cerca de oversold todavía.

Caso C — rebote óptimo (BNB ideal):
  activationRsi = 16  →  miniPeak = 74 (Δ=58pp, parabólico)
  FairPoint = 45
  RSI baja a 45 → mfsConfirmed → entra
  → Esto sí es un failure swing en 1m desde sobrecompra real.
```

Los tres casos tienen Δ distinto pero la lógica es cualitativamente diferente.
Un número fijo no captura esa diferencia.

---

## Modelo de inteligencia dinámica — lo que queremos construir

### Principio

El MFS-1m debe entender la **relación entre la señal 15m y el rebote 1m**, no solo si
hubo un rebote. Esa relación determina cuándo y desde dónde entrar.

```
Señal 15m fuerte (M1A, m1Rsi=72) + rebote 1m moderado (RSI 45→58) = entrada razonable
Señal 15m débil (CIMA, m1Rsi=53) + rebote 1m fuerte (RSI 16→74) = esperar pico 1m, no el floor
Señal 15m débil (CIMA, m1Rsi=53) + rebote 1m trivial (RSI 27→30) = no entrar, esperar
```

### La fuerza del rebote como señal propia

Si el rebote en 1m es desproporcionadamente fuerte (RSI sube de oversold a overbought),
ese rebote en sí mismo es un setup de failure swing en 1m — independiente del CIMA original.

El sistema debe reconocer: **"el rebote llegó a zona de agotamiento en 1m (≥65-70).
Ese pico de rebote es el nuevo M1 en 1m. Esperar que ESE falle."**

No entrar en el floor del rebote (FairPoint desde abajo).
Entrar cuando el PICO del rebote falla (RSI 1m estaba en 70-75 y empieza a caer).

### Dos regímenes de entrada según fuerza del rebote

**Régimen A — Rebote Moderado** (miniPeak1m < STRONG_THRESHOLD, ej. 60):
```
El rebote no llegó a sobrecompra real.
FairPoint como está diseñado: (miniPeak + activationRsi) / 2
Entra cuando RSI 1m cae al punto medio.
```

**Régimen B — Rebote Fuerte** (miniPeak1m ≥ STRONG_THRESHOLD, ej. 60):
```
El rebote llegó a zona de agotamiento en 1m.
El propio miniPeak es ahora un "M1 en 1m".
Esperar que ese pico 1m haga su propio failure swing:
  - Peak confirmado cuando miniPeak1m ≥ 60 Y RSI comenzó a declinar
  - FairPoint = (miniPeak + PREVIOUS_LOW_RSI) / 2
    donde PREVIOUS_LOW_RSI = mínimo RSI visto antes del rebote (el fondo de la caída)
Entra cuando RSI 1m cruza ese FairPoint bajando.
```

Para el caso BNB:
```
activationRsi = 16, miniPeak alcanzó 74 (Régimen B)
PREVIOUS_LOW_RSI = 16 (el fondo)
FairPoint = (74 + 16) / 2 = 45
RSI 1m cae de 74 → 45 → mfsConfirmed → entrada SHORT
(Vs entrada real a RSI 16 — diferencia: entrada en el pico del rebote vs en el fondo)
```

### Contexto M1A vs CIMA en el umbral

El umbral para clasificar "rebote fuerte" debe depender del mecanismo:

```
M1A (m1Rsi ≥ 60, señal fuerte en 15m):
  STRONG_THRESHOLD = 60
  Si miniPeak ≥ 60 → el rebote llegó cerca del nivel original → Régimen B
  Esto es proporcional: señal en 60, rebote vuelve a 60 = setup limpio

CIMA (m1Rsi ∈ [48,62), señal débil en 15m):
  STRONG_THRESHOLD = 55
  Si miniPeak ≥ 55 → el rebote superó el nivel de la señal → Régimen B obligatorio
  CIMA con rebote que supera el propio pico CIMA = la señal quedó obsoleta,
  esperar el pico 1m nuevo
```

---

## Limitaciones del backtest actual

### M1A usa vela abierta (WATCHING_FRESH_DROP)

Para M1A, el Trigger puede lanzarse a cualquier minuto dentro de la vela 15m — no
en el borde exacto. Mi backtest usa `floor(ts_open / 15m) * 15m` como proxy del inicio
del Trigger. Para los 7 casos M1A esto es una aproximación (puede estar 1-5min tarde).

Para los 2 casos CIMA (NEAR 06-14, BNB) es exacto: WAITING_M1_CONFIRMATION espera
el cierre de la 15m → Trigger arranca al inicio limpio de la siguiente vela.

**Para precisión perfecta en M1A necesitaríamos el ts_trigger exacto** (no está en el JSON).

### Δ_min dinámico no implementado aún

Primera corrida usó Δ_min=3pp fijo. La segunda corrida debe usar `drop_15m × 0.5`.
Pero aún esto no captura el modelo de dos regímenes descrito arriba.

---

## Idea arquitectónica futura — CIMA en vela fresca

Hoy CIMA espera WAITING_M1_CONFIRMATION (1 vela 15m cerrada extra).
Con MFS-1m como guard de precisión, CIMA podría lanzar el Trigger desde la vela abierta,
igual que M1A usa WATCHING_FRESH_DROP.

Beneficio: entrada más temprana para CIMA, con la protección de inteligencia en 1m.
El MFS-1m sería la barrera de calidad que hoy es WAITING_M1_CONFIRMATION.

**Esto es arquitectura futura — primero validar el modelo de dos regímenes, luego
evaluar si CIMA puede adelantar el lanzamiento del Trigger.**

---

## Estado actual del diseño

### Definido y sólido

| Qué | Estado |
|---|---|
| Principio: trayectoria no nivel | ✓ Firme |
| FairPoint dinámico como mecanismo central | ✓ Firme |
| activationRsi1m como referencia del piso | ✓ Firme |
| Convergencia simultánea score≥5 AND mfsConfirmed | ✓ Firme |
| Identificación mecanismo por lupa_score (≤4=CIMA, ≥5=M1A) | ✓ Confirmado en backtest |
| TIMEOUT: no es gate duro, FS re-evalúa | ✓ Arquitectura existente correcta |

### En refinamiento

| Qué | Problema identificado |
|---|---|
| Δ_min | 3pp fijo es trivial en oversold. Dinámico tampoco es suficiente. |
| Un solo régimen | No distingue rebote trivial vs rebote fuerte vs rebote parabólico |
| Modelo de dos regímenes (A/B) | Propuesto, no backtestado aún |
| STRONG_THRESHOLD (55/60) | Candidatos, pendiente de validación |
| PREVIOUS_LOW_RSI en Régimen B | Definición pendiente: mínimo desde activación vs mínimo global ventana |

### Pendiente de backtest

| Experimento | Qué valida |
|---|---|
| Segunda corrida: Δ_min = drop_15m × 0.5 | ¿Mejora los 4 no bloqueados? |
| Tercera corrida: modelo dos regímenes | ¿Captura el BNB ideal y no rompe los M1A? |
| Casos CIMA separados | Solo 2 casos hoy (NEAR 06-14, BNB) — pocos para validar CIMA |

---

## Próximos pasos — en orden

1. **Segunda corrida backtest:** Δ_min dinámico (drop_15m × 0.5) — necesita fetch 15m por caso
2. **Tercera corrida:** modelo dos regímenes (A moderado / B fuerte con STRONG_THRESHOLD)
3. **Buscar más casos CIMA** en señales guardadas (invalidaciones, pending.json histórico)
4. **Definir PREVIOUS_LOW_RSI** para Régimen B: ¿mínimo desde activación o mínimo de la ventana?
5. **Implementar** una vez el backtest valide el modelo con ≥15 casos totales

---

## Literatura relevante

- **RSI(7) en scalping:** Cardwell (1994) — período corto más representativo para
  mini swings en timeframes de minutos. Validado en primera corrida.
- **Fair Point (Wilder):** nivel intermedio entre pico y mínimo anterior. FairPoint
  propuesto es exactamente ese nivel. En Régimen B: pico=miniPeak, mínimo=activationRsi.
- **Multi-timeframe stacking:** failure swing 15m + mini failure swing 1m = setup documentado.
  Mejora reportada: WR 60-70% → 75%+.
- **Cardwell — distribución por peaks:** múltiples peaks en la misma zona RSI = distribución
  institucional. Cada peak adicional aumenta probabilidad de reversión real.
- **Rebote parabólico en 1m:** cuando el RSI 1m viaja de oversold (<20) a overbought (>70)
  en una sola ventana de 15 minutos, el agotamiento del rebote en zona alta es el setup
  de entrada, no el fondo de la caída original.
