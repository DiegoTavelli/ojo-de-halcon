# Context Engine — Diseño v1 (Mayo 2026)

> Síntesis de decisiones arquitectónicas acordadas.
> Fuente: sesión de diseño 2026-05-27.
> Próximo paso: integración SMC ↔ RSI context (pendiente — ver al final).

---

## Qué resuelve este módulo

El sistema actual entra con parámetros fijos (TP 1% / SL 1%) en todos los setups.
No distingue entre un scalp de baja convicción y un setup con confluencia estructural alta.

El Context Engine lee el estado del mercado en 1h **antes** de que el RSI 15m confirme,
y asigna el preset de parámetros correcto para ese setup específico.
No cambia si se entra — eso sigue siendo el score system + RSI 15m failure swing.
Solo cambia **cómo** se opera la entrada una vez aprobada.

---

## Arquitectura del flujo completo

```
BB 15m touch
     ↓
Score system (BB + SMC + funding) → ¿ENTRAR?
     ↓ SÍ
RsiContextEngine 1h evalúa:
  → Detecta patrones activos (DCB, Oversold Plateau, Divergencia, etc.)
  → Asigna: pending_timeout + preset_candidato

RSI 15m Failure Swing watcher (timeout variable según contexto)
  → Confirma dentro del window → entrada con preset_candidato
  → Expira → descarta + log contexto para análisis

OB Check (con TP del preset, no TP fijo)
  → ¿Hay OB opuesto en el camino? → degradar o invalidar (ver sección abajo)

Executor → coloca órdenes con parámetros del preset final
```

---

## Patrones detectados — diseño simétrico LONG / SHORT

El context engine cubre ambas direcciones con patrones equivalentes.

### SHORT — alta convicción

| Patrón | Descripción | Preset |
|---|---|---|
| **DCB CONFIRMED** | Rebote temporal en downtrend — RSI 40-55, RSI < SMA 1h, Fase 3 bounce fallando | EXTENDED_TP |
| **Divergencia bajista** | Precio HH, RSI LH — agotamiento alcista | EXTENDED_TP |
| **DCB + Divergencia** | Ambos confirmados simultáneamente | DEEP_EXTENDED |
| **Failure Swing 1h bajista** | Peak1 ≥ 60 → pullback → peak2 < peak1 → rompe pivot | EXTENDED_TP |

### LONG — alta convicción

| Patrón | Descripción | Preset |
|---|---|---|
| **Oversold Plateau** | RSI atascado <35 por 3+ velas 1h — acumulación en suelo | EXTENDED_TP |
| **Divergencia alcista** | Precio LL, RSI HL — agotamiento bajista | EXTENDED_TP |
| **Plateau + Divergencia** | Ambos confirmados simultáneamente | DEEP_EXTENDED |
| **Failure Swing 1h alcista** | Trough1 ≤ 40 → rebound → trough2 > trough1 → rompe pivot | EXTENDED_TP |

### Señal opuesta activa → CAUTIOUS

Si hay un patrón activo que **contradice** la dirección del trade:
- LONG con DCB activo → CAUTIOUS (rebote temporal en downtrend = contra el LONG)
- SHORT con Plateau alcista activo → CAUTIOUS

---

## Presets de parámetros

```
DEFAULT:
  TP: 1.0% | SL: 1.0% | Breakeven: ninguno
  → Sin patrón especial o contexto ausente

EXTENDED_TP:
  TP: 2.5% | SL: 1.0% | Breakeven: mover SL a entry cuando precio llega a +1.0%
  → Un patrón confirmado acompaña la dirección

DEEP_EXTENDED:
  TP: 3.5% | SL: 2.0% | Breakeven: diseño pendiente (ver nota)
  → DCB CONFIRMED + Divergencia CONFIRMED coinciden / Plateau + Divergencia
  → Activar solo con 5+ casos validados manualmente

CAUTIOUS:
  TP: 0.8% | SL: 0.8% | Breakeven: ninguno
  → Señal opuesta activa — reducir exposición
```

**Nota DEEP_EXTENDED:** el SL más amplio (2.0%) cambia el riesgo real de la operación.
No activar hasta validar manualmente que el recorrido justifica el SL adicional.

---

## Timeout variable según contexto

El RSI 15m watcher tiene 45min por defecto. El context engine puede extenderlo:

```
DEFAULT / DCB / Divergencia:  45 min  (scalp rápido — la señal es del momento)
OVERSOLD_PLATEAU:             90 min  (el precio consolida en suelo, el FS 15m tarda más)
```

**El stale de precio NO cambia con el timeout extendido.**
Si el precio se movió 0.5% adverse desde el BB touch → stale → descarta.
El tiempo adicional da más oportunidades para que el RSI confirme,
pero no rescata una entrada cuya referencia de precio ya quedó invalidada.

---

## OB Check — integración con presets extendidos

### El problema

El check actual de OB está calibrado para TP 1%.
Con EXTENDED_TP (2.5%) o DEEP_EXTENDED (3.5%), el recorrido a cubrir es mayor
y casi siempre hay algún OB 15m en el camino. Invalidar por cualquier OB 15m
colapsaría los presets extendidos a DEFAULT sistemáticamente.

### Regla: OB 1h vs OB 15m

```
OB 1h en el camino:
  → Invalidación dura — mismo TF que el contexto, no cede.
  → Sin degradación. Si hay OB 1h opuesto entre entry y TP → no entrar.

OB 15m en el camino:
  → Depende de su posición en el recorrido:

  Dentro del primer 30% del TP (cerca del entry):
    → El OB va a frenar antes de que el trade respire.
    → Degradar preset un nivel: DEEP → EXTENDED → DEFAULT → invalidar.

  Más allá del 50% del recorrido:
    → Con momentum del contexto, el precio lo atraviesa.
    → Mantener preset. Registrar en el log para análisis post-trade.
```

### Cadena de degradación

```
DEEP_EXTENDED → [OB 15m cerca] → EXTENDED_TP
EXTENDED_TP   → [OB 15m cerca] → DEFAULT
DEFAULT       → [OB 15m cerca] → invalidar entrada

OB 1h en cualquier punto → invalidar siempre, sin degradar.
```

### OB check dinámico (recorrido según preset)

```
preset = DEFAULT       → limpiar 1.0% en dirección del trade
preset = EXTENDED_TP   → limpiar 2.5% en dirección del trade
preset = DEEP_EXTENDED → limpiar 3.5% en dirección del trade
preset = CAUTIOUS      → limpiar 0.8% en dirección del trade
```

El TP del OB check es dinámico, usa el TP del preset asignado, no el default.

---

## FORMING vs CONFIRMED — regla operacional

```
CONFIRMED → preset activo (EXTENDED_TP o DEEP_EXTENDED)
             El patrón completó sus condiciones en 1h.
             → Cambiar parámetros de la operación.

FORMING   → DEFAULT preset obligatorio.
             El patrón está en progreso, no confirmado.
             → Log: rsi_context_status=FORMING + rsi_context_pattern=<TYPE>
             → Acumular: ¿el patrón confirmó dentro de 2h post-entrada?

ABSENT    → DEFAULT preset.
```

FORMING actúa como mecanismo de aprendizaje: post 20-30 trades, analizar si
`FORMING → CONFIRMED` dentro de 2h ocurre en >70% de los casos.
Si sí → FORMING puede justificar EXTENDED_TP con datos reales.
Hasta entonces → DEFAULT siempre.

---

## Estado de implementación

| Componente | Estado |
|---|---|
| `rsi-engine.ts` (Wilder RSI + Failure Swing) | ✅ Implementado |
| `rsi-pattern.filter.ts` (RSI 15m gate + 1h gate) | ✅ Implementado |
| `rsi-trend-watcher.ts` (monitor post-entrada) | ✅ Implementado |
| DCB detection en 1h | ❌ Pendiente Fase 1 |
| Oversold Plateau detection | ❌ Pendiente Fase 1 |
| RSI Slope 1h | ❌ Pendiente Fase 1 |
| Divergencia alcista/bajista | ❌ Pendiente Fase 2 |
| Failure Swing 1h | ❌ Pendiente Fase 2 (algoritmo en rsi-engine.ts, no wired a context) |
| OB check dinámico (TP por preset) | ❌ Pendiente — ajustar lógica actual |
| Timeout variable por contexto | ❌ Pendiente |
| Integración SMC ↔ RSI Context | ❌ Pendiente — próxima sesión de diseño |

---

## Pendiente inmediato — Relación SMC ↔ RSI Context

La pregunta abierta: ¿cómo interactúan SMC (estructura de precio) y RSI Context (momentum)?
Hoy SMC suma score en Capa 1. El context engine vive en Capa 2.

Temas a resolver:
- ¿Un OB 15m en dirección del trade suma al contexto RSI o son capas independientes?
- ¿El Failure Swing 1h RSI + estructura SMC 1h son la misma señal vista desde dos ángulos?
- ¿El contexto RSI puede degradar el score SMC o solo actúa sobre el preset?

→ Diseñar en próxima sesión antes de implementar Fase 1.
