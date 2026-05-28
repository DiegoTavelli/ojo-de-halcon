# RSI — Arquitectura y conocimiento acumulado

Carpeta dedicada a todo lo relacionado con RSI en el sistema Colibrí.
Cada archivo cubre un aspecto específico; este README es el índice.

## Archivos

| Archivo | Contenido |
|---|---|
| [rsi-1h-gate.md](rsi-1h-gate.md) | Gate de tendencia HTF: umbrales 40-60, fundamento teórico, estado actual |
| [rsi-failure-swing.md](rsi-failure-swing.md) | Patrón RSI Failure Swing (Wilder): definición, parámetros, uso en 15m y 1h |
| [rsi-direction-signal.md](rsi-direction-signal.md) | Dirección del RSI 1h como segundo nivel de filtro (pendiente de implementar) |
| [rsi-1h-pattern-preset.md](rsi-1h-pattern-preset.md) | **Capa 2 — Detección de patrón → selección de parámetros TP/SL** (diseñado, pendiente) |
| [rsi-patterns-investigacion.md](rsi-patterns-investigacion.md) | **Investigación profunda** — todos los patrones RSI, evidencia, crypto-específico, roadmap |
| [rsi-algoritmos-deteccion.md](rsi-algoritmos-deteccion.md) | **Algoritmos técnicos** — pseudocódigo, parámetros y umbrales para cada patrón |
| [rsi-context-engine.md](rsi-context-engine.md) | **RsiContextEngine** — diseño del módulo: interfaz, presets, lógica de selección, fases |

## Jerarquía de uso en Colibrí

```
RSI 1h (contexto estratégico)
  └── Capa 1A — Gate de valor: 40-60 bloquea tendencias fuertes      ← implementado
  └── Capa 1B — Gate de dirección: RSI 1h vs 50                      ← investigado, pendiente
  └── Capa 2  — Pattern detector → preset TP (DCB, FS, Plateau)      ← diseñado, pendiente

RSI 15m (trigger táctico)
  └── Failure Swing: 4 pasos, parámetros ajustados                   ← implementado
  └── Trough1 floor LONG = 20 (no entrar en capitulación)            ← implementado
  └── Peak1 ceil SHORT = 85 (no entrar en RSI extremo)               ← implementado
```

## Separación de responsabilidades

| Capa | Pregunta que responde | Herramienta |
|---|---|---|
| Score system (BB+SMC+funding) | ¿Entro? | Binario SÍ/NO |
| RSI 15m Failure Swing | ¿Cuándo exactamente? | Trigger táctico |
| RSI 1h Gate (40-60) | ¿El par está en tendencia fuerte? | Bloqueo por valor |
| RSI 1h Pattern (Capa 2) | ¿Con qué TP operar este trade? | Preset selector |
