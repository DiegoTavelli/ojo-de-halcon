# Glosario SMC — Smart Money Concepts

> Léxico de referencia para el sistema.
> Cada concepto incluye: definición exacta, cómo se calcula, y qué significa para Colibrí.
> Actualizar este archivo cada vez que se incorpora un concepto nuevo al sistema.

---

## Conceptos de estructura de mercado

### BOS — Break of Structure

**Definición:** El precio cierra por encima de un máximo swing previo (BOS alcista) o por debajo de un mínimo swing previo (BOS bajista). Es la confirmación de que la estructura cambió de dirección.

**Cálculo algorítmico:**
```
BOS alcista = close[i] > swing_high_previo
BOS bajista = close[i] < swing_low_previo
```
El "swing_high_previo" depende del lookback configurado en SmcEngine (cuántas velas a la izquierda y derecha para calificar como pivot).

**Qué significa para Colibrí:**
- BOS alcista activo en 1h o 4h = estructura bullish confirmada
- Entrar SHORT mientras BOS alcista está activo = operar contra la estructura institucional
- El BOS no dura para siempre: se "mitiga" cuando el precio retrocede y toca el nivel del BOS

**Estado en el sistema:** implementado en SmcEngine, expuesto como `swingBias` en SmcService.

**Distinción clave:**
Un BOS es *confirmación* (lagging por definición — espera el cierre). Un CHoCH es la señal anticipada.

---

### CHoCH — Change of Character

**Definición:** El primer quiebre de estructura en dirección contraria a la tendencia dominante. No confirma reversión — es la primera advertencia.

**Jerarquía:**
```
CHoCH bajista en tendencia alcista → "algo está cambiando"
                                   → TODAVÍA NO ES REVERSAL
→ Requiere BOS bajista posterior para confirmar cambio de estructura
```

**Qué significa para Colibrí:**
- Un CHoCH bajista en 15m mientras 1h tiene BOS alcista = señal prematura, alta probabilidad de trampa
- El motor del 2026-05-25 entró en AVAX en el CHoCH de 1m, con 15m y 1h aún en estructura alcista — eso fue la causa del SL
- CHoCH es útil como señal de alerta, no como señal de entrada

**Estado en el sistema:** calculado por SmcEngine pero no usado todavía como filtro de entrada.

---

### swingBias

**Definición interna del sistema:** Campo calculado por SmcEngine a partir de los pivots de tamaño swing (grandes, con lookback amplio). Refleja la tendencia macro del intervalo consultado.

**Valores:** `'BULLISH'` | `'BEARISH'` | `'NEUTRAL'`

**Lógica de cálculo:**
- Serie de HH + HL → BULLISH
- Serie de LL + LH → BEARISH
- Mezcla o datos insuficientes → NEUTRAL

**Diferencia con internalBias:**
`swingBias` usa pivots grandes (movimientos significativos). `internalBias` usa pivots pequeños dentro de los swings. swingBias = tendencia macro, internalBias = micro-estructura dentro de la tendencia.

**Qué intervalo usar:**
- `interval: '4h'` → tendencia de días/semana (la más importante)
- `interval: '1h'` → contexto de sesión, dónde está el precio dentro de la tendencia 4h
- `interval: '15m'` → micro-momentum, no usar para bias de tendencia

---

### Swing High / Swing Low

**Definición:** Un máximo local (swing high) es una vela cuyo high es mayor al high de N velas a la izquierda y derecha. Idem para swing low.

**El lookback N es el parámetro más crítico de todo el sistema SMC.** Un N muy pequeño genera demasiados pivots (ruido). Un N grande genera pocos pivots pero más significativos.

**Regla general validada en la investigación:**
- Para 4h → lookback 5-8 barras a cada lado (representa movimientos de 1-3 días)
- Para 1h → lookback 5-10 barras a cada lado

---

### HH / HL / LH / LL

Los 4 patrones que definen la estructura:

```
HH (Higher High)  = nuevo máximo swing más alto que el anterior → bullish
HL (Higher Low)   = nuevo mínimo swing más alto que el anterior → bullish
LH (Lower High)   = nuevo máximo swing más bajo que el anterior → bearish
LL (Lower Low)    = nuevo mínimo swing más bajo que el anterior → bearish

Estructura alcista confirmada:   secuencia HH + HL
Estructura bajista confirmada:   secuencia LL + LH
Estructura en transición:        mezcla de los 4
```

---

## Conceptos de zonas y niveles

### Order Block (OB)

**Definición:** La última vela de dirección opuesta inmediatamente antes de un movimiento impulsivo que produce un BOS.

**Ejemplo:**
```
Tendencia alcista → hubo BOS alcista (cierre encima del HH previo)
→ La última vela BAJISTA antes de ese impulso alcista = Order Block Bullish
→ Esa zona es donde instituciones colocaron órdenes de compra masivas
→ Si el precio regresa ahí, es alta probabilidad de rebote (instituciones "defienden" su OB)
```

**Por qué importa para Colibrí:**
Si hay un OB alcista sin mitigation entre el precio actual y el área donde queremos entrar SHORT, ese SHORT probablemente fracasará — el precio rebotará en el OB antes de llegar a nuestro TP.

**Mitigation:** cuando el precio toca el rango del OB y reacciona. Un OB mitigado pierde su relevancia.

**Estado en el sistema:** NO implementado todavía. Candidato para próxima fase de desarrollo.

---

### Breaker Block

**Definición:** Un Order Block que fue completamente violado (el precio atravesó el OB sin rebotar). El OB "roto" ahora actúa invertido: soporte se convierte en resistencia, resistencia en soporte.

**Por qué importa:**
Un Breaker Block bajista (OB bullish que fue roto al bajar) es una zona de resistencia institucional sólida — ahí se pueden poner SHORTs con alta confianza. Es el opuesto al OB.

**Estado en el sistema:** NO implementado. Concepto relevante para futura detección de zonas de entrada SHORT de alta calidad.

---

### FVG — Fair Value Gap (Imbalance Zone)

**Definición:** Patrón de 3 velas donde hay un gap entre el high de la vela 1 y el low de la vela 3 (bullish FVG) o entre el low de la vela 1 y el high de la vela 3 (bearish FVG).

**Cálculo algorítmico:**
```python
bullish_fvg = candle[i-2].high < candle[i].low   # gap sin llenar arriba
bearish_fvg = candle[i-2].low  > candle[i].high  # gap sin llenar abajo
```

**Por qué se forma:** el precio se movió tan rápido que no hubo tiempo para llenar todas las órdenes. Los market makers dejaron un "hueco" de liquidez.

**Por qué importa para Colibrí:**
Cuando el precio regresa a un FVG bullish para "llenarlo", el movimiento de baja parece un SHORT válido en BB 15m pero NO es una reversión — es el llenado institucional del gap. El precio muy probablemente rebotará ahí.

El caso AVAX del 2026-05-25: el impulso alcista de las 8:00 UTC muy probablemente dejó FVGs bullish en 15m/1h. Nuestras entradas SHORT en los pullbacks fueron directamente en esas zonas de reclamación.

**Estado en el sistema:** NO implementado. **Alta prioridad para próxima fase.**

**Detección de mitigation:**
Un FVG está "lleno" cuando el precio cierra dentro del rango del gap. FVG no lleno = zona activa de relevancia.

---

### Premium Zone / Discount Zone

**Definición (Fibonacci):**
```
Swing reciente: desde swing_low hasta swing_high
Premium zone  = precio por encima del 50% del swing → zona cara, instituciones DISTRIBUYEN
Discount zone = precio por debajo del 50% del swing → zona barata, instituciones ACUMULAN
Equilibrium   = 50% exacto → zona neutral
```

**Relación con Bollinger Bands:**
- BB superior ≈ Premium zone (precio estadísticamente alto en el rango)
- BB inferior ≈ Discount zone (precio estadísticamente bajo)
- BB media ≈ Equilibrium

**El error crítico de Colibrí:**
Entrar SHORT en BB superior (premium zone) durante tendencia alcista = entrar donde instituciones NO están distribuyendo todavía — están continuando la tendencia. El precio puede seguir siendo "premium" durante horas.

**Cuándo es válido el SHORT en premium zone:**
Solo cuando hay confluencia de señales bajistas en timeframes superiores (BOS bajista en 4h, OB bajista activo sin mitigation, FVG bajista cercano). Sin esa confluencia, el toque de BB superior en tendencia alcista es una trampa.

---

### Liquidity Sweep / Inducement

**Definición — Liquidity Sweep:**
El precio se mueve intencionalmente más allá de un nivel obvio de stops (swing high/low previo, round number) para capturar esas órdenes, y luego revierte rápidamente.

**Definición — Inducement (IDM):**
Movimiento falso diseñado para atraer traders retail en la dirección incorrecta antes de la movida real en sentido contrario.

**Patrón de reconocimiento:**
```
1. Precio se aproxima a swing low previo conocido
2. Spike agresivo por debajo del nivel (wick largo)
3. Volumen alto en la penetración
4. Precio cierra de vuelta por encima del nivel en 1-3 velas
→ = Liquidity sweep bajista → siguiente movimiento probable: alcista
```

**Por qué es relevante para Colibrí:**
En tendencia alcista, los pullbacks que tocan BB inferior frecuentemente son liquidity sweeps:
- El precio baja para "barrer" los stops de los longs ubicados por debajo de swing lows
- Colibrí ve toque de BB inferior y quiere entrar LONG (correcto en ese caso)
- O el precio toca BB superior y los traders retail ponen SHORTs → instituciones barren esos stops alcistas (sweep) → precio sigue subiendo

**Detección algorítmica básica:**
```
wick_pct = (high - close) / (high - low)  # para SHORT sweep
si wick_pct > 0.6 y volumen > 1.5x promedio → posible sweep
si precio regresa > 60% del wick en 2-3 velas → sweep confirmado
```

**Estado en el sistema:** NO implementado. Parcialmente cubierto por `mechaPct` (mecha como % de la vela), que penaliza velas con mechas grandes.

---

## Conceptos de jerarquía de timeframes

### Top-Down Analysis (TDA)

**Definición:** Metodología de análisis que va de mayor a menor timeframe para definir sesgo antes de entrar.

**Jerarquía correcta para Colibrí:**
```
4h  → Macro bias: ¿el mercado es alcista o bajista en días?
       swingBias 4h = la autoridad máxima sobre dirección
       
1h  → Structural context: ¿en qué fase del movimiento 4h estamos?
       ¿Impulso? ¿Corrección? ¿BOS reciente o mitigado?
       
15m → Entry precision: timing exacto de entrada
       Solo para cuándo, nunca para definir dirección
```

**Regla de oro:**
Si 4h dice BULLISH y 15m da señal SHORT → la señal SHORT es de baja calidad por definición.
El 15m nunca override al 4h. El 4h manda.

**Lo que tenemos vs lo que debería ser:**
- Tenemos: `smc1hBias` como referencia principal
- Debería ser: `smc4hBias` como referencia principal, `smc1hBias` como contexto de fase

---

### Mitigation

**Definición:** El proceso por el cual el precio regresa a tocar una zona de interés institucional (OB, FVG, nivel de BOS) y la "consume". Una zona mitigada pierde su relevancia para el siguiente movimiento.

**Distinción crítica:**
- OB sin mitigation → zona activa, alta probabilidad de reacción
- OB mitigado → zona consumida, el precio puede pasar sin rebotar

**Aplicación práctica:**
Antes de entrar SHORT en un nivel, verificar que no hay OBs bullish sin mitigation entre el precio actual y el TP objetivo. Si los hay, el SHORT tiene obstáculos institucionales en el camino.

---

## Conceptos de comportamiento de mercado

### Walking the Band

**Definición:** Cuando el precio "camina" a lo largo de una BB (superior o inferior) tocándola o sobrepasándola repetidamente sin revertir a la media.

**Firma estadística:**
```
closes_above_bb_upper >= 3 en las últimas 20 velas → walking phase activa
```

**Por qué engaña al sistema:**
Cada toque de BB superior genera señal SHORT en Colibrí. Pero en walking phase, esos toques son continuaciones de tendencia, no reversiones.

**Detección propuesta:**
```
recent_walks = count(close > bb_upper, last_20_candles)
if recent_walks >= 3 and swingBias_1h == BULLISH:
    → shortScore -= peso_significativo
    → O: bloquear SHORTs directamente
```

**Estado en el sistema:** NO implementado como filtro. El `smc1hBias` lo captura parcialmente (si el bias es BULLISH durante la walking phase), pero no detecta el fenómeno explícitamente.

---

### Pullback vs Reversal

**El problema de distinción más importante para un sistema de mean-reversion:**

```
PULLBACK (corrección dentro de tendencia):
  → Precio retrocede temporalmente contra la tendencia
  → Típicamente 38-61.8% del movimiento previo
  → La estructura principal NO cambia
  → Después del pullback, la tendencia continúa
  → ENTRAR en dirección contraria al pullback = catastrófico

REVERSAL (cambio real de tendencia):
  → CHoCH bajista → BOS bajista → estructura ya no es alcista
  → Nuevos LL y LH se forman
  → Requiere confirmación en el timeframe de referencia (4h)
  → ENTRAR SHORT aquí = correcto
```

**La trampa de Colibrí:**
El sistema confunde pullbacks profundos (que tocan BB inferior o superior) con reversals.
El filtro SMC debe distinguir: ¿el toque de BB es un pullback dentro de tendencia (mala entrada) o el inicio de un reversal con estructura cambiando (buena entrada)?

**Señal de reversal real vs pullback:**
- Reversal real: tiene CHoCH + BOS en 1h o 4h, volumen decreciente en el impulso previo, FVGs completados
- Pullback: BOS en 4h aún activo, estructura 1h intacta, el precio simplemente retrocedió

---

## Estado de implementación por concepto

| Concepto | Implementado | Prioridad siguiente fase |
|---|---|---|
| BOS / CHoCH | ✅ SmcEngine calcula | — |
| swingBias 1h | ✅ Filtro activo en AVAX/LINK | — |
| swingBias 4h | ⏳ SmcService soporta, no usado como filtro | 🔴 Alta |
| internalBias | ⏳ Calculado, no usado | 🟡 Media |
| Order Block | ❌ No implementado | 🟡 Media |
| FVG detection | ❌ No implementado | 🔴 Alta |
| Liquidity sweep | ❌ Parcial via mechaPct | 🟡 Media |
| Walking the band | ❌ No implementado | 🔴 Alta |
| Premium/Discount zones | ❌ No implementado | 🟡 Media |
| Breaker Block | ❌ No implementado | 🟢 Baja |
| Top-Down Analysis completo | ⏳ Solo 1h, falta 4h como primaria | 🔴 Alta |

---

*Documento creado: 2026-05-25*
*Basado en: experiencia de producción 2026-05-25 + investigación externa*
