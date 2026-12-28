# Fabio Valentini — AMT + Order Flow aplicado a M1A y CIMA
## Junio 2026

Fuente: entrevista en Chart Fanatics (YouTube).
Valentini: top 3 Robins Club mundial, +500% en 12 meses en división futuros.

---

## El modelo en tres palabras: Location → State → Aggression

Valentini no usa estrategia con reglas cerradas — usa un **modelo** que lee el mercado como es, no como uno quiere que sea. Tres pasos en orden:

### Paso 1 — Market State (balance vs imbalance)
El mercado alterna entre dos estados:
- **Imbalance (out of balance)**: precio se mueve en una dirección con momentum. Vendedores o compradores dominan sin oposición.
- **Balance**: precio oscila entre dos extremos, la mayoría del volumen se transacciona en el centro (POC).

**Regla dura:** solo operar trend-following cuando hay **imbalance**. En balance, el mercado revierte al POC el 70% de las veces → el trend-following da 30% WR.

### Paso 2 — Location (Low Volume Node)
El entry óptimo es el **Low Volume Node (LVN)** del perfil de volumen: el rango de precio donde se transaccionó MUY POCO volumen. Esas zonas no tienen "aceptación" del mercado → precio las cruza rápido en ambas direcciones → si el mercado está en imbalance y hay un LVN arriba/abajo, el precio lo atraviesa con aceleración.

El POC (Point of Control = precio con máximo volumen) es el target natural. El mercado siempre vuelve al POC.

### Paso 3 — Trigger (Aggression)
La ejecución espera **agresión visible**: en plataformas de order flow son "burbujas" grandes (≥30 contratos en NASDAQ 1m). En nuestro contexto: volumen inusualmente alto en la vela del pico M1/CIMA que confirma que operadores reales están vendiendo/comprando ahí.

Sin agresión visible → no hay trade aunque los pasos 1 y 2 estén perfectos.

---

## Dos modelos que se complementan

### Modelo A — Trend Following (New York session, imbalance)
- Condición: mercado sale del rango con momentum
- Entry: en la primera vela de imbalance o en retest del LVN post-breakout
- Target: POC del rango anterior o próxima balance area
- Stop: justo dentro del high/low (NO encima) para evitar la zona de aceleración de liquidaciones

### Modelo B — Mean Reversion (London session / meses de verano / compresión)
- Condición: mercado en compresión / balance claro
- Entry: en el extremo del rango (Value Area High para SHORT, Value Area Low para LONG), en el SEGUNDO intento (no el primero = puede ser falso)
- Target: POC del rango
- Key: "wait for the second drive" — el primer breakout es ruido. Cuando vuelve al rango y hace un segundo push, la probabilidad es alta.

**Importancia para nosotros:** CIMA es esencialmente el Modelo B de Valentini. RSI 15m en zona [48,62) = mercado en "balance zone" después de un pico extremo.

---

## CVD — Cumulative Volume Delta: el indicador líder

CVD = diferencia acumulada entre volumen comprador agresivo y vendedor agresivo.

La razón por la que es **líder** (no lagging como RSI o MACD):
- Cuando precio sube pero CVD baja (divergencia negativa) → compradores no están empujando, precio sube solo por ausencia de vendedores → frágil → alta probabilidad de reversión
- Cuando precio sube con CVD subiendo fuerte → compradores son agresivos → el move está respaldado → NO entrar short

**Aplicación a M1A:** si RSI 15m llega a ≥60 pero el CVD de los últimos N períodos está declinando = distribución real = M1A válido. Si RSI llega a ≥60 con CVD disparándose = momentum real, no es el techo todavía.

El proxy que tenemos hoy: `macdHistSlope` en lupa M1A y CIMA. Es un aproximado lagging. CVD sería más preciso pero requiere datos tick por tick.

---

## Failed Auction — el setup más limpio

Cuando el precio intenta superar un nivel, hay agresión compradora, pero no hay follow-through → "failed auction" → todos los que compraron en el intento quedan atrapados → cuando el precio baja deben cerrar → cierre de LONG = sell adicional → aceleración hacia abajo.

**Mapping a M1A:** el pico RSI 15m ES exactamente un failed auction. El precio intentó ir más arriba, los compradores empujaron (RSI alto = momentum), pero los vendedores absorbieron toda esa agresión → precio cae. El wickRatio que usamos en la lupa M1A captura esto parcialmente (sombra larga superior = rechazo).

**Refinamiento posible:** volumen en la vela M1 vs promedio. Si el volumen es alto en el pico = muchos compradores quedaron atrapados = mayor aceleración de la caída.

---

## Edge Decay y por qué el order flow no lo tiene

Price action pierde edge cuando cambia la volatilidad. RSI e indicadores derivados de precio también.

Valentini dice: "order flow lee la naturaleza verdadera del mercado — no puede tener edge decay porque ves qué pasa, no qué pasó."

**Para nosotros:** el slope gate de CIMA (RSI 1h negativo) y la Lupa M1A son derivados del precio. La razón por la que el slope gate agrega +18pp de WR en todos los símbolos (h57) es que está midiendo algo cercano al "market state" de Valentini — si RSI 1h baja, el mercado en 1h está en imbalance bajista. Eso valida que estamos en el "estado correcto" para entrar short.

---

## Aplicación concreta a M1A y CIMA

### Variable nueva para lupa M1A: volumen relativo en el pico

```
volumeRatio = volumen[m1Idx] / promedio(volumen[m1Idx-20 : m1Idx])
```

- `volumeRatio ≥ 1.5`: agresión institucional en el pico → señal fuerte (Valentini: "big sell ball")
- `volumeRatio < 0.8`: pico de RSI sin volumen = solo retail → señal débil

Hipótesis: M1A con high volumeRatio tiene mayor WR en OOS. A testear en h69.

### Variable nueva para lupa CIMA: validación de "second drive"

CIMA = Modelo B de Valentini. Para que sea un "second drive" válido necesita:
1. Un primer intento (M1A o peak RSI ≥60 en la vela previa a la distribución)
2. Un retroceso a zona media [48,62)
3. Un segundo push que falla con menor volumen que el primero

Gate posible: `volumen[cimaIdx] < volumen_del_peak_previo * 0.7` — la distribución en el "lower high" tiene menos volumen que la primera subida → confirmación de que el segundo push es débil.

### Ubicación en perfil (requiere implementar volume profile en framework)

El target natural según Valentini siempre es el POC. Si tenemos el POC de las últimas 4h/24h, el TP de CIMA/M1A debería ser ese nivel, no un ATR fijo. Esto mejoraría el RR y el WR simultáneamente.

No implementado aún. Requiere calcular POC de barras 4h o 1h en la ventana previa al signal.

### Stop loss dentro del high, no encima

Valentini: "put the stop loss one or two ticks below the high — not above — to avoid being caught in the acceleration zone."

En producción usamos `atrMult = 0.20` como SL. La idea de Valentini es más precisa: SL = precio_del_peak_bar × (1 + small_buffer). Cuando el mercado supera el peak, hay avalancha de stop-loss de shorts → aceleración. Estar out antes de ese nivel = SL más pequeño con misma protección.

---

## Resumen: qué cambiaría en el sistema con estas ideas

| Concepto Valentini | Variable actual | Mejora posible |
|---|---|---|
| Aggression (big orders) | wickRatio (proxy) | volumeRatio en el bar M1/CIMA |
| CVD divergence | macdHistSlope (lagging) | CVD proxy: vol trend en ascenso al pico |
| Market State (imbalance) | RSI ≥60 / slope 1h | Confirmado — slope gate ya captura esto |
| Location (LVN) | no existe | POC/LVN del perfil 4h (pendiente) |
| Second drive (CIMA) | no validado | volumen CIMA < volumen peak previo |
| SL placement | ATR × 0.20 | just-inside-high con buffer mínimo |

**Próximos tests:**
- **h69**: volumeRatio en bar M1A. ¿Alto volumen en pico mejora WR de M1A?
- **h70**: volumeRatio en bar CIMA. ¿Bajo volumen en CIMA (segunda distribución más débil) mejora WR?

---

## Frase clave del video

> "Your ability to predict is zero, but your ability to read is 100%.  
> You are exactly tuning in to the market at the correct moment."

Esto describe el sistema ideal: no anticipar, leer. El RSI peak + drop es una lectura, no una predicción.
El slope gate 1h es una lectura del estado del mercado 1h.
El volumen en el pico sería la lectura de si hay agresión real detrás del movimiento.
