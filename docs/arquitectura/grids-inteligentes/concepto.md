# Grids Inteligentes — Concepto y motivación

## El problema del grid actual

Un grid de Binance funciona perfectamente en mercado lateral: el precio oscila
dentro del rango y cada ciclo compra/vende genera un spread ganado.

El riesgo ocurre cuando el precio **sale del rango y no vuelve**:

```
Escenario típico — precio baja fuera del rango:

Grid range: $2.80 — $3.50 (SOL)
Precio actual: $2.20 (salió por abajo)

Estado de las órdenes:
  Órdenes de COMPRA: todas llenadas a $2.80, $2.75, $2.70... → posiciones largas abiertas
  Órdenes de VENTA: todas canceladas / sin llenar (precio nunca subió a venderlas)

Capital comprometido: ~100% en posiciones largas perdedoras
Pérdida flotante: (precio_compra - $2.20) × qty por cada nivel
```

**El "truco" de Binance (para mal):** los grids no tienen stop loss nativo inteligente.
Si el precio establece un nuevo rango más abajo y no vuelve, el capital queda
atrapado en posiciones que sangran indefinidamente.

---

## La idea central

En lugar de esperar pasivamente que el precio vuelva al rango, detectar cuándo
hay evidencia técnica de que **probablemente no va a volver en el corto/mediano plazo**
y cerrar esas posiciones con pérdida pequeña ahora.

**La lógica del costo/beneficio:**

```
Pérdida si cierro ahora:   pequeña (precio salió hace poco)
Pérdida si espero y no vuelve: grande (puede seguir bajando)
Pérdida si cierro y SÍ vuelve: mínima (está distribuida entre todos los niveles del grid,
                                        cada orden individual tiene pérdida pequeña)
```

El error de falso positivo (cerrar cuando el precio iba a volver) tiene costo bajo
porque el capital del grid está dividido en muchos niveles pequeños.
El error de falso negativo (no cerrar cuando el precio no vuelve) tiene costo alto.
Esto justifica un mecanismo con sensibilidad moderada.

---

## Evidencia de la literatura (investigación 2026-05-29)

### El problema es conocido y validado

**FMZQuant (2024-2025):** "Dynamic Grid Trend-Following" — sistema que detecta
cambio de régimen y ajusta/cierra posiciones del grid automáticamente.
Usa ATR dinámico + SMC para detectar cuando el mercado dejó de ser lateral.

**Estadística base:** *"markets trend only 30% of the time — grids work the 70% lateral."*
El 30% trending es exactamente cuando se destruye el capital sin mecanismo defensivo.

### El problema de los métodos estándar

La literatura usa ADX > 25 como detector de tendencia. **Limitación crítica documentada:**
*"Regime is identified AFTER transition completes — by the time ADX confirms,
the trend has been in place for 5-15 bars."* (MonsterTradingSystems, LuxAlgo 2025)

ADX siempre llega tarde porque es una derivada del precio, no el evento mismo.

### Nuestra ventaja — CHoCH como detector temprano

**Change of Character (CHoCH) en 4h** detecta la ruptura de estructura en el momento
en que ocurre, no 5-15 velas después. Es el evento estructural mismo, no una derivada.

Esto nos da una ventaja concreta sobre los sistemas documentados en la literatura:
activar el mecanismo defensivo más temprano, cuando la pérdida flotante es menor.

---

## Diferencia con el shift dinámico actual (Pilar 1)

El shift dinámico actual (`docs/analisis-mercado/pilar1-grids/grid-shift-dinamico.md`)
**mueve el rango** cuando el precio se aleja. Es reactivo y manual.

El mecanismo de grids inteligentes es diferente:

| | Shift dinámico actual | Grid inteligente (propuesto) |
|---|---|---|
| Qué hace | Cierra el grid y reabre en nuevo rango | Cierra las POSICIONES ACUMULADAS del grid actual |
| Cuándo | Manual, cuando el trader lo detecta | Automático, cuando los triggers se confirman |
| Capital | Reinvierte todo el capital en nuevo rango | Libera el capital atrapado para redeploy consciente |
| Decisión | Del trader | Del sistema, con confirmación |

No son excluyentes — pueden coexistir.
