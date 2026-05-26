# RSI 1h — Dirección como señal de sesgo (pendiente)

## Estado: INVESTIGADO — pendiente de implementar

## El problema

El gate actual (40-60) evalúa solo el **valor** del RSI 1h.
Dos escenarios con el mismo valor tienen implicaciones opuestas:

```
RSI 1h = 47, subiendo desde 38:
  → Par saliendo de downtrend, sesgo alcista emergente
  → LONG alineado con momentum HTF ✅
  → SHORT contra el momentum ❌

RSI 1h = 47, bajando desde 55:
  → Par entrando en zona de debilidad desde neutral
  → SHORT alineado con momentum HTF ✅
  → LONG contra el momentum ❌
```

Ambos pasan el gate de valor, pero tienen win rates diferentes.

## Caso AVAX (2026-05-26)

Chart 1h AVAX: RSI ≈ 45-47, vino de un trough profundo, subió hasta ~50, bajó levemente,
intenta recuperar pero **no logró superar 50**.

Lectura:
- RSI 1h < 50 → sesgo bajista leve
- No rompió 50 → sin confirmación alcista
- Intenta subir desde 45 → podría formar Peak2 en failure swing bajista 1h

**Decisión práctica:**
- Si AVAX toca BB superior → SHORT alineado (RSI 1h bajista + no rompió 50) ✅
- Si AVAX toca BB inferior → LONG contra el sesgo (RSI 1h por debajo y declinando) ❌

Con el gate actual ambas pasarían (47 está dentro de 40-60). Esta es la limitación documentada.

## RSI Failure Swing en 1h como confirmación HTF

El mismo patrón que usamos como trigger en 15m puede usarse en 1h como **filtro de dirección**.

### SHORT — Failure Swing bajista 1h confirmado

```
Peak1 (1h) → Trough (1h) → Peak2 < Peak1 → rompe Trough
                                                   ↑
                        Solo aquí confirmar SHORTs en 15m
```

Ejemplo AVAX: si el RSI 1h está formando este patrón (Peak1~50, pullback~44, Peak2 intentando
subir pero por debajo de 50), y rompe el pivot hacia abajo → confirmación de sesgo bajista HTF.

### LONG — Failure Swing alcista 1h confirmado

```
Trough1 (1h) → Peak (1h) → Trough2 > Trough1 → rompe Peak
                                                      ↑
                         Solo aquí confirmar LONGs en 15m
```

## Propuesta de implementación (futura)

Agregar al filtro RSI 1h una verificación de dirección con 3 niveles:

```
Nivel 1 — valor (implementado):
  RSI 1h dentro de 40-60

Nivel 2 — posición relativa al midline (propuesta):
  Para LONG: RSI 1h > 50 O subiendo con momentum
  Para SHORT: RSI 1h < 50 O bajando con momentum
  → Penalizar score (no vetar) si el nivel 2 no acompaña

Nivel 3 — failure swing 1h (propuesta avanzada):
  Si hay failure swing 1h confirmado en la dirección opuesta → VETO
  Si hay failure swing 1h confirmado en la misma dirección → bonus de score
```

**Por qué no implementar ahora:**
1. Agrega complejidad sin dato empírico que lo justifique
2. Necesitamos 30-50 trades con `rsi_1h_at_entry` para ver si hay diferencia real de win rate
3. El failure swing 1h requiere lookback de ~12 velas 1h → llamada extra a Binance → latencia

## Criterio de activación

Activar investigación cuando:
- Tengamos 30+ trades en el log
- Segmentamos por `rsi_1h_at_entry` en el análisis post-trade
- Alguna banda (ej: 40-44 para LONGs) muestre win rate < 45%

Señal de que la dirección importa y justifica el nivel 2.

## Conexión con multi-timeframe RSI (Wilder)

Wilder describió el alineamiento de RSI en múltiples timeframes como confirmación:
"La señal en el timeframe menor es más confiable cuando el RSI mayor la acompaña."

Para Colibrí:
- Timeframe mayor: 1h (contexto/sesgo)
- Timeframe menor: 15m (trigger/failure swing)

El Nivel 2/3 de arriba es precisamente esa alineación multi-timeframe.
Cuando ambos RSI apuntan en la misma dirección, el setup es de mayor calidad.
