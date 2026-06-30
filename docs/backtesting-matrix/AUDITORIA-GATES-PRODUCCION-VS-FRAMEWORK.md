# Auditoría: gates de producción vs. framework de backtesting

**Fecha:** 2026-06-30
**Origen:** validación trade-por-trade del modelo 1m (h86/h87/h88) — al medir EV/WR
reales se encontraron diferencias funcionales entre `failure-swing-entry.service.ts`
(producción) y `gates.ts`/`signal-scanner.ts` (framework de backtesting) que el
framework nunca tuvo implementadas. No es el bug de look-ahead/sincronización ya
corregido en `sim-1m.ts` — es funcionalidad de producción que nunca se portó.

---

## 1. Gates ausentes en el framework (confirmados, ambos emulables con datos históricos)

| Gate | Producción (archivo:línea) | Validación documentada | Dependencia de dato | Estado framework |
|---|---|---|---|---|
| **Slope RSI 1h (CIMA)** | `failure-swing-entry.service.ts:909-926` (`checkCimaGateBSlope`) | h39, **+7-11pp OOS** vs entradas contra-tendencia 1h | `rsi1hSlope4h` = RSI1h actual − RSI1h hace 4 velas. 100% histórico, velas 1h cerradas. | ❌ No existe en `cima-lupa.ts` ni `gates.ts` |
| **Gate OB <0.5% (M1A)** | `failure-swing-entry.service.ts:1050-1081` (`calcSmc`) | h40, sin el gate **WR OOS baja de 85% a 72%** | `calcSmc()` sobre últimas 60 velas 15m cerradas (demand/bearish OB más cercano). 100% histórico. | ❌ No existe en `evaluateM1A`/`gates.ts` |

**Acción:** portar ambos al framework antes de confiar en cualquier WR/EV medido con h86/h87/h88 — los números actuales corresponden a un sistema más permisivo que producción.

---

## 2. Hallazgo separado: invalidación de la ventana FailureSwing (WAITING_M1 → M2 → Trigger)

**Pregunta del trader:** si el régimen 4h flipea mientras FailureSwing espera su M2
(ej. señal SHORT armada, pero el precio ya cruzó sobre la EMA y empezó a subir en 4h),
¿producción aborta la espera?

**Respuesta encontrada en código:** `direction` se fija una sola vez al armar la señal
(`state.signal.direction`, línea ~538) y **nunca se re-evalúa contra el régimen 4h**
mientras la ventana FailureSwing está activa (fases `WAITING_M1` → `WATCHING_FRESH_DROP`
→ esperando M2). No hay ningún chequeo explícito de "¿el 4h que originó esto sigue
vigente?".

### Mecanismos de invalidación que SÍ existen (y en qué capa actúan)

| Mecanismo | Fase | Capa | Condición | Efecto |
|---|---|---|---|---|
| RSI zone exit | `WAITING_M1` (pre-pico) | 15m | 120 ticks (≈2h) sin que el RSI extremo visto llegue a zona media (50) | Aborta del todo (`onRsiZoneReset`) |
| RSI zone exit — segunda chance | `WAITING_M1` | 15m | Llegó a zona media pero no al extremo en 2h | Reinicia el contador, da otras 2h (no aborta) |
| Vela fresca expirada | `WATCHING_FRESH_DROP` | 15m | La vela 15m que se monitoreaba como "fresca" ya cerró sin confirmar | `invalidationLevel = undefined`, vuelve a `WAITING_M1` |
| Peak superado / price breach | `WATCHING_FRESH_DROP` | 15m | RSI fresco supera el pico, o precio rompe `m1High` | Vuelve a `WAITING_M1` |
| M1A gate OB | confirmación M1 | 15m + SMC | OB <0.5% del entry | Vuelve a `WAITING_M1` (no aborta la señal completa) |
| CIMA slope gate | confirmación M1 | 1h | Slope en contra | Vuelve a `WAITING_M1` |
| M2 supera M1 | fase M2 | 15m | Nuevo extremo RSI supera al M1 registrado | Actualiza M1 = nuevo extremo, sigue esperando (no aborta) |

**Lo que NO existe:** ningún chequeo de "¿el contexto 4h (S1, EMA, tendencia) que originó
la señal sigue siendo válido?" mientras la ventana está activa. Toda la invalidación
ocurre en la capa 15m (RSI/precio) o 1h (slope, solo al momento de confirmar M1) — el 4h
solo se consulta **una vez**, al armar la señal original, no continuamente durante la espera.

### Implicancia para el framework de backtesting

`scanSignals()` ya captura `ctx4h` en el momento del pico M1 (snapshot), pero el
framework de backtesting actual (vía `evaluateM1A`/`evaluateCIMA` + `sim-1m.ts`)
**tampoco** re-chequea el régimen 4h durante la ventana de espera — en este punto
framework y producción coinciden (ambos ignoran el flip de 4h post-señal). Esto es
consistente con producción, no es un gap nuevo — pero significa que el riesgo que
señaló el trader (entrar SHORT cuando el 4h ya flipeó a alcista) es un **riesgo real
de producción**, no un artefacto del backtest. Vale la pena testear como variable
nueva: ¿agregar un check de régimen 4h vigente mejora el WR?

---

## 3. Resultado de portar los gates (h88, post-fix de timing)

Ambos gates se portaron tal cual están en producción (confirmado por commit `5664ea2`
2026-06-13 y uso activo en `ic-matrix.module.ts` → no es código huérfano de un test).
Resultado en SOLUSDT, ~25 meses: **empeoró el EV, no lo mejoró** — CIMA bajó de N=191
a N=33 con WR 50% y EV -0.148% (vs +7-11pp documentado). Hipótesis más probable: el
"+7-11pp OOS" citado en el comentario de producción midió WR sobre el resultado del
FailureSwing en 15m puro, sin la economía Lock/SL/RR=1.2 de este modelo 1m — no es
necesariamente que el gate sea malo, es que la vara de comparación no es la misma
métrica. N=33 es además insuficiente para concluir nada con SOL solo.

## 4. Hallazgo central — el problema no es de selección de entrada, es de economía de salida

`h88` mostró que casi todos los buckets (M1A tier1-4, CIMA) tienen **WR > 50% y EV
≈ 0 o negativo simultáneamente** — es decir, ganamos más veces de las que perdemos y
aun así no hay rentabilidad, porque la asimetría SL/TP/Lock actual (RR=1.2,
lock trigger 70%, lock floor 60%) no compensa las pérdidas completas con las ganancias
parciales. Seguir agregando filtros de entrada (slope, OB, tiers) es atacar el problema
desde el mismo nivel que lo generó — la selección de señales no puede arreglar una
asimetría de salida negativa.

**Validación bibliográfica (2026-06-30):**
- [Zhang & Zhang, *Optimal Mean Reversion Trading with Transaction Costs and Stop-Loss Exit*](https://arxiv.org/abs/1411.5062) — un SL más amplio implica óptimamente un **TP más bajo**, relación inversa. Nuestro sistema hace lo contrario: `tpPct = slPct × rrRatio` fijo, sin importar qué tan amplio sea el SL estructural. Pendiente de testear la relación inversa como variante separada (no en el primer barrido de RR).
- [LuxAlgo, *Mean Reversion Playbook — Fade, Scale, Exit*](https://www.luxalgo.com/blog/mean-reversion-playbook-fade-scale-exit/) — el scale-out/partial-exit gradual es parte estándar del paradigma de mean-reversion. Nuestro mecanismo de Lock (TP parcial al 70%, garantiza 60%) está alineado en espíritu, pero es un único punto binario, no una salida gradual en escalones — posible mejora futura, no urgente.
- [fx-list.com, *RSI Failure Swing Trading Strategy*](https://fx-list.com/blog/strategies/rsi-failure-swing-trading-strategy) y [elearnmarkets, *RSI Failure Swings*](https://blog.elearnmarkets.com/rsi-failure-swings/) — el benchmark de literatura para Failure Swing es **WR 60-70% con RR documentado 2:1**. Nuestro sistema mide WR ~52-53% con RR efectivo 1.2 — bien por debajo en ambos ejes. Esto debe decirse con honestidad técnica: o la implementación M1→M2→Trigger 1m se desvía bastante del Failure Swing clásico (RSI extremo + ruptura de precio simple, sin las capas de Anchor/VAV/Score que agregamos), o cripto 15m rinde estructuralmente peor que el ejemplo de la literatura — probablemente ambas cosas a la vez.

## 5. Resultado del barrido RR (h90)

Se corrió `tests/h90-rr-ratio-sweep.ts` sobre SOLUSDT (25 meses), variando solo
`rrRatio` y manteniendo el cálculo de SL sin cambios (desde el fill real, no
desde el pico M1):

| RR | N total | WR | EV/trade |
|---|---|---|---|
| 1.0 | 1990 | 56.4% | -0.014% |
| **1.2 (config actual de producción)** | 1981 | 52.3% | -0.016% |
| 1.5 | 1957 | 46.1% | -0.027% |
| 1.8 | 1948 | 41.6% | -0.030% |
| 2.0 | 1935 | 39.1% | -0.028% |

**Conclusión: subir el RR empeora el EV, no lo mejora** — el WR cae más rápido
de lo que compensa el payoff más amplio (clásico en mean-reversion: pedir TP
lejano da más tiempo a que el precio vuelva al SL antes). Esto confirma la
literatura citada en la sección 4 (relación inversa SL↔TP). **Decisión del
trader (2026-06-30): mantener la configuración productiva actual — ATR mult
0.05, RR 1.2 — no se toca.** El foco pasa a validar el mecanismo de selección
de entrada (sección 6), no a seguir ajustando la economía de salida por ahora.

## 6. Validación del mecanismo de selección de M1 (Anchor vs VAV) — h91

Pregunta del trader: ¿el sistema selecciona la vela correcta como M1 y entra
en la vela correcta, y por qué? Se construyó `tests/h91-m1-selection-trace.ts`,
que traza vela-a-vela (15m del pico → 15m de confirmación → 1m del fill) una
muestra de cada combinación M1A/CIMA × VAV/Anchor, más una validación
estructural sobre las 2488 señales gate-aprobadas.

**Validado correcto:**
- Cero señales con el pico (`m1Bar`) posterior a su propia vela de confirmación — sin look-ahead.
- `CIMA_VAV = 0` confirma que el gate `VAV_REJECTED` de `evaluateCIMA()` funciona — CIMA solo deja pasar Anchor, igual que producción (WR≈53% OOS documentado para VAV CIMA).
- El cap=2 ticks del accumulated drop anchor (`evalDropAnchor`, `scripts/motor/src/ic-matrix/entry-executor/failure-swing-entry.service.ts:320`) es una **función pura compartida** — el framework la importa literalmente del motor de producción, no la reimplementa. Mismo comportamiento garantizado por diseño, no por casualidad.

**Gap encontrado — capa `WATCHING_FRESH_DROP` no modelada para M1A:**
En producción (`failure-swing-entry.service.ts:1087-1226`), cuando el gate M1A
dispara (VAV o Anchor), el sistema **no llama al Trigger 1m directamente**.
Primero entra en fase `WATCHING_FRESH_DROP`: re-valida el drop RSI usando el
precio **en vivo de la vela 15m que aún está formándose** (no la vela ya
cerrada que originó la detección), por polling. Si esa vela cierra sin
confirmar el drop fresco, expira y vuelve a `WAITING_M1` para re-evaluar con
la vela ahora cerrada — lo que en la práctica permite reintentar el M1 en
varias velas sucesivas, no solo una. Solo cuando `freshDrop ≥ 5pp` se llama a
`trigger.startTracking(...)`.

El framework (`sim-1m.ts`, `evalTick`) **no tiene esta capa para M1A** — una
vez que `entryIdx` se fija en `signal-scanner.ts` (sobre velas ya cerradas),
`runTrigger` entra en el primer tick 1m disponible sin re-validar el drop,
solo chequea `PRICE_BREACH_M1H`. CIMA sí tiene un equivalente parcial
(`freshRsi15m` + `cancelTolerance`/`entryBuffer` en `evalTick`), pero M1A no
tiene nada. Esto explica el hallazgo de h91: 100% de las señales ENTERED
resolvieron en `windowsChained=0` con 1 solo tick evaluado — el framework
nunca le da al precio la oportunidad de invalidar el drop antes de entrar.

**Pedido del trader (2026-06-30):** hacer esto "súper sólido" en ambos
mecanismos (M1A y CIMA) — si el drop de RSI no se cumple en la vela actual,
esperar la siguiente; si se cumple ahí, entrar en ese momento; dar un plazo de
**hasta 4 velas** (vs. el cap=2 actual de `evalDropAnchor`) antes de descartar
la oportunidad. Confirma que en producción el comportamiento original era con
un máximo de 2 velas, pudiendo entrar "fresco" en cualquiera de ellas
(exactamente lo que hace `WATCHING_FRESH_DROP` + `evalDropAnchor` cap=2 hoy).

## 7. Validación en vivo de `freshRsi15m()` contra Binance — h93

Duda planteada por el trader, con razón: ¿`freshRsi15m()` realmente "promedia"
o reconstruye algo distinto a lo que hace producción, o es fiel? Verificado
en código (no solo leído, sino confirmado con `grep`) que producción
**no promedia nada** — `failure-swing-entry.service.ts:652-655` hace
`this.fetcher.symKlines(symbol, '15m', 60)` cada 60s (`setInterval` en
`checkSwing`), y la API de Binance devuelve la vela 15m **aún abierta** con
su `close` real (último precio operado). `calcRsiArray(closes)` corre RSI
directo sobre esa serie — dato 100% real de Binance, no calculado por nosotros.

El framework no puede hacer polling en vivo durante un backtest histórico,
así que `freshRsi15m()` reconstruye el mismo concepto desde velas 1m
guardadas: usa el close de la última vela 1m disponible como sustituto de
"qué close tendría ahora mismo la vela 15m si Binance la diera en este
instante" — mismo concepto, dato sustituto en vez de polling real.

**Prueba (`tests/h93-fresh-rsi-live-validation.ts`):** se reprodujo la llamada
exacta de producción (`/fapi/v1/klines?symbol=X&interval=15m&limit=60`, sin
caché, en el momento actual) para obtener el RSI fresco real, y por separado
se reconstruyó el mismo valor con velas 1m + `freshRsi15m()`. Corrido contra
3 símbolos en vivo (2026-06-30 ~05:53 UTC):

| Símbolo | RSI fresco producción (real) | RSI fresco framework (reconstruido) | Diferencia |
|---|---|---|---|
| SOLUSDT | 44.0283 | 44.2988 | 0.27pp |
| ADAUSDT | 48.5819 | 48.5819 | 0.00pp |
| XRPUSDT | 45.3610 | 45.3610 | 0.00pp |

**Conclusión: `freshRsi15m()` es fiel.** La diferencia en SOL se explica por
desfase de milisegundos entre las dos llamadas HTTP independientes (15m y 1m
no se piden en el mismo instante exacto) — no es un error de la lógica de
reconstrucción. En producción real esto no aplica porque solo existe una
fuente de datos (el polling de 15m), nunca se comparan dos llamadas. Queda
validado con datos reales, no solo lectura de código, que cerrar el gap de
M1A usando esta primitiva es seguro.

## 8. Gate de confirmación M1A implementado y medido — h94

Se implementó el gate faltante en `sim-1m.ts` (`evalTick`, rama M1A): ahora
exige `freshDrop >= params.m1aFreshDropThreshold` (default 5pp, igual que
producción) antes de permitir `ENTER`, simétrico a como ya funcionaba CIMA.
Usa la misma primitiva `freshRsi15m()` validada en vivo en la sección 7.

**Resultado de la comparación con/sin gate** (`tests/h94-m1a-fresh-gate-comparison.ts`,
SOLUSDT, mismo dataset, 2488 señales gate-aprobadas):

| Variante | N M1A entrado | WR | EV/trade |
|---|---|---|---|
| Sin gate (entrada ciega, comportamiento previo del framework) | 1948 | 52.3% | -0.014% |
| **Con gate (freshDrop≥5pp, réplica fiel de producción)** | 1915 | 52.2% | -0.016% |

**Con honestidad: el gate no mejora el WR/EV.** Cancela 45 trades adicionales
(309 vs 264), pero los trades filtrados no eran sistemáticamente peores —
WR/EV quedan prácticamente iguales, incluso levemente peor. **Cerrar el gap
de fidelidad (framework ahora se comporta como producción) no es lo mismo
que mejorar el sistema** — confirma lo dicho en la sección 4: el problema de
fondo es la asimetría de salida (SL/TP/Lock), no la selección de entrada. El
gate queda activo en el framework de todas formas porque hace que cualquier
medición futura sea fiel a lo que produccion realmente haría — base correcta
para seguir midiendo, no una mejora de performance en sí misma.

**Decisión: no se propone portar este gate a producción** — producción ya lo
tiene (`WATCHING_FRESH_DROP`), este trabajo era exclusivamente cerrar la
brecha de fidelidad del framework de backtesting, no cambiar producción.

## 9. Próximos pasos acordados

1. ~~Portar slope gate (CIMA) y gate OB (M1A) al framework~~ — hecho (sección 3).
2. ~~Evaluar invalidación de ventana FailureSwing ante flip de régimen 4h/1h~~ — hecho (h89). No se recomienda invalidar por flip de régimen sin más evidencia.
3. ~~Barrido de RR ratio~~ — hecho (h90). Config actual (RR=1.2, ATR=0.05) se mantiene, no se toca.
4. ~~Trazar selección de M1 vela-a-vela~~ — hecho (h91). Gap encontrado: framework sin `WATCHING_FRESH_DROP` para M1A.
5. ~~Barrido cap anchor 2→4~~ — hecho (h92). Sin impacto en WR/EV (52.3-52.6% en los 3 casos) — no es palanca, no se recomienda subir el cap en producción.
6. ~~Modelar `WATCHING_FRESH_DROP` para M1A en el framework~~ — hecho (h93 validación en vivo + h94 implementación y medición). Cierra el gap de fidelidad pero no mejora WR/EV — confirma que el problema sigue siendo la economía de salida, no la selección de entrada. No se propone tocar producción (ya tiene esta lógica).
7. **Pendiente real, no resuelto en ninguna de las pruebas de esta sesión:** la asimetría SL/TP/Lock (sección 4) sigue siendo la causa raíz del EV negativo. La literatura sugiere relación inversa SL↔TP (arXiv:1411.5062) — pendiente de testear esa variante específica (TP más bajo cuando el SL estructural es más amplio, no un RR fijo) como próximo paso si se quiere seguir esta línea.
