# Estrategia de Entrada Mantis — Diseño v1

**Estado:** diseño conceptual validado en casos reales (BTW, CLO, LAB).
No implementado en motor todavía. Primera etapa: ejecución manual con Diego.

---

## El contexto que diferencia Mantis de IC Matrix

En IC Matrix trabajamos con tokens maduros (SOL, ADA, XRP, INJ, etc.).
Un movimiento de 3-5% en 15m es señal. El RSI se mueve en rangos predecibles.
El SL de 1-2% tiene sentido porque el ruido es controlable.

**En tokens Mantis:**
- ATR = 10-20% del precio (en BTW: $0.01 sobre $0.097 = 10.3%)
- Una vela 15m puede ser -5% sola
- Un spike artificial puede ser +15% y volver en 1 hora
- El noise level hace que un SL de 3% sea ruido, no señal

Esto no hace la estrategia imposible — hace que los TP potenciales sean enormes.
Una caída "normal" en estos tokens es 10-20%. Con 10x leverage = 100-200% de ganancia.
La arquitectura tiene que ser distinta: tolerancia alta, salida inteligente.

---

## El patrón que buscamos

```
PUMP PHASE (días 1-5):
  Token sube 50-300% en pocos días
  Volumen creciente
  RSI 4h > 70, RSI 1h > 65
  Funding subiendo (longs acumulando)

EXHAUSTION SIGNAL (el momento de entrada):
  Primera vela 4h con alto volumen que CIERRA en rojo
  Volumen de la caída ≥ volumen del último push alcista
  RSI 15m: failure swing M1→M2 (mismo patrón que IC Matrix)
  ADX 15m ≥ 20 y DI- cruzando DI+ (tendencia bajista empezando)
  Funding todavía positivo (longs atrapados, van a salir)

CLEAN DROP (lo que queremos capturar):
  Caída sostenida sin rebotes fuertes
  Volumen decreciente pero precio siguiendo bajando
  RSI 15m < 50 y cayendo
  Sin demand OBs visibles en el camino
```

---

## Condiciones de entrada — todas deben cumplirse

### Grupo A — Contexto del token (se evalúa una vez)
```
□ Capa 0: supply < 30% circulante O FDV/MC > 5x
  → Manipulable, los insiders pueden distribuir → la caída será real
□ Pump ≥ 50% desde el inicio en ≤ 7 días
  → Velocidad indica distribución, no acumulación
□ Funding positivo > 0.01% en Binance
  → Longs pagando, presión bajista estructural
  → Si funding negativo → NO ENTRAR (se paga por shortar)
□ Capa 4: sin ZachXBT Nivel 3 activo en pump
  → Si hay investigación activa → Bomb, no Mantis
```

### Grupo B — Señal de entrada (en tiempo real, 15m)
```
□ RSI 15m failure swing: M1 > 70, M2 < M1, RSI cruza bajo M2 → SEÑAL
□ Vela de entrada: la primera vela roja tras M2 con volumen ≥ 80% del pico
  → Volumen bajo en la caída = probable fake / noise
  → Volumen alto = distribución real
□ ADX 15m ≥ 20 (o subiendo desde < 20)
  → Si ADX < 15 y plano → mercado en rango → NO ENTRAR
□ No hay demand OB visible en los primeros 5% debajo del entry
  → Si hay OB fuerte → el precio va a rebotar antes de nuestro TP
```

### Grupo C — Confirmación micro (1m, opcional pero recomendado)
```
□ CHoCH bajista en 1m (primer BOS downward tras el M2)
  → Confirma que el cambio de estructura ya ocurrió en micro
□ No hay spike alcista en la última vela 1m antes de entrar
  → Un spike alcista justo antes = trampa larga, esperar
```

---

## Sizing y leverage

```
Capital Mantis:    parte del Pilar 2 ($100-200 asignados)
Leverage:          5x-10x (validar según ATR)
Margen máximo:     $50 por operación en fase inicial (sin historial OOS)

Regla de leverage según ATR:
  ATR < 5% del precio  → 10x viable
  ATR 5-15% del precio → 5x máximo
  ATR > 15% del precio → 3x o no operar

BTW ejemplo: ATR 10% → leverage máximo 5x
  Margen $50 × 5x = $250 notional
  SL en +20% (1.5x ATR) → MAX LOSS = $250 × 20% = $50
```

---

## Stop Loss — la parte más diferente a IC Matrix

No usar SL porcentual fijo. Usar SL basado en ATR.

```
SL inicial = entry_price + (ATR_15m × 1.5)

Ejemplo BTW:
  Entry: $0.097
  ATR 15m: ~$0.008 (estimado)
  SL: $0.097 + $0.012 = $0.109 (+12.4%)

Esto parece mucho — pero es necesario para sobrevivir el ruido inicial.
La asimetría: si capturamos una caída de 15% con 5x = +75% sobre el margen.
```

### Trailing SL dinámico — 3 fases

```
FASE 1 — Zona de riesgo (precio cayó 0-3% desde entry):
  SL: fijo en entry + 1.5× ATR
  Lógica: todavía en zona de noise, no mover

FASE 2 — Confirmación (precio cayó 3-8% desde entry):
  SL: mover a entry + 0.3× ATR (casi BE, con buffer de ruido)
  Lógica: la caída se confirmó, proteger capital

FASE 3 — Ganancia asegurada (precio cayó > 8% desde entry):
  SL: trailing = precio_actual + 1× ATR
  Lógica: dejar correr pero no devolver toda la ganancia
  → A medida que baja, el SL sigue bajando con él
```

---

## Take Profit — target + salida inteligente

### TP calculado (target inicial)
```
TP_base = entry - (ATR_15m × 3.0)

Ejemplo BTW:
  Entry: $0.097, ATR: $0.008
  TP: $0.097 - $0.024 = $0.073 (-24.7%)
  Con 5x leverage = +123% sobre margen

Ajuste: si hay soporte visible (vela maestra, OB demand, S/R) antes del TP_base
→ TP se mueve al soporte previo
```

### Salida anticipada por Trigger 1m (el componente nuevo)

El 1m trigger no fija el TP — decide cuándo salir antes de llegar a él.
Sale si detecta cualquiera de estas señales en la caída:

```
SEÑAL 1 — CHoCH alcista en 1m:
  Precio hace un BOS hacia arriba en 1m → estructura cambia
  Acción: cerrar inmediatamente al precio de mercado

SEÑAL 2 — RSI 1m cruza 30 hacia arriba (oversold fresh):
  RSI 1m estaba < 30, cruza hacia arriba con volumen subiendo
  → El momento de pánico local terminó, viene rebote
  Acción: cerrar si el precio no retomó la caída en 2 velas 1m

SEÑAL 3 — Volumen de la caída se seca:
  3 velas 1m consecutivas con volumen < 25% del promedio de la caída
  Y precio dejó de hacer nuevos mínimos
  Acción: cerrar si en la vela siguiente el precio no hace nuevo mínimo

SEÑAL 4 — Demand OB tocado:
  Precio llega a un OB demand identificado en 15m
  Acción: cerrar 50% inmediatamente, trailing SL para el resto
```

**Resultado esperado:** salimos con 3-12% de caída real según la estructura,
no esperamos el TP_base completo. En tokens con ATR alto esto es correcto —
los rebotes son violentos y rápidos, mejor salir con ganancia real que esperar el target.

---

## Flujo completo — resumen operativo

```
1. DETECCIÓN (tiempo real o watchlist)
   Diego avisa: "BTW está pumpeando, lleva 3 días"
   Claude: Capa 0 rápida (ya hecha si estaba en watchlist)

2. INVESTIGACIÓN (15-30 min)
   Pipeline 4 capas → semáforo final
   Si 🔴🟡🟡🟢 o similar con Capa 4 limpia → candidato Mantis

3. PREPARACIÓN PRE-ENTRADA
   Claude calcula:
   - ATR 15m actual
   - SL en ATR × 1.5
   - TP_base en ATR × 3.0
   - MAX LOSS = margen × leverage × dist_sl%
   - Leverage según regla ATR
   Diego confirma sizing y MAX LOSS

4. ESPERAR SEÑAL (15m RSI failure swing)
   Claude monitorea o Diego avisa cuando ve M2 en RSI
   Esperar confirmación: vela roja post-M2 con volumen

5. ENTRADA
   Orden LIMIT en el primer pullback tras la señal
   (no entrar en mercado durante la vela roja — esperar micro-retrace)

6. GESTIÓN (Trailing SL automático o manual)
   Fase 1-2-3 según precio se aleja de entry
   Trigger 1m activo desde el momento de entrada

7. SALIDA
   Por Trigger 1m (salida inteligente) → cierre a mercado
   O por Trailing SL si la caída es sostenida y limpia
   O por TP_base si ninguno de los anteriores disparó antes
```

---

## Lo que NO está resuelto todavía (pendiente de validación manual)

```
□ ¿Cuántas velas 15m de confirmación se necesitan? (1 vs 2 velas rojas)
  → Más velas = más seguridad, menos ganancia (entrada más tarde)

□ ¿El trigger 1m necesita CHoCH o alcanza con RSI?
  → Validar con primeras 10-20 operaciones reales

□ ¿El trailing SL en Fase 3 usa ATR fijo o ATR recalculado?
  → ATR recalculado es más preciso pero más complejo de implementar

□ ¿Cómo manejar el spike artificial (patrón LAB)?
  → Si hay investigación de ZachXBT → Bomb, no Mantis (ya resuelto)
  → Si no hay investigación → el SL en ATR × 1.5 debería sobrevivir spike de < 15%

□ ¿Multientrada? ¿Promediar si el precio rebota antes de caer?
  → NO por ahora. Una entrada por señal. Sin promedio en contra.
```

---

## Caso BTW — análisis de la oportunidad (2026-06-14)

```
Estado actual:
  Precio: $0.097 | Pump: +31.8% desde mínimo 24h
  Pico reciente: $0.10544 → actualmente -7.8% del pico
  RSI 1h: 63.1 — todavía alcista, no exhausto
  RSI 15m: 57.3 — neutro/alcista
  Vol 4h: -52% vs pico → agotamiento presente
  Funding: 0.030% cayendo → longs reduciendo

Análisis:
  La caída "perfecta" que Diego marcó en el 15m ya ocurrió (línea roja vertical).
  Ese fue el momento: después de la vela 4h roja con 151.5M de volumen
  (más que la vela alcista de 137.9M) → señal de distribución.
  La caída fue -15% en 19 velas 15m (4h45m) → clean, sin spikes mayores.

  Con la estrategia planteada:
    Entry: ~$0.098
    SL: $0.098 + (ATR×1.5) ≈ $0.098 + $0.012 = $0.110
    TP_base: $0.098 - (ATR×3) ≈ $0.098 - $0.024 = $0.074
    Trigger 1m: habría salido ~$0.083-0.085 (CHoCH alcista en el piso)
    Ganancia real: ~13-15% de caída × 5x leverage = +65-75% sobre margen

Estado ahora: BTW está en recuperación con volumen bajo.
  → La primera oportunidad pasó.
  → Si vuelve a subir hacia $0.104-0.105 con RSI 15m > 65 → segunda señal posible.
  → Mantener en watchlist activa.
```
