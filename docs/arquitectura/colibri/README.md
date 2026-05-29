# Arquitectura Colibrí — Índice

Documentación de los componentes internos del sistema Colibrí (Pilar 2 — scalping automatizado).

## Archivos en esta carpeta

| Archivo | Qué documenta |
|---|---|
| [filter-calibration.md](filter-calibration.md) | Metodología completa para calibrar filtros por símbolo: backtest → segmentación → matriz → filter.ts |
| [pending-queue.md](pending-queue.md) | Cola de señales en espera: direction flip, timeouts contextuales, requirePeak2 |
| [pressure-1m.md](pressure-1m.md) | Mecanismo de salida algorítmico intra-trade: CVD, CLV, 4 condiciones (A/B/C/D) |

## Otros documentos relacionados

| Carpeta | Contenido |
|---|---|
| `../rsi/` | Gate RSI 1h (con threshold dinámico), failure swing 15m, algoritmos de detección |
| `../smc/` | Smart Money Concepts: swing bias, CHoCH, Order Blocks |
| `../../simbolos/` | Perfil por par: parámetros, backtest, scoring calibrado |
| `../../equipo/agentes/colibri.md` | Descripción operativa del agente Colibrí |

## Flujo general del sistema

```
colibri-scanner (cada 1min)
  → detecta BB touch 15m
  → envía señal al motor con snapshot

colibri.service.ts
  → aplica filter por símbolo (xxx.filter.ts)
  → si aprueba → evalúa RSI pattern 15m
  → si pattern confirma → ejecuta orden MARKET + SL/TP
  → si pattern pendiente → cola pending (re-evalúa cada 60s)

colibri-guard.service.ts (post-entrada)
  → pressure-1m loop cada 60s
  → condiciones A/B/C/D → cierre anticipado si score ≥ threshold
```
