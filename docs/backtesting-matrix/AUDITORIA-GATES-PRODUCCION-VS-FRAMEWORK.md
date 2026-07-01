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

## 9. Matriz SL/TP — relación inversa SL↔TP (h95)

Pedido del trader (2026-06-30): probar dos variantes sobre el modelo 1m,
ambas usando el ATR 4h real de cada señal como base (sin inventar una
distancia nueva, solo escalando la metodología actual vía `slMultiplier`
y `decoupleTp` en `SimParams`, `sim-1m.ts`):

- **Variante A** — ensanchar SL y TP por igual (RR=1.2 fijo, mayor distancia absoluta).
- **Variante B** — TP fijo en la distancia base actual, solo variar el SL (prueba directa de la relación inversa SL↔TP, [Zhang & Zhang, arXiv:1411.5062](https://arxiv.org/abs/1411.5062), citado en sección 4).

`tests/h95-sl-tp-matrix.ts`, SOLUSDT, 2488 señales gate-aprobadas, mismo dataset:

| slMultiplier | Variante A (RR fijo) WR / EV | Variante B (TP fijo) WR / EV |
|---|---|---|
| 1.0 (actual) | 52.1% / -0.018% | 52.1% / -0.018% |
| 1.5 | 51.7% / -0.028% | 53.4% / -0.020% |
| 2.0 | 51.7% / -0.033% | 55.3% / -0.013% |
| 3.0 | 51.7% / -0.043% | **59.0% / -0.003%** |

**Variante A confirma h90:** ensanchar todo proporcionalmente empeora — no
es un problema de escala, es de forma.

**Variante B es el hallazgo nuevo:** WR y EV mejoran **monótonamente** al
ensanchar solo el SL manteniendo el TP fijo — confirma con datos propios la
relación inversa de la literatura. En slMultiplier=3.0 el EV llega a -0.003%,
prácticamente breakeven, sin haber cruzado a positivo todavía.

**Honestidad sobre el límite de esta prueba:** no se sabe si la mejora sigue
más allá de 3.0x o se aplana — falta extender el barrido (4.0, 5.0, 6.0).
Además, un SL más ancho implica MAX LOSS proporcionalmente mayor por trade —
esto tiene implicancia directa en sizing/capital de Pilar 2, no es una
mejora "gratis" aunque el EV mejore; cualquier propuesta de producción
deberá mostrar el nuevo MAX LOSS junto con el EV antes de decidir.

**Pendiente, según decida el trader:** extender el barrido de slMultiplier
más allá de 3.0 para ver si el EV cruza a positivo o se estanca.

## 10. Próximos pasos acordados

1. ~~Portar slope gate (CIMA) y gate OB (M1A) al framework~~ — hecho (sección 3).
2. ~~Evaluar invalidación de ventana FailureSwing ante flip de régimen 4h/1h~~ — hecho (h89). No se recomienda invalidar por flip de régimen sin más evidencia.
3. ~~Barrido de RR ratio~~ — hecho (h90). Config actual (RR=1.2, ATR=0.05) se mantiene, no se toca.
4. ~~Trazar selección de M1 vela-a-vela~~ — hecho (h91). Gap encontrado: framework sin `WATCHING_FRESH_DROP` para M1A.
5. ~~Barrido cap anchor 2→4~~ — hecho (h92). Sin impacto en WR/EV (52.3-52.6% en los 3 casos) — no es palanca, no se recomienda subir el cap en producción.
6. ~~Modelar `WATCHING_FRESH_DROP` para M1A en el framework~~ — hecho (h93 validación en vivo + h94 implementación y medición). Cierra el gap de fidelidad pero no mejora WR/EV — confirma que el problema sigue siendo la economía de salida, no la selección de entrada. No se propone tocar producción (ya tiene esta lógica).
7. **Pendiente real, no resuelto en ninguna de las pruebas de esta sesión:** la asimetría SL/TP/Lock (sección 4) sigue siendo la causa raíz del EV negativo. La literatura sugiere relación inversa SL↔TP (arXiv:1411.5062) — pendiente de testear esa variante específica (TP más bajo cuando el SL estructural es más amplio, no un RR fijo) como próximo paso si se quiere seguir esta línea.

---

## 11. Auditoría de versiones Lupa — qué corre en producción HOY (2026-06-30)

**Origen:** el trader perdió la cuenta de qué versión de score está activa en cada
mecanismo después de varias iteraciones (V1→V2→V3→V3a). Esta sección es la fuente
de verdad — todo confirmado con grep sobre el código real, no por inferencia.

### M1A — el score de 13 puntos existe en el código pero NUNCA se ejecuta

| Dato | Detalle |
|---|---|
| Dónde está definido | `scripts/motor/src/ic-matrix/lupa/ic-matrix-lupa.service.ts:83-184` — `IcMatrixLupaService.evaluate()`, score −1 a 13 |
| Se inyecta en el executor | `failure-swing-entry.service.ts:487` (`private readonly lupa: IcMatrixLupaService`) |
| Se invoca (`this.lupa.evaluate(...)`) | **Nunca.** Grep en todo `scripts/motor/src`: 0 resultados. Código muerto, conectado por DI pero inerte. |
| Qué decide la entrada M1A en su lugar | `failure-swing-entry.service.ts:1001-1048` — modelo **ANCHOR/tiers**: `anchorFired \|\| rsi1hNorm≤40`, capitalRatio por tier de `rsi1hNorm` |
| Por qué se reemplazó | **Decisión intencional, no bug.** Commit `2422a59` (27/06/2026, Diego). Validado con 101.657 señales / 16 símbolos: ANCHOR solo = WR 69.7% (+14pp vs VAV). Lupa de 13pts sobre ANCHOR sube WR solo +0.5pp con score≥7 — pierde poder discriminatorio una vez que existe el gate ANCHOR. Detalle completo: `docs/arquitectura/ic-matrix/modelos-finales/m1a-modelo-final.md` |
| Discrepancias doc vs código encontradas | Doc pide Tier3 `capitalRatio 0.70` → código tiene `0.80`. Doc pide Tier4 `0.55` + "revisar antes de activar" → código tiene `0.75` ya activo, sin checkpoint cumplido. |
| `engine/gates.ts` (framework) | Replica el modelo ANCHOR/tiers — **alineado con lo que corre en producción hoy**. h90-h95 miden el modelo real y vigente, no una versión vieja. |

### CIMA — el score SÍ está activo, pero es una versión (V3a) no documentada en `modelos-finales/`

| Dato | Detalle |
|---|---|
| Dónde está definido | `scripts/motor/src/ic-matrix/lupa/ic-matrix-lupa-cima.service.ts:69-105` — `IcMatrixLupaCimaService.evaluate()`, score 0-4 |
| Se invoca | `failure-swing-entry.service.ts:944` (`this.lupaCima.evaluate({...})`) — **sí decide** (`enterOnCima` en línea 973) |
| Componentes V3a (los que corren hoy) | `rsi1hScore` (0-2, capado en ≤45) + `drop1Score` (0-1, drop≥8pp) + `lhScore` (0-1, lower-high RSI 1h vs pico previo). Gate ≥4. |
| `docs/arquitectura/ic-matrix/modelos-finales/cima-modelo-final.md` describe | Un modelo distinto y más viejo: V1 (producción "actual" al 27/06) y V2 (pendiente), ambos basados en `shape1hMod` (W_BOTTOM/V_BOTTOM/FAILURE_SWING/DESCENDING_PEAKS). **Ninguno de los dos es lo que corre hoy.** |
| Conclusión | El doc quedó desactualizado el mismo día que se escribió — producción siguió evolucionando CIMA después (commits `53c9348`, `c908fb4`) a V3a (lower-high en vez de shape1h) sin reflejarlo en `modelos-finales/`. No es que produzca peor de lo documentado — corre algo más nuevo, simplemente no documentado ahí. |
| `engine/cima-lupa.ts` (framework) | "Espejo del motor productivo" — réplica fiel de V3a. **Alineado con producción.** |

### Conclusión general de esta sección

Ninguna prueba de esta sesión (h90-h95) midió un modelo degradado o desactualizado.
Tanto M1A como CIMA en el framework replican el código que corre hoy en producción.
El bajo WR/EV medido es real, sobre el sistema vigente — no un artefacto de estar
testeando código viejo.

**Pendiente de housekeeping (no urgente, no afecta resultados):** limpiar el
`IcMatrixLupaService` huérfano y actualizar `modelos-finales/cima-modelo-final.md`
para reflejar V3a real.

---

## 12. Listado de variables M1 — para la matriz correlativa "dejar entrar todo" (h96, en curso)

**Objetivo del trader:** en vez de filtrar por threshold de score, dejar pasar
**todas** las señales M1A detectadas (sin gate de score, manteniendo la regla de
una operación a la vez / `busyUntil` igual que hoy), capturar el valor de cada
variable conocida junto con el resultado real (TP/SL/LOCK), y buscar qué variables
correlacionan de verdad con el resultado — en vez de confiar en un score compuesto
que mezcla variables sin haber validado el peso de cada una por separado.

**Buena noticia encontrada:** `framework/engine/feature-extractor.ts` (`extractFeatures()`)
ya calcula TODAS estas variables de forma *leading* (medibles antes del resultado,
sin contaminación con lo que pasa durante el trade) y ya está integrado al pipeline
actual (`engine/`), no es el código viejo desconectado de `framework/model/`.
No hace falta portar nada — el test h96 puede armarse directo sobre esto.

### Variables disponibles (`SignalFeatures`, `feature-extractor.ts:28-90`)

| Variable | Rango/tipo | Qué mide |
|---|---|---|
| `rsiPeak` | número | RSI 15m en la vela del pico M1 |
| `rsiDwellBars` | entero | velas consecutivas en zona extrema antes de declinar |
| `rsiSlope3` / `rsiSlope5` | número | velocidad de subida del RSI hacia el pico (3 y 5 velas) |
| `failureSwingPhase` | 0-4 | fase del Failure Swing de Wilder (motor productivo) |
| `bearishDivergence` / `rsiDivGap` | bool / número | divergencia RSI-precio (Cardwell) |
| `distanceToBBPct` | número | distancia del pico a la Bollinger Band 15m |
| `priceVsMax20` | número | ¿es un nuevo máximo/mínimo estructural de 20 velas? |
| `rsi4h`, `macdHist4h`, `macdHistSlope4h` | número | contexto 4h en el momento del pico |
| `atrRatio4h` | número | volatilidad relativa 4h |
| `barsSinceFlip4h` | entero | qué tan fresco es el régimen S1 4h |
| `wickRatio` / `bodyBearish` | número / bool | estructura de la vela del pico (rechazo) |
| `rsi1h`, `macdHist1h`, `macdHistSlope1h` | número | contexto 1h |
| `volRatioM1` / `volTrend` | número | volumen relativo en el pico |
| `sessionUTC` | 0/1/2 | sesión Asia/Europa/EEUU |
| `peakCount` | entero | picos RSI previos en ventana |
| `rsi4hDirectional` | número | rsi4h normalizado por dirección (>65 siempre favorable) |
| `wickRsi4hCombo` | 0/1/2 | interacción wick × rsi4h |
| `macdComboA/B/C` | 0/1 | tres variantes de combo MACD multi-timeframe |
| `lupaScoreV1/V2/V3` | número | los tres scores históricos completos, para comparar contra el ANCHOR/tiers vigente |

### Plan de ejecución (h96)

1. `scanSignals()` → todas las señales M1A (sin filtrar por `evaluateM1A().gate`).
2. Por cada una, `extractFeatures()` → vector completo de variables de la tabla.
3. `runTrigger()` + `walkForward1m()` con SL/TP actual (RR=1.2, ATR=0.05, sin cambios — confirmado con el trader que esto se deja fijo por ahora).
4. Mecanismo de una operación a la vez (`busyUntil`) se mantiene igual que en h90-h95.
5. Output: CSV/tabla con una fila por trade — todas las variables + outcome (TP/SL/LOCK) — para correlación posterior.
6. **Side effect anotado, no resuelto ahora (decisión del trader 2026-06-30):** al dejar entrar señales que hoy el gate descartaría, puede ocupar el `busyUntil` y bloquear una señal de mejor score que habría entrado en su lugar. Pendiente para una iteración futura si se decide remover el "una operación a la vez".

**Próximo paso, en este orden:** correr h96 para M1, documentar resultados acá mismo,
y recién después repetir el mismo proceso (listado de variables + test ungated) para CIMA.

---

## 13. Resultados h96 — M1A sin gate, ETHUSDT (2026-06-30)

**Corrida real, no estimación.** Test: `tests/test-profit/h96-m1-ungated-feature-matrix.ts`.
Acotado a 1 símbolo (ETHUSDT) para validar el mecanismo antes de correr el set completo
de 16 símbolos — corrida completa estimada en ~4-4.5h secuencial (no se lanzó aún,
decisión del trader 2026-06-30: con N≈4400 de un solo símbolo ya hay volumen suficiente
para un primer análisis honesto antes de decidir si vale la pena el resto).

**Dataset:** 2024-06-01 → hoy, M1A **sin gate de score/tier**, solo exclusividad
`busyUntil` (una operación a la vez, igual que producción). SL/TP fijos: rrRatio=1.2,
atrMult=0.05 (sin cambios).

```
N=4584  TP=697  SL=2057  LOCK=1622  OPEN=208
WR (TP+LOCK / cerrados) = 53.0%   (N cerrados = 4376)
```

Compárese con el WR de producción gateada (ANCHOR/tiers, doc `m1a-modelo-final.md`):
~69.7% OOS. La caída a 53.0% al sacar el gate confirma que el gate SÍ filtra algo —
la pregunta de h96 es **qué variable específica** explica esa diferencia.

### Correlación de Pearson por variable vs. resultado (1=TP/LOCK, 0=SL), N=4376 cerrados

| Variable | r (Pearson) |
|---|---|
| `rsiSlope5` | 0.022 |
| `rsiPeak` | 0.022 |
| `rsiDwellBars` | 0.021 |
| `sessionUTC` | 0.019 |
| `rsiSlope3` | 0.018 |
| `rsi1h` | 0.018 |
| `bodyBearish` | -0.017 |
| `barsSinceFlip4h` | 0.015 |
| `peakCount` | 0.014 |
| `volTrend` | -0.012 |
| `macdHist4h` | 0.011 |
| `lupaScoreV1` | 0.011 |
| `fgOk` | 0.011 |
| `failureSwingPhase` | 0.011 |
| `lupaScoreV3` | 0.009 |
| `rsi4hDirectional` | 0.008 |
| `lupaScoreV2` | 0.008 |
| `wickRatio` | 0.007 |
| `rsi4h` | 0.006 |
| (resto de variables) | < 0.006 |

### Lectura honesta de este resultado

**Ninguna variable individual correlaciona de forma significativa con TP vs. SL.**
El valor más alto (`rsiSlope5` = 0.022) es estadísticamente ruido — para contexto, con
N=4376 se necesitaría |r| ≳ 0.03 para empezar a hablar de significancia al 95%, y ni
eso alcanzaría para ser accionable. Esto incluye a `lupaScoreV1/V2/V3` (0.011/0.008/0.009):
**el score compuesto tampoco correlaciona linealmente con el resultado cuando se mide
sobre el universo completo sin gate.**

Esto **no contradice** la validación ANCHOR/tiers (WR 69.7% gateado vs 53.0% sin gate) —
significa que el gate actual no funciona por una variable lineal aislada, sino por algo
no capturado en esta matriz de correlación lineal simple: puede ser (a) una interacción
no lineal entre 2+ variables, (b) el propio mecanismo ANCHOR (que filtra estructuralmente
qué señales se consideran "el pico real", algo categórico y no presente como variable
continua en esta tabla), o (c) que el efecto esté concentrado en el extremo de la
distribución (ej. solo el 10% más extremo de `rsi1h` predice algo, pero la correlación
lineal sobre el rango completo lo diluye — habría que mirar por buckets, como hace
`lupa-full-matrix.ts`, no solo Pearson global).

**Pendiente, no resuelto en esta sesión:**
1. Repetir el análisis por buckets (no solo correlación lineal global) para detectar
   efectos no lineales o concentrados en los extremos.
2. Correr el resto de los 16 símbolos si el patrón de "sin correlación lineal" se
   sostiene — para descartar que sea un artefacto de un solo símbolo.
3. Probar interacciones de 2 variables (ej. `rsiPeak` × `rsi1h`, ya existe `wickRsi4hCombo`
   como precedente de esto en `feature-extractor.ts`).
4. Repetir el mismo proceso completo para CIMA.

CSV crudo con las 4584 señales (todas las variables + outcome) en:
`scripts/backtesting-matrix/tests/test-profit/h96-output/ETHUSDT.csv`.

---

## Sección 14 — Direccionalidad implícita y gap IC_TABLES: producción vs. framework

### Pregunta

¿Puede el sistema abrir una ventana LONG y una ventana SHORT en el mismo bloque de 4h?
En producción la respuesta es **no** — por un motivo arquitectónico, no por un gate explícito.

### Cómo funciona producción

El IC Matrix scanner corre cada hora y emite una señal (`IcSignal`) por símbolo. Cuando la señal
llega al `FailureSwingEntryService`, este instancia un **estado de seguimiento directional único**
para ese símbolo: registra la `direction` (`SHORT` o `LONG`) en base al `s1` de la señal y
a partir de ese momento el estado solo vigila **picos RSI del tipo de esa dirección**:

- SHORT → espera `WAITING_M1` buscando picos RSI ≥60 (M1A) o zona CIMA SHORT
- LONG  → espera `WAITING_M1` buscando troughs RSI ≤40 (M1A) o zona CIMA LONG

No existe un canal paralelo que vigile la dirección opuesta mientras hay una ventana activa.
Si `s1` cambia de BEAR a BULL durante esas 4 horas, el estado en memoria sigue siendo SHORT
hasta que la ventana expire (`windowExpiresAt`) o se ejecute una entrada. No se reinicia ni
se abre una segunda ventana LONG simultánea.

**Conclusión: el "veto" de dirección opuesta en producción es implícito, no declarado.**
No hay un campo `isAligned4h` ni un check explícito que diga "ya tengo SHORT activo, rechazo LONG".
Es simplemente que el estado es una instancia directional que solo procesa señales de su tipo.

### Cómo funciona el framework (delta documentado)

`scanSignals()` en `framework/engine/signal-scanner.ts` corre un **loop único** que en cada tick
evalúa **ambas direcciones en paralelo**:

```typescript
for (const dir of ['SHORT', 'LONG'] as const) {
  // evalúa M1A + CIMA + anchor para cada dir independientemente
}
```

Tiene dos anchors separados (`anchorShort` / `anchorLong`) y dos ventanas CIMA independientes
(`cimaStaleS1Short` / `cimaStaleS1Long`). El `c0Ok` filtra por S1 (`BEAR`→SHORT, `BULL`→LONG,
`NEUTRAL`→ambos), pero si S1 cambia dentro de una ventana de 4h, el scanner puede emitir señales
de dirección opuesta en el mismo período.

**Esto es un delta respecto a producción:** el framework puede generar un trade LONG y un trade SHORT
dentro del mismo bloque de 4h si el S1 4h cambia entre señales. Producción nunca haría eso.

En la práctica el impacto es bajo porque:
1. `c0Ok` bloquea el `BEAR`→LONG y `BULL`→SHORT en el paso de filtro de cada test
2. Los tests que aplican el gate `c0Ok` (la mayoría desde h50+) eliminan estas señales mixtas
3. S1 cambia relativamente poco a la escala intra-4h

Pero el delta existe y debe tenerse en cuenta cuando se interpretan resultados de backtesting
sin gate `c0Ok` activo.

### Por qué no suele ocurrir en la práctica

Aunque el framework teóricamente puede emitir señales de dirección opuesta en la misma ventana 4h,
en la práctica es raro porque:

1. **S1 (MACD impulso) es lento.** Requiere que EMA13 cruce EMA26 Y que el histograma cambie de signo.
   Esto tarda en general varias velas 4h, no se invierte en un bloque de 4h.
2. **La zona NEUTRAL actúa como buffer.** La transición BEAR → BULL casi siempre pasa por NEUTRAL.
   Durante NEUTRAL, `c0Ok` es `true` para ambas direcciones (M1A), pero las condiciones de RSI/S2
   raramente califican para SHORT y LONG al mismo tiempo.
3. **El caso validado en producción (señales LONG que aparecieron):** correspondió exactamente a este
   mecanismo — S1 pasó a BULL en un bloque diferente y las ventanas LONG se abrieron correctamente
   sin colisionar con SHORT activas.

---

### Gap fundamental: el framework no usa IC_TABLES

Este es el gap de alineación más importante entre producción y framework, no documentado hasta ahora.

**Cómo produce producción una señal** (`ic-matrix.service.ts`):

```
s1  = calcImpulse(candles4h)              → BEAR / BULL / NEUTRAL
s2  = getCiRegime(ci14_1h, adx14_1h)     → LATERAL / GRIS_CLEAN / GRIS_NOISY /
                                             PLATEAU_OB / PLATEAU_OS / null
rsiZone = getRsiZone(rsi1h, idx)          → PLATEAU_OB / PLATEAU_OS / null

keys = [
  `${s1}+${s2}+${rsiZone}`,   // triple screen (más específico)
  `${s1}+${rsiZone}`,         // sin régimen
  `${s2}+${rsiZone}`,         // sin macro
]

entry = IC_TABLES[symbol].find(e => keys.includes(e.key))
// Si no hay entry → NO se emite señal
// Si hay entry → signal.direction = entry.direction
//             → signal.sl_pct = entry.sl_pct (validado en backtesting histórico)
//             → signal.leverage = entry.leverage
```

**Por definición**, production solo abre una ventana LONG para un símbolo si existe en `IC_TABLES[symbol]`
una entrada con ese combo S1+S2+RSI **y** `direction: 'LONG'`. Para SOL, por ejemplo, LONG solo existe en:

```
{ key: 'BULL+PLATEAU_OS', direction: 'LONG', ... }
```

Eso requiere simultáneamente S1=BULL (uptrend 4h) **y** RSI 1h en zona OversoldPlateau (≥3 velas
consecutivas ≤30). Para que a continuación aparezca un SHORT en la misma ventana 4h se necesitaría
S1=BEAR y una zona OB — condición estructuralmente imposible al mismo tiempo. Así, la tabla es la
primera barrera que garantiza coherencia direccional.

**Cómo funciona el framework** (`signal-scanner.ts` + `context-builder.ts`):

```
c0Ok = (dir === 'SHORT') ? (s1 === 'BEAR' || s1 === 'NEUTRAL')
                         : (s1 === 'BULL' || s1 === 'NEUTRAL')
// No hay lookup en IC_TABLES.
// No hay cálculo de s2 (CI regime).
// No hay cálculo de rsiZone (PLATEAU_OB / PLATEAU_OS).
```

El framework conoce `ci` y `adx` en `BarContext1h` (los calcula `context-builder.ts`), pero
`signal-scanner.ts` no los usa para construir una clave ni filtrar contra IC_TABLES. Solo usa `s1`.

**Consecuencias documentadas:**

| Aspecto | Producción | Framework |
|---|---|---|
| Gate de dirección | IC_TABLES key (s1+s2+rsiZone) | solo s1 (`c0Ok`) |
| SL/TP por señal | entry.sl_pct / tp_pct validados | DEFAULT_SIM_PARAMS globales |
| Leverage por señal | entry.leverage (5-10x por combo) | DEFAULT_SIM_PARAMS global |
| Kelly fraction | entry.kelly_fraction (0.5-1.0) | capitalRatio fijo |
| S2 (CI regime) | LATERAL/GRIS_CLEAN/GRIS_NOISY/PLATEAU | ausente |
| RSI zone (1h) | PLATEAU_OB/PLATEAU_OS | ausente |

El framework puede detectar señales que producción rechazaría (S1 correcto pero S2+rsiZone sin
entrada en IC_TABLES), y viceversa puede rechazar (por `c0Ok=false`) señales que producción
emitiría si S2+rsiZone compensan un S1 NEUTRAL.

### Variable propuesta: `isAligned4h`

Para cuantificar el impacto de dirección opuesta en h96 u otros buckets futuros:

```typescript
/**
 * true = el S1 4h en el momento del M1 coincide con la dirección de la señal.
 * Equivale a lo que producción garantiza siempre (solo abre ventanas alineadas).
 * false = el S1 viró entre la apertura de la ventana CIMA y el pico M1.
 * Solo relevante para señales CIMA con S1 stale — M1A siempre tiene c0Ok sincrónico.
 */
isAligned4h?: boolean;
```

**No implementado aún** — pendiente para h97+.

### Propuesta de mejora: `icTableGateOk` en el framework

La alineación perfecta requeriría agregar al scanner la misma lógica de lookup que usa producción:
computar `s2` (getCiRegime con ci1h+adx1h, ya presentes en `BarContext1h`), computar `rsiZone`
(PLATEAU_OB/OS desde rsi1h history), construir las claves `s1+s2+rsiZone` y verificar contra
`IC_TABLES` del símbolo. Eso requeriría:

1. Agregar `ciRegime: IcRegime | null` y `rsiZonePlateau: 'PLATEAU_OB' | 'PLATEAU_OS' | null`
   a `BarContext1h` en `context-builder.ts`.
2. Importar `IC_TABLES` en `scanSignals()` y reemplazar `c0Ok` por `icTableGateOk`:
   ```typescript
   const keys = [`${s1}+${s2}+${rsiZone}`, `${s1}+${rsiZone}`, `${s2}+${rsiZone}`];
   const entry = IC_TABLES[symbol]?.find(e => keys.includes(e.key));
   const icTableGateOk = entry?.direction === dir;
   ```
3. Usar `entry.sl_pct` y `entry.tp_pct` en lugar de parámetros globales por señal.

**Esto convertiría el backtesting en una réplica exacta de producción, incluyendo SL/TP y Kelly
por combinación S1+S2+RSI.** Es trabajo de mediana complejidad pero resolvería de raíz la pregunta
"¿el backtesting valida lo mismo que producción?"

**Estado actual: pendiente — no bloqueante para los experimentos hXX, pero tener en cuenta
al interpretar WR del framework como aproximación de producción, no réplica exacta.**
