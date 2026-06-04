# RSI — Relative Strength Index + Cardwell Range Shift

**RSI original:** J. Welles Wilder (1978, "New Concepts in Technical Trading Systems")  
**Extensión Range Shift:** Andrew Cardwell (1994, "RSI: The Complete Guide")  
**Período estándar:** 14 velas  
**Relevancia:** base de T1+ET (failure swing), gate de entrada BB_DUAL (plateau), detector de régimen

---

## Parte 1: RSI base (Wilder)

### Qué mide

El RSI mide la velocidad y el cambio del movimiento del precio. Normaliza esa medida
en una escala 0-100 para comparar distintos activos y momentos.

**Pregunta que responde:** en los últimos 14 períodos, ¿las subidas fueron más fuertes
que las bajadas, y por cuánto?

```
RSI = 100 - 100 / (1 + RS)
RS  = AvgGain(14) / AvgLoss(14)

AvgGain: promedio de los movimientos alcistas (solo los días que subió)
AvgLoss: promedio de los movimientos bajistas (solo los días que bajó)
```

### Wilder Smoothing (importante — NO es EMA estándar)

```
Primera AvgGain = suma simple de las primeras 14 ganancias / 14
Siguiente: AvgGain[i] = (AvgGain[i-1] × 13 + Gain[i]) / 14

Equivalente a EMA con α = 1/14 = 0.0714
Mucho más suave que EMA(14) estándar (α = 2/15 = 0.133)
→ El RSI Wilder es más lento y estable que el RSI con EMA convencional
```

### Niveles de Wilder y su problema

Wilder definió 70 = overbought, 30 = oversold. Pero tenía un problema: estos niveles
son iguales sin importar el régimen del mercado. En uptrend, el RSI puede estar
en 70-80 durante meses — no significa "vender". Cardwell encontró la solución.

### Failure Swing (Wilder) — la señal de T1

Wilder observó que una señal más confiable que los niveles era el "failure swing":

```
FAILURE SWING TOP (señal bajista):
  1. RSI sube a zona alta (ej: 62) — llamado M1
  2. RSI baja (pullback, ej: a 52)
  3. RSI sube de nuevo pero NO supera M1 (llega a 58 < 62) — llamado M2
  4. RSI rompe por debajo del pullback (rompe 52 hacia abajo)
  → El momentum alcista se agotó. Señal de SHORT.

FAILURE SWING BOTTOM (señal alcista): mirror exacto
```

La clave: la señal no es el nivel absoluto sino la SECUENCIA (M1 > M2 + break).
Esto es independiente de si el RSI está en 60 o en 40 — la estructura importa.

**Por qué T1 usa esto:** el failure swing ocurre cuando el momentum está intentando
continuar pero no puede. Es el momento exacto de agotamiento, antes de que el precio lo muestre.

---

## Parte 2: Cardwell y los rangos del RSI

### El insight fundamental

Cardwell estudió miles de charts y observó que el RSI no oscila entre 0-100 libremente.
Opera en **rangos distintos según el régimen del mercado**:

```
MERCADO ALCISTA (uptrend):
  Rango típico del RSI: 40-80
  Soporte en ~40: el pullback alcista termina ahí, oportunidad de LONG
  Resistencia en ~80: sobreextensión en uptrend, posible corrección
  
MERCADO BAJISTA (downtrend):
  Rango típico del RSI: 20-60
  Soporte en ~20: raramente alcanza, mercado en caída libre
  Resistencia en ~60-65: rebote bajista termina ahí, oportunidad de SHORT

MERCADO LATERAL (ranging):
  Rango típico del RSI: 40-65
  Soporte en ~40: rebote del lateral
  Resistencia en ~60-65: techo del lateral
  FUERA de rango (>65 o <35): sobreextensión REAL dentro del lateral
```

### Por qué esto cambia todo para BB_DUAL

```
RSI en 72 tiene significados completamente distintos según el régimen:

  En uptrend (ADX>25, CI<45):
    72 es el techo natural del trend — el precio puede seguir subiendo
    No es sobreextensión — es solo "en la zona alta del rango alcista"
    BB_DUAL SHORT aquí = apostar contra el trend = pérdida

  En lateral (ADX<20, CI>62):
    72 está FUERA del rango lateral normal (40-65)
    Es una rotura del techo del lateral = sobreextensión genuina
    El precio casi seguro regresa a la media (mid-band)
    BB_DUAL SHORT aquí = mean reversion = alta probabilidad
```

### El plateau — observación de charts SOL 1h

En lateral puro, el RSI no solo llega a 72 y baja inmediatamente. Se **queda en esa zona**:

```
RSI llega a 72 → se queda en 68-75 por 3-8 velas 1h → luego baja

Este "RSI pegado en el techo" es la firma del lateral genuino.
En momentum/trend, el RSI llega a 72 y SIGUE subiendo (75, 78...) o baja rápido.
En lateral, el RSI se estanca en el extremo porque el precio rebota en la banda.
```

**Definición de plateau en nuestro sistema:**
```
overboughtPlateau: RSI 1h ≥ 3 velas consecutivas en zona [58, 72]
oversoldPlateau:   RSI 1h ≥ 3 velas consecutivas en zona [28, 42]

Con ADX < 20 confirmado, el plateau es más significativo:
  Plateau en lateral real (ADX<20) = sobreextensión genuina → BB_DUAL válido
  Plateau con ADX 20-25 = puede ser momentum sostenido → menor confianza
```

### Range Shift — cómo el RSI detecta cambio de régimen

Cuando el mercado cambia de lateral a trending, el RSI cambia el rango que usa:

```
RANGE SHIFT ALCISTA (lateral → uptrend):
  Antes: RSI piso en 40-45 (lateral normal)
  Transición: RSI piso sube a 50-55 (los pullbacks son más superficiales)
  Después: RSI operando en rango alcista (40-80)

RANGE SHIFT BAJISTA (lateral → downtrend):
  Antes: RSI techo en 60-65 (lateral normal)
  Transición: RSI techo baja a 50-55 (los rebotes no llegan tan alto)
  Después: RSI operando en rango bajista (20-60)
```

**IMPORTANTE — limitación validada por backtest:**
El RSI floor shift (detección del range shift) fue testeado en 13 meses, 4 símbolos, 66 eventos.
Resultado: accuracy de dirección = 41.7% (peor que azar).

Razón probable: los "laterales" en nuestros datos duran 5-12 horas (muy cortos).
Cardwell estudió activos con laterales de días/semanas. La transferencia directa a
crypto intraday no funciona para la DIRECCIÓN del range shift.

**Lo que SÍ funciona del concepto:** el range shift como señal de que el lateral está
terminando tiene algún valor (floor shift detectado en 36% de los eventos con 2.5h de ventaja).
Pero no es suficiente como señal standalone. Usar en combinación con CI y ADX.

---

## Parte 3: RSI en diferentes timeframes (nuestro uso)

```
RSI 1h (SignalContextService):
  → Detecta régimen (plateau, oversold/overbought 1h)
  → Gate de entrada BB_DUAL (overboughtPlateau)
  → Filtro de BTC correlation (oversoldPlateau BTC = veto SHORT)

RSI 15m (RsiService):
  → Entry timing: slope pre-entrada en zona gris
  → ThesisWatcher Capa 2: rsiAtEntry, rsiExtremePost, nuevo high post-entrada
  → Más ruidoso, más reactivo — NO usar para régimen, solo para timing

RSI 4h (SignalContextService):
  → Contexto macro de la posición del precio
  → No usado como gate aún — posible mejora futura
```

---

## Resumen de reglas prácticas

```
BB_DUAL SHORT válido cuando:
  ✅ RSI 1h en overboughtPlateau (≥3 velas en [58,72])   → sobreextensión confirmada
  ✅ BTC RSI 1h NO en oversoldPlateau                    → BTC no va a arrastrar alts
  ✅ ADX < 20 (o < 25 con CI > 62)                       → lateral real, no trend
  ✅ CI > 50                                             → régimen lateral

BB_DUAL SHORT VETADO cuando:
  ❌ BTC RSI 1h en oversoldPlateau (BTC rebotando de piso) → alts suben con BTC
  ❌ ADX > 25                                             → hay trend activo
  ❌ RSI 1h del símbolo en 40-60 (zona media del lateral) → sin sobreextensión

ThesisWatcher — cierre anticipado cuando:
  RSI 15m hace nuevo HIGH después de entrada SHORT → momentum no se agotó → breakTick += 2
  ADX sube de <20 a >28 mientras posición abierta → el lateral terminó → breakTick += 2
```

---

*Documento creado: 2026-06-03*  
*Referencia: `docs/arquitectura/colibri/indicadores/adx.md`*  
*Referencia: `docs/arquitectura/colibri/indicadores/choppiness-index.md`*  
*Backtest relevante: `regime-transition-analyzer.cjs` (H3 rechazada, floor shift accuracy 41.7%)*
