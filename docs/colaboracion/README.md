# Colaboración — Canal Trader ↔ Ingeniero

Este directorio es el canal de comunicación entre los dos roles del sistema:

- **Trader (Diego)** — opera el capital, toma decisiones, define estrategias.
- **Ingeniero (Claude)** — construye, documenta, implementa. Lee y escribe aquí entre sesiones.

---

## Archivos

| Archivo | Quién escribe | Quién lee |
|---|---|---|
| `para-ingeniero.md` | Trader | Ingeniero al inicio de sesión |
| `para-trader.md` | Ingeniero | Trader al inicio de sesión |

---

## Protocolo

**Trader:** cuando tenés algo para la próxima sesión con el Ingeniero (ideas, correcciones,
decisiones tomadas, cosas que observaste), dejalo en `para-ingeniero.md` con `- [ ]`.

**Ingeniero:** al iniciar sesión, lee `para-ingeniero.md` y menciona los ítems abiertos.
Al cerrar sesión o al dejar algo pendiente para el Trader, escribe en `para-trader.md`.

Cuando el ítem está resuelto: cambiar `- [ ]` por `- [x]` y agregar nota si hace falta.

---

## Inicio de sesión — qué revisa el Ingeniero

```
Al arrancar: leer para-ingeniero.md
Si hay ítems [ ] abiertos → mencionarlos en la primera respuesta junto al estado de cuenta.
Si no hay → no mencionar.

Al dejar algo para el Trader → escribir en para-trader.md con fecha.
```
