# Mesa de Trabajo — Lupa 1h + Threshold Heredado
**Fecha:** 2026-06-08  
**Estado:** DISEÑO — pendiente de backtest

---

## El problema que resuelve

El IC Matrix abre la ventana cuando el 1h configura (S1 + rsi1h en zona).
Para ese momento, el pico RSI 15m ya ocurrió hace 2-8 velas.
El threshold actual (≥60 SHORT / ≤40 LONG) en 15m es el mismo "screen" que el 1h —
no hay separación real de temporalidades. El Triple Screen de Elder no se aplica correctamente.

**Resultado observado:** sistema llega tarde sistemáticamente cuando el mercado cae fuerte
desde el pico (caída brusca tipo "BRUTE"). El rebote posterior en 15m ya no llega a 60.

---

## Arquitectura propuesta — Dos mecanismos paralelos

### Mecanismo A — Failure Swing 15m (EXISTENTE, sin cambios)

```
1h scanner → IC_SIGNAL (S1 4h + rsi1h en zona)
  → abre ventana Failure Swing 15m
  → espera RSI 15m ≥60 (SHORT) / ≤40 (LONG)
  → pico confirmado (3-candle: prevRsi≥60, prevRsi>prevPrevRsi, currentRsi<prevRsi)
  → Lupa evalúa el pico 15m → score≥7 → Trigger 1m → entrada
```

**No se toca.** Sigue siendo el camino principal para mercados que forman picos 15m en zona.

---

### Mecanismo B — Lupa 1h (NUEVO)

```
1h RSI forma failure swing:
  Peak1h ≥ 60 (SHORT) / ≤ 40 (LONG)     ← pico real en 1h
  PrevPrev1h < Peak1h                     ← venía subiendo
  Next1h < Peak1h                         ← empieza a bajar (confirmación al cierre)

  → Lupa evalúa el pico 1h con las mismas fórmulas
  → score≥7 (o ≥5 con Ajuste 1A si rsi1h en zona baja) → ENTRA directamente
  → No espera nada en 15m
  → Trigger 1m se activa para afinar precio de entrada
```

**Primera en disparar gana.** Si Mecanismo B dispara, Mecanismo A no abre ventana para ese símbolo.

---

### Herencia 1h → 15m (EXTENSIÓN FUTURA)

Si Mecanismo B NO disparó (score<7 en 1h) pero SÍ hubo failure swing en 1h confirmado:

```
  → ventana 15m se abre con THRESHOLD REDUCIDO
  → ya no necesita RSI 15m ≥60
  → alcanza con pico local ≥ X (a determinar por backtest: ¿49? ¿52? ¿55?)
  → Lupa evalúa normalmente el pico 15m reducido
  → la convicción estructural del 1h justifica el threshold más bajo
```

**Razón:** el 1h ya validó el failure swing estructural. El 15m solo necesita mostrar
un mini-rebote local — la reversión ya ocurrió en el timeframe mayor.

---

## Lupa en 1h — traducción de componentes

El score Lupa v3 usa estas variables. Traducción a datos 1h:

| Componente actual (15m) | Traducción a 1h |
|---|---|
| `rsiPeak` (RSI en el pico 15m) | RSI en el pico 1h |
| `peakCount` (picos ≥55 en últimas 40 velas 15m) | picos ≥55 en últimas 40 velas 1h (~40h) |
| `timingScore` (hInWindow 4h) | mismo — el pico 1h cae dentro de la ventana 4h |
| `rsiScore` (≥65→+1, ≥70→+2, ≥75→+3) | mismo umbral aplicado al RSI 1h |
| `slopeScore` (pendiente RSI previo) | pendiente calculada sobre velas 1h |
| `wickScore` (mecha en la vela del pico) | mecha de la vela 1h del pico |
| `rsi4hScore` | sin cambio — ya es 4h |
| `macdComboA` | sin cambio — ya usa MACD 4h |

**Nota:** el pico 1h tiene inherentemente más calidad que el 15m — el rsiScore y peakCount
en 1h son más estructurales. Un RSI 1h ≥70 es un dato de peso mayor que RSI 15m ≥70.

---

## Preguntas que resuelve el backtest

**Test 1 — Lupa en 1h baseline:**
¿Cuántas señales genera? ¿WR vs baseline 15m (73.2%)?
Esperado: menos señales, WR similar o mayor (más estructural).

**Test 2 — Threshold heredado:**
Dado que 1h tuvo failure swing (≥60), ¿con qué RSI 15m mínimo el sistema sigue rentable?
Barrer: 45, 49, 52, 55, 58, 60.
Esperado: degradación gradual, punto de corte entre 49 y 55.

**Test 3 — Combinado A+B:**
Total de trades con A y B activos juntos.
¿Cuántos trades adicionales aporta B? ¿WR combinado?

---

## Riesgos conocidos

| Riesgo | Mitigación |
|---|---|
| Picos 1h más lentos = menos trades | Aceptable — mayor calidad |
| Threshold reducido en 15m puede capturar ruido | Solo activo cuando 1h confirmó swing |
| SL más amplio en 1h (vela más grande) | Usar Kelly fraction conservador |
| "Vela 1h fresca" en producción (parcial) | Fase 2: pre-alerta por % de caída intra-hora |

---

## Estado

- [ ] **Test 1:** Lupa en 1h — señales y WR baseline
- [ ] **Test 2:** Threshold heredado 15m — barrido 45/49/52/55/58
- [ ] **Test 3:** Combinado A+B — volume y WR total
- [ ] Decisión: implementar en producción (Mecanismo B primero, herencia después)
