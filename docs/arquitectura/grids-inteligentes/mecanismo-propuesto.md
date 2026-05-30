# Mecanismo propuesto — Triggers y lógica de decisión

## Estado: HIPÓTESIS — pendiente de validación con backtest

Los umbrales específicos (N velas, % distancia, RSI nivel) son estimaciones iniciales.
**No implementar hasta que el backtest valide qué combinación tiene mejor precisión.**

---

## Arquitectura del trigger — PRIMARIA + 2 de 3 confirmaciones

```
SEÑAL PRIMARIA (obligatoria):
  CHoCH 4h confirmado en dirección opuesta al grid
  → Definición: precio rompió el último Higher Low (si grid long) o Lower High (si grid short)
  → Fuente: SmcService / BinanceCustomFuturesBotStatus + SMC 4h manual

  Sin CHoCH → no activar el mecanismo (puede ser pullback normal)

──────────────────────────────────────────────────────

CONFIRMACIÓN 1 — Momentum sostenido (RSI 4h):
  RSI 4h en zona tendencial por ≥ 2 velas consecutivas:
    Precio bajó del rango → RSI 4h < 45 por 2+ velas (downtrend momentum)
    Precio subió del rango → RSI 4h > 55 por 2+ velas (uptrend momentum)

  Evidencia: RSI 4h por encima/debajo de su midline por múltiples velas
  = tendencia establecida, no extensión temporal.

CONFIRMACIÓN 2 — Tiempo / distancia fuera del rango:
  Precio lleva ≥ N velas 4h fuera del rango Y
  Distancia al borde del rango > M%

  N y M = a determinar por backtest (hipótesis inicial: N=3, M=3%)
  Fundamento: cuanto más tiempo y distancia, menor probabilidad de retorno rápido.

CONFIRMACIÓN 3 — Posicionamiento del mercado (funding):
  Funding rate sostenido en misma dirección por ≥ 2 sesiones de funding:
    Grid long acumulado abajo → funding negativo sostenido (mercado apuesta a la baja)
    Grid short acumulado arriba → funding positivo sostenido

  Fuente: BinanceCustomMultiExchangeFunding

──────────────────────────────────────────────────────

DECISIÓN:
  PRIMARIA + ≥ 2 confirmaciones → ACTIVAR CIERRE DE POSICIONES ACUMULADAS
  PRIMARIA + 1 confirmación     → ALERTA al trader, no actuar automáticamente
  Sin PRIMARIA                  → no actuar aunque confirmaciones estén activas
```

---

## Qué se cierra y cómo

**Órdenes NO llenadas** (precio aún no llegó a ellas):
→ Cancelar directamente. Sin pérdida.

**Órdenes YA llenadas** (posiciones abiertas con pérdida flotante):
→ Cerrar con orden LIMIT en el precio actual (no MARKET para evitar slippage).
→ Si no se llena en 2 velas 4h → ajustar al precio actual.
→ Misma lógica que el protocolo de shift dinámico actual.

**No cerrar todo de golpe:** procesar por lotes priorizando las posiciones
con mayor pérdida flotante primero (las más alejadas del rango).

---

## Gestión del falso positivo

Si el mecanismo cierra y el precio vuelve al rango:
- El capital queda libre y disponible
- Se puede reabrir el grid en el rango original o en uno nuevo
- La pérdida realizada es pequeña (estaba distribuida en muchos niveles)

**Regla:** el falso positivo no es un problema grave — el costo es bajo y
el capital se libera para trabajar en otro lado.
El falso negativo (no cerrar cuando el precio no vuelve) es mucho más costoso.

---

## Lo que falta antes de implementar

1. **Backtest de probabilidad de retorno** — ver `backtest-plan.md`
   - ¿Con CHoCH activo, cuántas veces el precio volvió en N velas 4h?
   - ¿Agregar RSI 4h mejora la precisión?
   - ¿Qué distancia/tiempo fuera del rango maximiza la señal?

2. **Integración técnica** — a diseñar después del backtest
   - Lectura del estado real del grid (órdenes llenadas vs pendientes)
   - Binance API: cancelar órdenes LIMIT + cerrar posiciones
   - Notificación al trader antes de ejecutar (primera versión semi-manual)

3. **Primera versión: alertas, no ejecución**
   - El sistema detecta las condiciones y alerta al trader
   - El trader ejecuta manualmente
   - Esto permite validar la señal en producción antes de automatizar
