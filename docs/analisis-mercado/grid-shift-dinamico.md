# Grid Shift Dinámico — Gestión de Rango en Movimiento (Pilar 1)

> Estrategia para desplazar el rango del grid cuando el precio se acerca a los límites,
> evitando cerrar el bot y manteniendo la estructura 40% / 60 grids que demostró ser óptima.
> Ver investigación base: `grid-configuracion-optima.md`

---

## ¿Qué es el grid shift?

En vez de cerrar el bot cuando el precio se acerca al techo o al piso,
se desplaza el rango hacia arriba o hacia abajo manteniendo la misma estructura.
El bot sigue generando ciclos sin perder el capital acumulado del Pilar 1.

```
Ejemplo SOL — Shift hacia arriba:
  Rango actual:  $68 – $102  (precio en $95, cerca del techo 80%)
  Shift +20%:    $82 – $122  (precio vuelve a zona media ~50%)
  Shift +20%:    $98 – $147  (si el bull run continúa)
```

---

## Reglas de activación — Shift ARRIBA (bull run)

Hacer shift hacia arriba cuando se cumplan **los 3 criterios simultáneamente**:

```
1. POSICIÓN EN RANGO > 80%
   El precio superó el 80% del rango (queda menos del 20% de techo).
   El bot casi no genera ciclos — no hay costo real en reiniciar.

2. BTC CON TENDENCIA ALCISTA CONFIRMADA
   BTC subió >15% en el mes actual O >10% en las últimas 2 semanas.
   No hacer shift por movimiento aislado de la altcoin.

3. CONTEXTO DE CICLO FAVORABLE
   No estamos en agosto-septiembre (lateralización — mantener rango actual).
   Señal más fuerte en octubre-noviembre de año post-halving (bull run histórico).
```

**Cuánto shiftear:**
```
Shift estándar: +15% del precio actual
Shift agresivo: +20% si BTC subió >25% en el mes

Ejemplo SOL @ $95 (rango $68-$102):
  Shift estándar → nuevo rango: $80 – $121
  Objetivo: que el precio quede en zona 40-50% del nuevo rango
```

**Cuándo reabrir:**
```
Esperar que el precio esté entre el 35% y 55% del nuevo rango antes de activar.
Si el precio sigue subiendo y sale del nuevo rango sin estabilizarse → esperar.
```

---

## Reglas de activación — Shift ABAJO (bear market)

Hacer shift hacia abajo cuando se cumplan **los 3 criterios simultáneamente**:

```
1. POSICIÓN EN RANGO < 20%
   El precio cayó al 20% inferior del rango (queda menos del 20% de piso).
   Riesgo real de que el bot salga por el stop loss.

2. BTC CON TENDENCIA BAJISTA CONFIRMADA
   BTC cayó >15% en el mes actual O >10% en las últimas 2 semanas.
   No hacer shift por corrección menor o ruido.

3. NO HAY CATALIZADOR DE REBOTE INMEDIATO
   Sin evento macro positivo próximo (anuncio, ETF, upgrade de red).
   RSI mensual del par no está en sobreventa extrema (<25).
```

**Cuánto shiftear:**
```
Shift estándar: -15% del precio actual
Solo si el nuevo piso está al menos 10% por encima del stop loss original.
Si el nuevo piso queda muy cerca del stop → evaluar cierre directo del bot.
```

---

## Cuándo NO hacer shift (cerrar el bot en cambio)

| Situación | Acción correcta |
|---|---|
| Precio sale del rango sin señal previa | Cerrar — el bot ya liquidó posiciones |
| Bull run extremo (>40% en el mes) | Cerrar — demasiado rápido para seguir con shift |
| Bear market con BTC -30% en el mes | Cerrar — riesgo sistémico, no es corrección |
| Octubre-Noviembre con señales de nuevo ciclo | Evaluar cierre preventivo antes del movimiento |
| El nuevo rango post-shift deja poco margen al stop | Cerrar y esperar lateralización para reabrir |

---

## Checklist operativo — Cómo ejecutar el shift

### Paso previo obligatorio: cerrar posiciones negativas

Antes de cerrar el bot, revisar la pestaña **Posiciones** en la UI:

```
□ A. ¿Hay posiciones abiertas en negativo (unrealized PnL rojo)?
      SÍ → ir al paso B antes de cerrar el bot
      NO → ir directo al paso 1

□ B. Por cada posición en negativo:
      1. Calcular el precio de breakeven de esa posición
         (precio de entrada promedio visible en la UI)
      2. Poner orden LIMIT de cierre en ese precio de breakeven
         → NUNCA cerrar a mercado — siempre con límite
      3. ¿El precio puede llegar al breakeven en 1-2 velas 4h?
         SÍ → esperar que se llene la orden límite
         NO (precio muy lejos) → mover la orden límite al mejor precio
              razonable dentro del rango actual y esperar máximo 2 velas
      4. Si después de 2 velas no se llenó → ejecutar al precio actual
         con límite ajustado (no mercado — usar el precio de la vela actual)
```

### Checklist principal

```
□ 1. Confirmar los 3 criterios de activación
□ 2. Resolver posiciones negativas (protocolo anterior)
□ 3. Calcular nuevo rango: precio actual ± 15-20% (arriba o abajo)
□ 4. Verificar que el precio quedaría en zona 35-55% del nuevo rango
□ 5. Cerrar el bot desde la UI de Binance (anotar PnL realizado)
□ 6. Esperar 1-2 velas 4h para confirmar que el precio se estabiliza
□ 7. Abrir nuevo grid con misma estructura: 40% rango / 60 grids / 3x / Isolated
□ 8. Actualizar watchlist: nuevo rango, stop loss, PnL acumulado reiniciado
```

**Regla fija:** siempre cerrar posiciones con orden LIMIT, nunca MARKET.
Incluso en momentos de movimiento rápido — poner el límite en el precio actual
de la vela y ajustar si no se llena. El slippage de una orden mercado en momento
de ruptura puede ser significativo.

**Nota:** la API de Binance no permite modificar grids — siempre se hace
cerrando el bot actual y abriendo uno nuevo desde la UI. Claude calcula los parámetros,
el usuario ejecuta desde la app.

---

## Historial de shifts realizados

| Fecha | Par | Rango anterior | Rango nuevo | Motivo | Resultado |
|---|---|---|---|---|---|
| — | — | — | — | — | — |

*(Se actualiza cada vez que se ejecuta un shift)*

---

## Referencias

- Análisis histórico de viabilidad: `grid-viabilidad.md`
- Configuración óptima demostrada: `grid-configuracion-optima.md`
- Ciclos BTC y calendario de riesgo: `ciclos-btc.md`
