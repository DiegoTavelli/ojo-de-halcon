# Pendientes del Sistema

> Este archivo es un índice. El detalle completo vive en `docs/pendientes.md`.
> Los pendientes de desarrollo de agentes están en `canal/para-ingeniero.md`.

---

## Estado rápido

| Área | Archivo completo |
|---|---|
| Backtesting Pilar 1 | `docs/pendientes.md` → sección Pilar 1 |
| Motor + scanner + tp-watcher | `canal/para-ingeniero.md` → ítems [ ] abiertos |
| Estrategia Alpes | `docs/estrategias/alpes.md` |
| Protocolo operativo | `docs/protocolo-operativo/README.md` |

---

## Próximas prioridades (resumen ejecutivo)

### Alta prioridad
1. **[BUG CRÍTICO]** tp-watcher + mantis-scanner: `--no-autorestart` en todos los pm2 start
2. **[BUG]** mantis-scanner: ENTRY_SIGNAL se emite cada tick mientras score ≥7
3. **[BUG]** tp-watcher: placeTrailingStop no valida algoId — falla silenciosa
4. **[FEATURE]** ALERT:MANTIS:MOMENTUM_STALL — detección de consolidación post-entrada

### Media prioridad
5. Arquitectura Fase 2: scripts llamar motor HTTP (no Binance directo)
6. ATR-aware callback en tp-watcher
7. Framework config TP/SL/TS por momentum ("preset de entrada")
8. capital-state.json + trade-log.json: capturar PnL real al cerrar

### Baja prioridad
9. Consolidar Integrado V2 final (Pilar 1 Direccional)
10. Automatizar pipeline SMC+BB → Ojo de Halcón
11. tp-watcher: soporte multi-TP (60/40 split)

---

## Protocolo operativo — referencia

Todo el flujo de operación está en `docs/protocolo-operativo/`:
- `README.md` — índice + 5 pasos
- `01-analisis.md` — candidatos, fases pump, checklists
- `02-funding.md` — semáforo + regla contextual
- `03-estrategias.md` — SHORT y LONG completo
- `04-ejecucion.md` — testnet, revisión, producción
- `lecciones.md` — todas las lecciones por tema
