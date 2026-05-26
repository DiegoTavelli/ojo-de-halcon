# RSI — Arquitectura y conocimiento acumulado

Carpeta dedicada a todo lo relacionado con RSI en el sistema Colibrí.
Cada archivo cubre un aspecto específico; este README es el índice.

## Archivos

| Archivo | Contenido |
|---|---|
| [rsi-1h-gate.md](rsi-1h-gate.md) | Gate de tendencia HTF: umbrales 40-60, fundamento teórico, estado actual |
| [rsi-failure-swing.md](rsi-failure-swing.md) | Patrón RSI Failure Swing (Wilder): definición, parámetros, uso en 15m y 1h |
| [rsi-direction-signal.md](rsi-direction-signal.md) | Dirección del RSI 1h como segundo nivel de filtro (pendiente de implementar) |

## Jerarquía de uso en Colibrí

```
RSI 1h (tendencia mayor)
  └── Gate de valor: 40-60 bloquea tendencias fuertes          ← implementado
  └── Gate de dirección: RSI 1h subiendo/bajando vs 50         ← investigado, pendiente

RSI 15m (trigger de entrada)
  └── Failure Swing: 4 pasos, parámetros ajustados             ← implementado
  └── Trough1 floor LONG = 20 (no entrar en capitulación)      ← implementado
  └── Peak1 ceil SHORT = 85 (no entrar en RSI extremo)         ← implementado
```
