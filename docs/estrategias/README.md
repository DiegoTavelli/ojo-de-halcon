# Estrategias — Índice por nivel de riesgo

```
pilar1-conservador/   🟢 Bajo riesgo
pilar2-activas/       🟡 Riesgo moderado
conviction/           🔴 Alto riesgo
referencia-tecnica/   📚 Docs técnicos
```

---

## 🟢 pilar1-conservador — Bajo riesgo

Capital principal. Grids neutrales, compounding cada $50, horizonte meses.
El objetivo es ingreso estable y predecible, no maximizar ganancia por trade.

| Doc | Descripción |
|---|---|
| [grid-futuros-conservador.md](pilar1-conservador/grid-futuros-conservador.md) | Grid neutral Pilar 1 — parámetros, compounding, reglas de shift |
| [pilar1-transicion-long.md](pilar1-conservador/pilar1-transicion-long.md) | Grid → LONG en bull run confirmado (BTC mensual >+8%) |
| [pilar1-transicion-short.md](pilar1-conservador/pilar1-transicion-short.md) | Grid → SHORT en bear market (dos meses BTC <-10%) |
| [pilar1-long-standalone.md](pilar1-conservador/pilar1-long-standalone.md) | LONG standalone paralelo al grid — sin cerrar el grid |

---

## 🟡 pilar2-activas — Riesgo moderado

Capital de riesgo ($100-300 por operación). SL definido antes de entrar.
Gestión activa — no es hold pasivo.

| Doc | Descripción |
|---|---|
| [alpes.md](pilar2-activas/alpes.md) | SHORT en techo de pump/dump — con SL estructural, 3x, semanas |
| [pilar2-grid-volatilidad.md](pilar2-activas/pilar2-grid-volatilidad.md) | Grid de volatilidad Pilar 2 — pares laterales con alto volumen intradiario |
| [gestion-capital-pilar2.md](pilar2-activas/gestion-capital-pilar2.md) | Sizing, presupuesto diario, buffer de ganancias |
| [operador.md](pilar2-activas/operador.md) | Gestión post-entrada — TP Guard, cascade, trailing |

---

## 🔴 conviction — Alto riesgo

Capital que aceptás perder entero. Sin SL. La entrada perfecta es el único control de riesgo.
Horizonte meses. Worst case = liquidación del capital asignado, nada más.

| Doc | Descripción |
|---|---|
| [bomb.md](conviction/bomb.md) | SHORT en colapso inevitable — sin SL, 5x, hold de meses, cascada si hay nuevo ATH |

---

## 📚 referencia-tecnica — Docs técnicos

No son estrategias operativas — son documentación de herramientas, órdenes y flujos.

| Doc | Descripción |
|---|---|
| [estrategias-limit-orders.md](referencia-tecnica/estrategias-limit-orders.md) | Tipos de órdenes confirmados en Futuros Binance |
| [ordenes-algo-twap-vp.md](referencia-tecnica/ordenes-algo-twap-vp.md) | TWAP y Volume Participation — qué funciona via API y qué no |
| [twap-acumulacion-grid.md](referencia-tecnica/twap-acumulacion-grid.md) | Acumulación con LIMIT orders escalonadas (adaptación post-TWAP) |
| [flujo-consulta-general.md](referencia-tecnica/flujo-consulta-general.md) | Flujo de trabajo Claude + MCP como co-piloto de trading |
| [eth-2pm-strategy.html](referencia-tecnica/eth-2pm-strategy.html) | Estrategia ETH 2pm — referencia histórica |
