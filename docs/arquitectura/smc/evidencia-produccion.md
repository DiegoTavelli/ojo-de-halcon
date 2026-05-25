# Evidencia de Producción — Casos SMC Reales

> Este archivo es la base empírica del sistema.
> Cada caso documentado aquí justifica o invalida una decisión de arquitectura.
> No especular — solo lo que realmente sucedió y lo que los datos muestran.

---

## Formato de caso

```
Fecha | Símbolo | Dirección | Outcome
Contexto SMC en el momento (qué decían los indicadores)
Qué hizo el sistema | Qué debería haber hecho
Qué concepto explica el error/éxito
Aprendizaje aplicado al diseño
```

---

## Caso 01 — 2026-05-25 | LINK SHORT | 3 × SL_HIT

### Datos

| Trade | Hora UTC | Entry | bb_pct | smc 15m | Outcome | PnL |
|---|---|---|---|---|---|---|
| 1 | 09:41 | 9.524 | 0.65 | BOS verde activo | SL_HIT | -$9.15 |
| 2 | 10:21 | 9.541 | 1.053 | precio fuera BB sup | SL_HIT | -$8.50 |
| 3 | 11:23 | 9.550 | 0.384 | BB expandida | SL_HIT | -$1.01 |

### Contexto SMC en el momento

- **1h:** BOS alcista activo desde el 24 a la noche. Precio "walking the upper band" durante horas.
- **4h:** swingBias presumiblemente BULLISH — precio venía subiendo sostenido.
- **15m:** BOS verde (alcista) activo durante todo el incidente.
- **bb_pct_entry:** trade 1 = 0.65 (zona media-alta), trade 2 = 1.053 (precio fuera de banda), trade 3 = 0.384 (bajo pero en banda expandida).

### Qué hizo el sistema

- Tres entradas SHORT consecutivas en la misma ola alcista.
- Trade 2 entró sin SL gate (el gate aún no estaba implementado).
- Trade 3 entró con bb_pct=0.384, que parecía una zona baja — pero era artificial: una spike de volumen a las 08:00 UTC expandió las bandas, haciendo que 0.384 no significara "precio bajo real" sino "precio bajo dentro de bandas muy anchas".

### Qué debería haber hecho

- No entrar ninguno de los tres. BOS alcista 1h activo + walking phase = contexto hostil para SHORTs.
- Si hubiera existido `smc4hBias BULLISH` como filtro: los tres trades habrían perdido suficiente score para no entrar.

### Conceptos SMC involucrados

1. **Walking the Band** — precio en fase de continuación alcista, cada toque de BB superior es extensión de tendencia, no reversión.
2. **Pullback vs Reversal** — los retrocesos que dispararon señales eran pullbacks dentro de la ola, no inicios de reversión.
3. **Top-Down Analysis incompleto** — el sistema no tenía jerarquía correcta: 15m > 1h > 4h debería ser al revés.
4. **BB distorsionada por spike de volumen** (trade 3) — bb_pct como única referencia de posición en rango falla cuando las bandas están infladas por un evento anterior.

### Aprendizaje aplicado al diseño

- **Implementado (2026-05-25):** `smc1hBias` como penalización de score en AVAX y LINK.
- **Pendiente:** migrar a `smc4hBias` como primaria, walking band detection como filtro adicional.
- **Pendiente:** normalizar bb_pct por bb_width para detectar bandas expandidas artificialmente.

---

## Caso 02 — 2026-05-25 | AVAX SHORT | 3-4 entradas en la misma ola

### Datos

| Trade | Hora UTC | Entry | bb_pct | Outcome | PnL |
|---|---|---|---|---|---|
| 1 | 09:48 | 9.368 | 0.855 | SL_HIT | -$8.18 |
| 2 (manual) | ~14:31 | 9.472 | 1.589 | Cerrado manual | +$3.28 |
| 3 (motor) | 14:43 | 9.442 | 0.833 | RECONCILER | -$1.42 |

### Contexto SMC en el momento

- **1h:** swingBias BULLISH. BOS verde activo.
- **1m (trade 2):** CHoCH bajista detectado en el pico de las 14:31 — señal temprana de reversión micro.
- **15m:** BOS verde todavía activo cuando entraron los trades 3+.

### Qué hizo el sistema

- Motor entró en el CHoCH de 1m, que era demasiado micro para justificar un SHORT con estructura 15m y 1h aún alcistas.
- Trade 2 (manual) estuvo bien cronometrado: entrada en el CHoCH bajista de 1m en el pico, casi llegó al TP (+$3.28).
- Motor siguió re-entrando (trade 3) sin gate que bloqueara.

### Qué debería haber hecho

- Bloquear re-entrada post SL_HIT en la misma dirección (ya implementado vía sl_gate).
- No entrar en CHoCH de 1m mientras 15m y 1h tienen estructura contraria.

### Conceptos SMC involucrados

1. **CHoCH vs BOS** — el sistema entró en CHoCH 1m (señal temprana, no confirmación). La estructura principal seguía alcista.
2. **Inducement** — el spike bajista de las 14:43 fue probablemente un liquidity sweep para barrer stops de los longs cortos, antes de que el precio siguiera subiendo.
3. **Jerarquía de timeframes rota** — CHoCH de 1m no puede override BOS alcista de 15m y 1h.

### Aprendizaje aplicado al diseño

- **Implementado (2026-05-25):** sl_gate bloquea re-entrada post SL_HIT.
- **Pendiente:** filtro que detecta cuando CHoCH del timeframe de entrada está en conflicto con BOS del timeframe superior.

---

## Caso 03 — 2026-05-25 | DOT SHORT | TP positivo

### Datos

| Trade | Hora UTC | Entry | bb_pct | Outcome | PnL |
|---|---|---|---|---|---|
| 1 | 10:39 | 1.267 | 0.82 | RECONCILER (TP zone) | +$17.94 |

### Contexto SMC en el momento

- **4h:** DOT tenía estructura bajista — LL y LH en formación.
- **1h:** BOS bajista activo.
- **15m:** señal SHORT alineada con la estructura superior.

### Por qué funcionó

- El SHORT estaba alineado con la tendencia en todos los timeframes relevantes.
- Un solo trade, bien timed, ganó $17.94.
- Contraste directo con LINK/AVAX donde la tendencia estaba en contra.

### Aprendizaje

Este caso es la validación positiva del concepto: cuando la jerarquía de timeframes está
alineada (4h bajista → 1h bajista → 15m señal SHORT), el sistema funciona bien.
El problema de LINK/AVAX es exactamente lo opuesto: 4h y 1h alcistas, SHORT en 15m.

### Implicación para el diseño

DOT no necesita cambios en los filtros — funciona porque las condiciones estructurales
estaban correctas. El trabajo está en LINK y AVAX donde la estructura fue ignorada.

---

## Caso 04 — 2026-05-20 | Múltiples símbolos | BTC trending day

> Documentado parcialmente en market-mood-colibri.md (docs/arquitectura/)

### Resumen

8 SHORTs perdedores en el mismo día mientras BTC sostenía tendencia alcista fuerte.
El sistema generó señales técnicamente válidas (BB) pero el contexto de mercado era
completamente hostile para SHORTs.

### Concepto SMC central

- **Macro bias ausente:** el motor no tenía lectura de tendencia en timeframes superiores al de señal.
- Todos los SHORTs eran pullbacks dentro de una tendencia alcista, no reversiones.

### Aprendizaje aplicado al diseño

Este incidente fue el origen del concepto de "Market Mood" (ver market-mood-colibri.md)
y de la investigación SMC que llevó al `smc1hBias` actual.
Es el antecedente directo de la investigación documentada en `filtros-tendencia-mtf.md`.

---

## Casos pendientes de documentar

- [ ] Primeros 30 trades de producción multi-símbolo: cruzar con smc1hBias activo para medir impacto del nuevo filtro
- [ ] Primer caso donde smc1hBias BULLISH bloquea un SHORT que habría ganado (falso negativo)
- [ ] Primer caso donde smc4hBias hubiera bloqueado algo que smc1hBias no detectó

---

*Documento creado: 2026-05-25*
*Actualizar con cada caso relevante de producción*
