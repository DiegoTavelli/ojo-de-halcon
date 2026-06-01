# Pressure Dinámico por Tramo de Profit

> Diseñado: 2026-05-31
> Estado: concepto validado, pendiente de implementación
> Motivación: el pressure actual es ciego al profit acumulado. Reacciona igual
> estés en -0.1% o en +0.8%. Resultado: en trades ganadores stall a mitad del
> movimiento, el pressure no sale y termina en SL (caso SUI 2026-05-31).

---

## Problema concreto — caso SUI SHORT 2026-05-31

```
Entrada: SHORT 0.9164
t:0  → 103K vol comprador (1.48x baseline), clv=+1 — compradores masivos
t:1  → 65K vol comprador (0.94x), clv=+0.5 — continuación
t:2-4→ sellers intentan tomar control, exitScore 0.99-1.12, precio sube igual
t:6  → 104K vol vendedor (1.5x), exitScore baja a 0.15
t:8  → precio en 0.9181, cvdRunning=1.844 (neto comprador desde entrada)
resultado → SL_HIT, pnl -$9.06
```

El cvdRunning acumuló 1.844 positivo continuamente desde t:0. Esa es la señal
que el pressure no estaba ponderando: la presión compradora acumulada sostenida.
Con el sistema actual, el exitScore individual de cada barra podía dispararse
(t:3=1.12) pero si la siguiente vela era vendedora (t:4), el contador se reiniciaba.

---

## La distinción clave — dos tipos de entrada

El pressure dinámico no aplica igual a todas las entradas. Hay que distinguir:

### M1 Early Entry (Delta-RSI trigger, Stage 1)
- Entrada agresiva antes de los 7pts confirmados
- Capital: 50% del normal
- Filosofía: **capturar la caída inicial rápida, salir antes del primer rebote**
- Pressure: MUY sensible, sale al primer stall claro
- TP/SL: 1% fijos como red de seguridad, pero pressure sale antes

### M2/M3 Structural Entry (failure swing confirmado)
- Entrada conservadora, patrón completo validado
- Capital: 100% normal
- Filosofía: **dejar trabajar el patrón, el TP 1% es el objetivo real**
- Pressure: estándar, no interferir salvo señal fuerte de reversión real
- TP/SL: 1% fijos, pressure como backup solamente

---

## Tramos de profit — configuración por nivel

El pressure evalúa `pnlPct` en cada tick de 1m y ajusta dinámicamente.

### M1 Early — pressure dinámico activo

```
Tramo 0 — zona de riesgo (pnlPct < 0.0%):
  Situación: estamos en pérdida o breakeven
  exitScoreThreshold: 3.0   ← máxima sensibilidad
  consecutiveExitCandles: 2  ← sale con 2 barras adversas consecutivas
  noProgressMinutes: 5       ← si no avanza en 5min → salir
  Lógica: "no hay razón para aguantar pérdida en un probe trade"

Tramo 1 — profit básico (pnlPct 0.0% → 0.3%):
  Situación: estamos ganando algo pero poco
  exitScoreThreshold: 3.5
  consecutiveExitCandles: 2
  noProgressMinutes: 7
  Lógica: "tengo algo, cualquier señal de stall = salir con lo que hay"

Tramo 2 — profit objetivo (pnlPct 0.3% → 0.6%):
  Situación: capturé el objetivo del scalp
  exitScoreThreshold: 4.0
  consecutiveExitCandles: 2
  noProgressMinutes: 10
  Lógica: "estoy en zona de ganancia OK, doy un poco más de margen"

Tramo 3 — movimiento extendido (pnlPct > 0.6%):
  Situación: el movimiento es más grande de lo esperado
  exitScoreThreshold: 5.0   ← sale solo ante señal fuerte
  consecutiveExitCandles: 3
  noProgressMinutes: 15
  Lógica: "esto está yendo más lejos, dejo correr — el TP 1% lo captura"
  Nota: TS futuro (pendiente de implementación) — por ahora TP 1% es el techo
```

### M2/M3 Structural — pressure estándar (no dinámico)

```
exitScoreThreshold: según buildPressureConfig (M1=5, M2=5, M3=4)
consecutiveExitCandles: M1=3, M2=3, M3=2
noProgressMinutes: M1=20, M2=15, M3=10
Lógica: no interferir, dejar al TP 1% trabajar
```

---

## Lectura del caso SUI bajo el sistema dinámico

Con pressure dinámico en modo M1 Early, ¿qué hubiera pasado?

```
t:0  → precio sube a 0.9177 (+0.14% adverso) → pnlPct=-0.14% → Tramo 0
       exitScoreThreshold=3.0, cvdRunning=0.29 (comprador)
       t:0 bull enorme (1.48x, clv=1) → exitScore=0.17 — no alcanza aún

t:1  → precio 0.9182 (+0.20% adverso) → Tramo 0
       t:1 bull (0.94x, clv=0.5) → exitScore=0.19, consecutivas=2
       → wouldExit: TRUE (2 consecutivas bull con precio subiendo en Tramo 0)
       → SALIDA ~0.9182, pérdida -0.20% (máxima controlada)
```

En lugar de esperar hasta SL (-1%), hubiera salido en -0.20%.
Ahorro: 0.80% × $300 margen × 10x = **$24 en ese trade**.

---

## El cvdRunning como señal de salida adicional

El caso SUI muestra que el cvdRunning es el indicador más claro de que el trade
está en peligro. Una mejora propuesta: agregar un gate de cvdRunning:

```
Si cvdRunning > 1.5 (SHORT) o < -1.5 (LONG) sostenido por 3 ticks:
  → Ignorar consecutiveExitCandles: salida directa
  → Razón: el flujo neto acumulado indica presión sostenida en contra

Este gate aplica SOLO en Tramo 0 y Tramo 1 (zona de pérdida o profit mínimo)
En Tramos 2 y 3 el cvdRunning puede ser noise de un spike puntual
```

---

## Arquitectura de implementación

### Dónde vive el código

`colibri-guard.service.ts` — en el loop de 1m, antes del check de presión:

```typescript
// Calcular tramo actual
const tramo = this.getPressureTramo(pnlPct, mechanismTag);
// Ajustar thresholds dinámicamente
const dynamicThreshold = tramo.exitScoreThreshold;
const dynamicConsecutive = tramo.consecutiveExitCandles;
```

### Qué necesita `colibri-guard.start()` 

Un parámetro adicional: `pressureMode: 'DYNAMIC_M1' | 'STANDARD'`

Viene de `colibri.service.ts` → `onSignal()`, que ya tiene el `mechanismTag`
disponible en `entryRsiMeta`.

### Qué NO cambia

- TP 1% y SL 1% fijos — sin tocar, siguen siendo la red de seguridad
- La lógica de buildPressureConfig() para M2/M3 — sin tocar
- Capital: M1 early usa 50% del normal (parámetro en el activate del worker)

---

## Integración con el flujo M1 Early → M2/M3

```
PEAK1_FOUND quality≥2 + Delta-RSI < -1.0
    ↓
Stage 1 (M1 Early):
  capital = params.capital × 0.5
  pressureMode = 'DYNAMIC_M1'
  TP/SL = 1% estándar
  Pressure: sale rápido en Tramos 0-1, deja correr en Tramos 2-3
    ↓ (si sale con profit)
pendingSignal VIVO → tracking RSI continúa
    ↓ (si RSI completa 7pts + M2/M3)
Stage 2 (Structural):
  capital = params.capital (completo)
  pressureMode = 'STANDARD'
  TP/SL = 1% estándar
  Pressure: solo como backup, TP es el objetivo
```

---

## Pendientes antes de implementar

1. [ ] Validar con 20-30 trades en `pressure-1m/` que el cvdRunning sostenido
       correlaciona con SL_HIT (el caso SUI sugiere que sí)
2. [ ] Definir si el pressure dinámico aplica también a M2/M3 en Tramo 0
       (cuando la op está en pérdida) — podría ser útil pero es un cambio mayor
3. [ ] Delta-RSI en el engine (prerequisito para el Stage 1 early entry)
4. [ ] Capital 50% para M1 Early en el worker activate

*Implementar en este orden: Delta-RSI → pressure dinámico Tramos 0-1 → Tramos 2-3*
