# Hub de Colaboración — Índice Maestro

Centro de coordinación entre Trader (Diego) y el Ingeniero (Claude).
Todo lo que el agente necesita para tomar contexto fresco vive aquí.

---

## Estructura

```
colaboracion/
├── canal/
│   ├── para-ingeniero.md    ← tareas abiertas del Trader al Ingeniero
│   └── para-trader.md       ← notas del Ingeniero al Trader
├── operaciones/
│   ├── activas/             ← posiciones abiertas ahora
│   └── historial/           ← operaciones cerradas / post-mortem
├── watchlist/
│   ├── pilar1-diego.md      ← grids activos Pilar 1
│   └── alpes-candidatos.md  ← candidatos pump/dump para estrategia Alpes
└── pendientes/
    └── sistema.md           ← backlog de desarrollo del sistema
```

---

## Inicio de sesión — qué lee el Ingeniero

```
1. canal/para-ingeniero.md       → ítems [ ] abiertos del Trader
2. operaciones/activas/          → posiciones abiertas, estado y contexto
3. watchlist/alpes-candidatos.md → candidatos en seguimiento con alertas activas
```

Si hay ítems abiertos en `para-ingeniero.md` → mencionarlos en la primera respuesta.
Al dejar algo para el Trader → escribir en `canal/para-trader.md` con fecha.

---

## Referencias al protocolo operativo

| Qué necesito | Dónde está |
|---|---|
| Flujo completo de operación | `docs/protocolo-operativo/README.md` |
| Análisis y candidatos | `docs/protocolo-operativo/01-analisis.md` |
| Funding y semáforo | `docs/protocolo-operativo/02-funding.md` |
| Estructuras SHORT / LONG | `docs/protocolo-operativo/03-estrategias.md` |
| Ejecución y testnet | `docs/protocolo-operativo/04-ejecucion.md` |
| Lecciones operativas | `docs/protocolo-operativo/lecciones.md` |
| Estrategia Alpes | `docs/estrategias/alpes.md` |
| Gestión de capital Pilar 2 | `docs/estrategias/gestion-capital-pilar2.md` |
| Investigación de tokens | `docs/investigacion-tokens/README.md` |
| Mantis — protocolo completo | `docs/equipo/agentes/mantis/mantis.md` |
| Operador — TP Guard + Cascade | `docs/equipo/agentes/operador.md` |

---

## Protocolo del canal

**Trader:** dejar ítems con `- [ ]` en `canal/para-ingeniero.md`.
**Ingeniero:** al resolver un ítem → cambiar `- [ ]` por `- [x]` + nota.
**Operaciones:** al abrir posición → crear archivo en `operaciones/activas/`. Al cerrar → mover a `operaciones/historial/`.
