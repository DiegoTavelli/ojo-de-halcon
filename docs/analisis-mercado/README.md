# Análisis de Mercado — Pilar 1 (Grids)

> Investigación de fondo para decidir cuándo activar y desactivar los bots de grid neutro.
> No es un flujo operativo — es contexto histórico y patrones de mercado.
> Última actualización: abril 2026

---

## ¿Para qué sirve esta carpeta?

Los bots de Pilar 1 son grids neutros conservadores (3x, 60 niveles, rango 30-40%).
Funcionan bien en mercados **laterales** y se destruyen en mercados **tendenciales o muy volátiles**.

Esta documentación responde dos preguntas:
1. **¿Cuándo activar un grid?** — qué señales confirman lateralización
2. **¿Cuándo cerrar o pausar?** — qué señales anticipan ruptura del rango

---

## Archivos

| Archivo | Contenido |
|---|---|
| [ciclos-btc.md](ciclos-btc.md) | Fases del ciclo BTC y cómo afectan la lateralización de altcoins |
| [grid-viabilidad.md](grid-viabilidad.md) | Análisis histórico mes a mes de SOL y ADA — cuándo hubiera sido viable activar el grid |
| [grid-configuracion-optima.md](grid-configuracion-optima.md) | Simulación 90 días real — 40%/60 grids es la configuración óptima |
| [grid-shift-dinamico.md](grid-shift-dinamico.md) | Reglas de shift dinámico del rango cuando precio se acerca a límites |
| [backtest-compounding.md](backtest-compounding.md) | Backtest V1 Ago 2022→Abr 2026 con shift + compounding (sin pérdidas) |
| [estrategia-pilar1-validada.md](estrategia-pilar1-validada.md) | **⭐ Resumen ejecutivo — todos los principios validados + checklist diario** |
| [posicion-ciclo-actual.md](posicion-ciclo-actual.md) | **Dónde estamos en el ciclo (2026), escenarios, señales de cambio de fase** |

---

## Resumen ejecutivo — reglas rápidas

### ✅ Activar grid cuando:
- BTC rango mensual < 25% (lateral confirmado)
- BTC sin dirección clara (±10% en el mes)
- Estamos a más de 18 meses del último halving
- Sin evento macro próximo (halving, ETF, FOMC importante)

### ❌ No activar / cerrar grid cuando:
- BTC rango mensual > 40%
- BTC subió o bajó >20% en el mes anterior
- Estamos en los 12 meses posteriores a un halving
- Octubre/Noviembre en año de bull run (históricamente explosivos)

### 📅 Ventanas históricamente seguras:
- **Agosto–Septiembre** — el período más lateral en casi todos los años
- **Febrero–Marzo** en años post-corrección
- **Abril–Mayo** en años de bear market o recuperación gradual

### 🔴 Meses históricamente peligrosos:
- **Octubre–Noviembre** — bull runs y dumps extremos (2021, 2023, 2024)
- **Enero** — arranques explosivos o colapsos de inicio de año
- **Julio** — pumps fuertes de altcoins históricos

---

## Contexto actual (abril 2026)

- Halving BTC: abril 2024 — llevamos 24 meses
- Fase: lateralización post-bull run ✅
- SOL y ADA: grids activos desde abril 2026, en zona media del rango
- Próxima ventana segura: agosto–septiembre 2026
- Riesgo a vigilar: octubre 2026 en adelante — posible inicio de nuevo ciclo alcista
