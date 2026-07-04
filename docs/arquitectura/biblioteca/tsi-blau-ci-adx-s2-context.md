# TSI Blau + CI + ADX — Instrumentos de contexto para S2 (IC Matrix)

> Documento específico para la capa S2 del IC Matrix (Failure Swing 1h).
> Para el contexto completo de CI y ADX en Colibrí, ver:
> - [`docs/arquitectura/colibri/indicadores/choppiness-index.md`](../colibri/indicadores/choppiness-index.md)
> - [`docs/arquitectura/colibri/indicadores/adx.md`](../colibri/indicadores/adx.md)
> - [`docs/arquitectura/colibri/indicadores/elder-triple-screen.md`](../colibri/indicadores/elder-triple-screen.md)

---

## CI — Thresholds calibrados para cripto (no los de Dreiss)

Los thresholds de Fibonacci publicados por Dreiss (38.2 / 61.8) aplican a
commodities y acciones. **Nuestros backtests en cripto futuros perpetuos muestran:**

```
CI > 62:   CHOPPY — lateral confirmado (coincide con Dreiss 61.8)
CI 50-62:  GRIS — zona de transición (~70% del tiempo en cripto)
CI < 50:   TRENDING — dirección presente (≠ Dreiss que usa < 38.2)
```

**Por qué 50 en lugar de 38.2 para TRENDING en cripto:**
Un CI de 45 en cripto mid-cap puede ser un trend real o un lateral ruidoso.
El backtest (Colibrí, 13.2 meses) mostró que señales en CI < 50 tienen WR
consistentemente superior vs CI < 38.2, que es demasiado restrictivo y raro
(solo ~3% del tiempo). Ver `choppiness-index.md` para la distribución completa.

**Aplicación a S2 FS 1h:**
El CI en el momento del breach 1h se captura como contexto de la ventana:
- `ci1h < 50` en el breach → la ola tenía dirección antes de agotar → ventana más fuerte
- `ci1h 50-62` → ola en gris, el FS ocurrió en un mercado sin dirección clara
- `ci1h > 62` → ola estaba picada, el FS puede ser ruido estructural

Esto es una **hipótesis a validar** — no un gate. Capturar como columna en h111.

---

## ADX — Thresholds estándar (aplican a cripto)

A diferencia del CI, los thresholds de ADX de Wilder (< 20 = sin trend, > 25 = con trend)
se mantienen razonablemente estables entre asset classes. Nuestros datos los confirman.

```
ADX < 20:   Sin dirección — señales de reversión tienen más edge
ADX 20-25:  Zona de transición
ADX > 25:   Tendencia presente — FS en este contexto = agotamiento genuino de ola
ADX > 40:   Tendencia muy fuerte
```

**Para S2 FS 1h:**
`adx1h > 25` en el momento del breach = la ola tenía fuerza antes de agotarse.
El FS en este contexto es más significativo. Capturar como columna.

**CI + ADX juntos:**
El ADX distingue casos que el CI no puede resolver solo:
```
CI = 55, ADX = 28: el precio tiene dirección aunque no sea "trending claro"
CI = 55, ADX = 14: mercado sin dirección real — gris genuino
```
Por eso ambos se capturan. Ver `adx.md` y `choppiness-index.md` para el detalle.

---

## TSI Blau — Por qué en lugar del Force Index

### Por qué NO Force Index para cripto perpetuos

El Force Index (FI = Volumen × ΔPrecio) es el oscilador S2 original de Elder.
Su debilidad en cripto perpetuos: **el volumen tiene ruido estructural**.

Los resets de funding cada 4h generan spikes de volumen artificiales en los momentos
de ajuste. Un FI(2) computado sobre 1h velas recibiría este ruido directamente.
Además, el volumen en perpetuos incluye tanto aperturas como cierres de posición,
mezclando señales de dirección con gestión de riesgo de otros traders.

**Elegimos TSI sobre FI porque:** TSI usa solo precio (doble suavizado de ΔPrecio)
sin volumen. Elimina el ruido de funding y captura lo mismo que buscamos: ¿el momentum
del retroceso se agotó? — sin el contaminante del volumen.

### Fórmula TSI Blau

```
Momentum_bruto  = Cierre_actual − Cierre_anterior
TSI = 100 × EMA(EMA(Momentum, 25), 13)
             ──────────────────────────────────────
             EMA(EMA(|Momentum|, 25), 13)

Signal line = EMA(TSI, 7)
```

La doble suavización (EMA25 → EMA13) hace al TSI significativamente menos reactivo
que el RSI. Esto es una ventaja para el rol de confirmación de estado sostenido.

### Settings: estándar 25/13/7 vs rápido 6/13/4

Para nuestro contexto en 1h:

| Configuración | Latencia | Rol ideal |
|---|---|---|
| **25/13/7** (estándar) | Alta — confirma solo tendencias sostenidas | **Confirmación de estado S2** |
| 6/13/4 (rápido) | Baja — reacciona más rápido | Detección de cambio intraday |

Para S2 FS 1h usamos **25/13/7**: queremos confirmar que el momentum cambió de forma
sostenida, no que hubo una pequeña oscilación. El RSI FS ya captura el evento puntual
(el breach). El TSI con 25/13/7 confirma que ese evento tiene respaldo de momentum real.

**El framework ya implementa TSI 25/13/7.** No se requiere cambio de configuración.

### Señales TSI relevantes para S2

**Cruce de signal line (el más útil para S2):**
- TSI cruza debajo de signal → momentum 1h cambia a bajista → acompaña el FS SHORT
- TSI cruza encima de signal → momentum 1h cambia a alcista → invalida ventana SHORT

**Para capturar en h111:**
- `tsiAboveSignal` al momento del breach: ¿estaba TSI ya debajo de signal?
  Si sí: FS + momentum confirmado simultáneamente = mayor calidad de ventana
- `tsiSlope` al breach: ¿qué tan rápido caía el TSI?

**h110 ya mostró:** `tsiAbove=false` aporta +6pp OOS sobre M1A. Este es el mecanismo.
Con la ventana S2 formal se puede capitalizar más precisamente.

### TSI divergencia — nota para contexto 4h

En 4h, el TSI divergencia precio/indicador es la señal de agotamiento de tendencia
de mayor plazo. Si el precio hace nuevo máximo pero el TSI 4h no → el S1 está débil.
Esto es contexto adicional para la ventana S2 — no un gate, sino un enriquecimiento.

---

## Los dos indicadores S2 que complementan el RSI FS

El framework para S2 FS 1h tendrá tres instrumentos principales:

```
1. RSI Wilder 14 (1h)   → detecta el EVENTO (breach del FS)
                           "¿Cuándo exactamente agotó la ola?"

2. TSI Blau 25/13/7 (1h) → confirma el ESTADO SOSTENIDO
                           "¿El momentum 1h ya cambió de dirección antes del breach?"

3. CI 14 (1h) + ADX 14 (1h) → clasifica el RÉGIMEN en que ocurrió el breach
                               "¿La ola tenía dirección real o estaba picada?"
```

Y desde la capa 4h (S1 enriquecido):
```
4. CI 14 (4h) → ¿la marea tenía dirección? (más estable que 1h)
5. ADX 14 (4h) → fuerza de esa dirección
6. EMA slope (4h) → dirección pura del precio macro
7. MACD hist slope (4h) → momentum macro (ya en el framework como ema4hSlope/macdHist)
```

Todos capturados como variables (no gates) en el primer test h111.

---

## Instrumentos adicionales a explorar (futuro)

Candidatos a agregar como columnas en h112+ si h111 muestra señales interesantes:

**Force Index(2) 1h** — el S2 original de Elder (sin volumen confiable en cripto, pero
vale medirlo para comparar vs TSI). Si no agrega vs TSI: confirma nuestra elección.

**EMA distance 1h** — distancia normalizada del precio a la EMA(50) en 1h.
En el FS 1h, ¿qué tan alejado del EMA estaba el pico? Un pico muy extendido
respecto al EMA es una señal de sobreextensión más fuerte.

**Volume at peak 1h** — ¿el pico RSI 1h vino con volumen o sin volumen?
Weis: "el precio sin volumen no tiene voto". Un pico RSI 1h sin volumen =
momentum sin respaldo institucional → el FS que sigue es más confiable.
(Advertencia: ruido de funding en cripto — medir con cautela)

**Consecutive 1h closes in direction** — equivalente al Fresh Gate pero en 1h.
¿Cuántas velas 1h consecutivas en la dirección del FS se cerraron antes del breach?

*Documentado: 2026-07-02*
*Corrige y amplía la versión anterior — threshold CI ajustado de 38.2 a 50 para cripto*
