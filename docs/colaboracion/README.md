# Hub de ColaboraciÃ³n â€” Ãndice Maestro

Centro de coordinaciÃ³n entre Trader (Diego) y el Ingeniero (Claude).
Todo lo que el agente necesita para tomar contexto fresco vive aquÃ­.

---

## Estructura

```
colaboracion/
â”œâ”€â”€ canal/
â”‚   â”œâ”€â”€ para-ingeniero.md    â† tareas abiertas del Trader al Ingeniero
â”‚   â””â”€â”€ para-trader.md       â† notas del Ingeniero al Trader
â”œâ”€â”€ operaciones/
â”‚   â”œâ”€â”€ activas/             â† posiciones abiertas ahora
â”‚   â””â”€â”€ historial/           â† operaciones cerradas / post-mortem
â”œâ”€â”€ watchlist/
â”‚   â”œâ”€â”€ pilar1-diego.md      â† grids activos Pilar 1
â”‚   â””â”€â”€ alpes-candidatos.md  â† candidatos pump/dump para estrategia Alpes
â””â”€â”€ pendientes/
    â””â”€â”€ sistema.md           â† backlog de desarrollo del sistema
```

---

## Inicio de sesiÃ³n â€” quÃ© lee el Ingeniero

```
1. canal/para-ingeniero.md       â†’ Ã­tems [ ] abiertos del Trader
2. operaciones/activas/          â†’ posiciones abiertas, estado y contexto
3. watchlist/alpes-candidatos.md â†’ candidatos en seguimiento con alertas activas
```

Si hay Ã­tems abiertos en `para-ingeniero.md` â†’ mencionarlos en la primera respuesta.
Al dejar algo para el Trader â†’ escribir en `canal/para-trader.md` con fecha.

---

## Referencias al protocolo operativo

| QuÃ© necesito | DÃ³nde estÃ¡ |
|---|---|
| Flujo completo de operaciÃ³n | `docs/protocolo-operativo/README.md` |
| AnÃ¡lisis y candidatos | `docs/protocolo-operativo/01-analisis.md` |
| Funding y semÃ¡foro | `docs/protocolo-operativo/02-funding.md` |
| Estructuras SHORT / LONG | `docs/protocolo-operativo/03-estrategias.md` |
| EjecuciÃ³n y testnet | `docs/protocolo-operativo/04-ejecucion.md` |
| Lecciones operativas | `docs/protocolo-operativo/lecciones.md` |
| Estrategia Alpes | `docs/estrategias/alpes.md` |
| GestiÃ³n de capital Pilar 2 | `docs/estrategias/gestion-capital-pilar2.md` |
| InvestigaciÃ³n de tokens | `docs/analisis-mercado/investigacion-tokens/README.md` |
| Mantis â€” protocolo completo | `docs/equipo/agentes/mantis/mantis.md` |
| Operador â€” TP Guard + Cascade | `docs/equipo/agentes/operador.md` |

---

## Protocolo del canal

**Trader:** dejar Ã­tems con `- [ ]` en `canal/para-ingeniero.md`.
**Ingeniero:** al resolver un Ã­tem â†’ cambiar `- [ ]` por `- [x]` + nota.
**Operaciones:** al abrir posiciÃ³n â†’ crear archivo en `operaciones/activas/`. Al cerrar â†’ mover a `operaciones/historial/`.

