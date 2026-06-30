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

## 3. Próximos pasos acordados

1. Portar slope gate (CIMA) y gate OB (M1A) al framework — son 100% emulables, sin gap de datos.
2. Re-correr h86/h88 con ambos gates aplicados → número honesto real.
3. Evaluar como experimento nuevo: ¿invalidar la ventana FailureSwing si el régimen 4h
   flipea en contra mientras espera M2? Si mejora WR, sería un cambio de producción,
   no solo de backtest — discutir antes de tocar producción.
