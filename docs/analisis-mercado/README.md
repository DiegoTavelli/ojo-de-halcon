# Análisis de Mercado — Índice

```
pilar1-grids/    📊 Grids neutrales — cuándo activar, configurar y cerrar
macro-ciclos/    🌐 Ciclo BTC — fases, posición actual, escenarios
```

→ Para investigación de tokens individuales (pump/dump, holders, vesting): `docs/investigacion-tokens/`

---

## 📊 pilar1-grids — Grids neutrales

Todo lo necesario para decidir cuándo activar, configurar y cerrar un grid de Pilar 1.

| Doc | Contenido |
|---|---|
| [estrategia-pilar1-validada.md](pilar1-grids/estrategia-pilar1-validada.md) | ⭐ Resumen ejecutivo — principios validados + checklist diario |
| [grid-viabilidad.md](pilar1-grids/grid-viabilidad.md) | Análisis histórico mes a mes — cuándo hubiera sido viable activar el grid |
| [grid-configuracion-optima.md](pilar1-grids/grid-configuracion-optima.md) | Simulación 90 días — 40% rango / 60 grids es la config óptima |
| [grid-shift-dinamico.md](pilar1-grids/grid-shift-dinamico.md) | Reglas de shift cuando el precio se acerca a los límites |
| [backtest-compounding.md](pilar1-grids/backtest-compounding.md) | Backtest Ago 2022→Abr 2026 con shift + compounding |

---

## 🌐 macro-ciclos — Ciclo BTC

Contexto estructural para leer cualquier movimiento de mercado.

| Doc | Contenido |
|---|---|
| [posicion-ciclo-actual.md](macro-ciclos/posicion-ciclo-actual.md) | ⭐ Dónde estamos en el ciclo (2026), escenarios, señales de cambio |
| [ciclos-btc.md](macro-ciclos/ciclos-btc.md) | Fases históricas del ciclo BTC y cómo afectan a las altcoins |

---

## Reglas rápidas — grids

**✅ Activar cuando:**
- BTC rango mensual < 25% (lateral confirmado)
- Sin evento macro próximo (halving, ETF, FOMC)
- Más de 18 meses desde el último halving

**❌ No activar / cerrar cuando:**
- BTC subió o bajó >20% en el mes anterior
- Octubre/Noviembre en año de bull run

**📅 Ventanas seguras:** Agosto–Septiembre | Febrero–Marzo post-corrección
**🔴 Meses peligrosos:** Octubre–Noviembre | Enero | Julio
