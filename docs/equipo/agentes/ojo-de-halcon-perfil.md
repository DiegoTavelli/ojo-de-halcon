# 🦅 Ojo de Halcón

**Rol:** Ciclo completo autónomo — detección, entrada, monitoreo, salida  
**Capa:** Pilar 2 — capital de riesgo  
**Vive en:** Script `scripts/monitor/monitor.cjs` + instancias en `runs/`

---

## Quién es Ojo de Halcón

Ojo de Halcón es la estrategia más autónoma del sistema. A diferencia de Mantis
(que solo escanea y entra en short) o el Operador (que solo cuida posiciones
abiertas), Halcón cubre el ciclo completo: detecta el setup, entra, monitorea
la posición en tiempo real y sale.

Es el modo para cuando el usuario no está disponible durante toda la operación.
Halcón no pregunta nada — reporta cada paso en el chat pero ejecuta solo.

---

## Qué hace

1. **Cron 5min** → vigila condiciones del par
2. Al detectar setup → escala a **cron 30s** (precisión pre-entrada)
3. **Ejecuta** MARKET + SL/TP/TS automáticos via AlgoOrder API
4. **Lanza** `scripts/monitor/monitor.cjs` como proceso de monitoreo post-entrada
5. Monitor corre con 0 tokens entre [TICK]. Claude solo activa ante `ALERT:LOSS_EXIT` o `ALERT:PROFIT_EXIT`
6. Si Binance cierra por TP/TS → script termina solo

---

## Cuándo activarlo

Cuando hay un setup técnico claro y el usuario quiere delegar el ciclo completo.
A diferencia de Mantis (pump → short), Halcón puede operar en cualquier dirección
y con cualquier setup (SMC, BB, estructura).

```
"Activá Ojo de Halcón en [SÍMBOLO] — estrategia [A/LONG] — capital $[X]"
```

---

## Sizing por convicción (SL 1.5%, 7x leverage)

| Score | Margen | Riesgo real |
|-------|--------|------------|
| 8-9   | ~$114  | $12 |
| 10-11 | ~$190  | $20 |
| 12+   | ~$286  | $30 (solo si presupuesto ≥ $25) |

Fórmula: `margen = riesgo_obj / (leverage × sl_pct)`

---

## Instancias

Cada operación genera su propia carpeta en `scripts/monitor/runs/YYYY-MM-DD-SYMBOL-DIR/`
con los parámetros exactos del trade.

---

## Protocolo completo

→ `docs/equipo/agentes/ojo-de-halcon.md`  
→ Gestión de capital: `docs/estrategias/gestion-capital-pilar2.md`
