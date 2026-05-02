# Operaciones Abiertas — Briefings para el Trader

> Canal Ingeniero → Trader.
> Cada archivo = una operación activa o una estrategia lista para activar.
> El Trader lee esto antes de la sesión. No necesita buscar nada más para entender el estado.

---

## Cómo funciona esta carpeta

- **Un archivo por operación/estrategia activa.**
- Cuando la posición cierra → el Ingeniero borra o archiva el archivo.
- Cuando hay una estrategia lista para activar → el Ingeniero crea el briefing antes de llamar al Trader.

## Convención de nombres

```
[SÍMBOLO]-[ESTRATEGIA]-[FECHA-APERTURA].md      ← posición abierta
[SÍMBOLO]-[ESTRATEGIA]-LISTO.md                 ← sin posición, esperando candidato
```

## Estado actual

| Archivo | Estado | PnL |
|---|---|---|
| [TAGUSDT-mantis-2026-05-01.md](TAGUSDT-mantis-2026-05-01.md) | 🟢 Posición abierta — Trailing Stop activo | +$44 |
| [LABUSDT-mantis-LISTO.md](LABUSDT-mantis-LISTO.md) | 🔵 Scanner activo — esperando señal de techo | — |
| [MANTIS-PROXIMO.md](MANTIS-PROXIMO.md) | 📖 Contexto general Mantis | — |
