# trigger-1m — Framework de backtesting del Trigger

## Propósito

Carpeta separada del framework 15m para probar el comportamiento del **Trigger 1m**
en condiciones lo más cercanas posibles a producción.

El framework 15m (../framework/) modela detección de señales y resultado final (TP/SL).
Este framework modela **qué pasa dentro de la ventana del trigger**: los minutos entre
la detección de la señal 15m y la decisión de entrar o cancelar.

---

## Diferencias con el framework 15m

| | Framework 15m | Framework trigger-1m |
|---|---|---|
| Granularidad | Velas 15m cerradas | Velas 1m + RSI fresco |
| Universo | 49 símbolos, años de datos | 1-3 símbolos, períodos acotados |
| Qué modela | Detección + resultado | Comportamiento dentro del trigger |
| Velocidad | Rápido (pocos datos) | Lento (muchas velas 1m) |
| Limitación | No ve intra-vela | Solo períodos cortos por volumen |

---

## Arquitectura

```
trigger-1m/
├── README.md              ← este archivo
├── framework/
│   └── trigger-sim.ts     ← núcleo: simula el trigger tick a tick en 1m
└── tests/
    └── cima-buffer-pepe.ts  ← primer test: buffer gate para CIMA
```

---

## Concepto del RSI fresco en 1m

El trigger en producción calcula RSI 15m fresco incluyendo la vela abierta:

```
RSI_fresco = calcRsi([...15m_cerradas, close_vela_abierta])
```

En el framework 1m lo aproximamos así:

```
Para cada vela 1m en la ventana del trigger:
  RSI_fresco = calcRsi([...15m_cerradas_hasta_señal, close_1m_actual])
```

Esto replica exactamente lo que hace producción: la vela 15m abierta se representa
con el último precio disponible (el close de la última vela 1m cerrada).

---

## Concepto del pivot

Cuando una señal CIMA dispara (drop de 5pp confirmado en vela 15m cerrada):

```
peakRsi  = RSI del pico CIMA (m1Idx)      ← ej: 52.29
pivotRsi = RSI del drop (m1Idx+1)         ← ej: 46.94  ← este es el pivot
```

El **pivot** es el nivel desde donde el sistema daría entrada. Es también el
`invalidationLevel` propuesto para CIMA: si el RSI fresco sube sobre el pivot,
el movimiento se canceló.

---

## Lógica del buffer gate (hipótesis a validar)

```
Estado inicial: RSI fresco = ~pivotRsi (acaba de bajar)

Por cada tick 1m en la ventana (hasta cierre de vela 15m):

  Si RSI_fresco > pivotRsi + tolerance  → CANCELLED (volvió arriba del pivot)
  Si RSI_fresco < pivotRsi - buffer     → ENTER (confirmó caída adicional)
  Si no:                                → WAITING (dentro del rango, sigue esperando)

Si vela 15m cierra sin entrada          → MISS
```

Parámetros a sweepear:
- `tolerance`: cuánto puede subir sobre el pivot antes de cancelar (ej: 0.3, 0.5, 1.0pp)
- `buffer`: cuánto tiene que caer bajo el pivot para dar entrada (ej: 0.5, 1.0, 1.5pp)
- `minWaitBars`: minutos mínimos de espera antes de poder entrar (ej: 0, 3, 5)

---

## Cómo correr tests

```bash
cd scripts/backtesting-matrix
../motor/node_modules/.bin/ts-node --transpile-only trigger-1m/tests/<nombre>.ts
```

---

## Período recomendado

- **Símbolo:** uno a la vez (1m son muchos datos)
- **Período:** 2-3 meses OOS recientes
- **Referencia:** comparar siempre contra baseline (entry al cierre del drop, sin buffer)

---

## Reglas de trabajo (igual que framework 15m)

1. `framework/` nunca se toca en un experimento — solo se extiende con aprobación
2. Cada test va en `tests/` como archivo nuevo
3. Resultado del test siempre muestra: baseline vs propuesto, n, WR, cobertura
4. Si un gate mejora WR y tiene n suficiente → se lleva a producción
5. Si empeora → se documenta por qué y se descarta

---

## Estado actual

| Test | Fecha | Resultado |
|---|---|---|
| `cima-buffer-pepe.ts` | 2026-06-28 | pendiente primer run |
