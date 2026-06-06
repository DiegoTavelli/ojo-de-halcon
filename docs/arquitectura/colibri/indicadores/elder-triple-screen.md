# Elder Triple Screen + Impulse System — Fundamento de la Matriz

**Autor original:** Dr. Alexander Elder (1986 — "Trading For A Living")  
**Impulse System:** Elder (2002 — "Come Into My Trading Room")  
**Relevancia:** Marco teórico completo de nuestra Matriz Multi-Timeframe

> Este sistema fue publicado por primera vez en 1986.
> Lo que estamos construyendo es su versión moderna, cripto-específica,
> con dos estrategias que se activan según el régimen en vez de una sola.

---

## La metáfora del océano (Tide, Wave, Ripple)

Elder usó esta metáfora para explicar por qué los timeframes tienen roles distintos:

```
TIDE (Marea) — timeframe × 5 del base:
  La fuerza macro que domina todo. Cuando la marea sube, todos los barcos suben.
  Un trader que va contra la marea pierde energía aunque el análisis local sea correcto.
  → En nuestro sistema: MACD 4h + EMA 4h por símbolo

WAVE (Ola) — timeframe base:
  Las olas se mueven sobre la marea. Pueden ir en contra momentáneamente,
  pero la marea siempre termina imponiéndose.
  → En nuestro sistema: CI 1h + ADX 1h + RSI 1h

RIPPLE (Rizo) — timeframe / 5:
  El movimiento pequeño que usamos para entrar con precisión.
  Solo válido si la ola va en dirección de la marea.
  → En nuestro sistema: BB 15m + mecha + RSI 15m slope
```

**La regla central de Elder:**
> "Trade in the direction of the tide. Use the wave to time your entries."

Nunca operar contra la marea. Nunca entrar sin confirmar la ola.

---

## Triple Screen — mecánica exacta

### Pantalla 1 — La Marea (Screen 1)

**Instrumento:** MACD Histogram en el timeframe mayor

```
MACD Histogram = MACD Line - Signal Line
                = (EMA12 - EMA26) - EMA9(MACD Line)

Si Histogram[hoy] > Histogram[ayer]:  → MAREA ALCISTA (bulls gaining power)
Si Histogram[hoy] < Histogram[ayer]:  → MAREA BAJISTA (bears gaining power)

No importa si el histograma está en positivo o negativo — lo que importa es
la PENDIENTE (slope). Un histograma negativo pero subiendo = bulls recuperando.
```

**Decisión de Screen 1:**
- Subiendo → buscar LONGS en Screen 2 (no abrir SHORTs)
- Bajando → buscar SHORTs en Screen 2 (no abrir LONGs)
- Plano → esperar señal clara

### Pantalla 2 — La Ola (Screen 2)

**Instrumento:** Oscilador en el timeframe intermedio

Elder usó varias opciones: Stochastic, RSI, Force Index, Williams %R.
La idea: detectar CORRECCIONES dentro de la tendencia macro.

```
Si Screen 1 dice ALCISTA (histograma subiendo):
  Esperar en Screen 2 que el oscilador caiga a zona oversold (30-35 en RSI)
  Eso indica: el precio está en corrección dentro del uptrend
  → El pullback terminará y el trend se reanudará → oportunidad LONG

Si Screen 1 dice BAJISTA:
  Esperar en Screen 2 que el oscilador suba a zona overbought (65-70 en RSI)
  → Rebote dentro del downtrend terminando → oportunidad SHORT
```

**La lógica:** ir en dirección de la marea, entrar cuando la ola va momentáneamente
en contra (corrección). Es comprar el dip dentro del uptrend.

### Pantalla 3 — El Rizo (Screen 3)

**Instrumento:** Precio directo en el timeframe menor

```
Screen 1 alcista + Screen 2 en oversold (corrección):
  Poner BUY STOP ligeramente por encima del high de la vela actual
  Cuando se rompa ese high → precio retomó el uptrend → ENTRADA

  Si la vela siguiente no activa la orden → mover el stop al nuevo high
  Seguir hasta que se active o Screen 2 deje de estar en oversold

Screen 1 bajista + Screen 2 en overbought:
  Poner SELL STOP por debajo del low actual → entrada en continuación del downtrend
```

---

## El Impulse System — la evolución clave (2002)

Elder mejoró su sistema con un mecanismo de "estado del candle" que combina
dos indicadores en una sola señal visual:

### Cómo funciona

```
IMPULSE STATE de cada vela:
  Requiere: EMA(13) slope + MACD-Histogram slope

  GREEN (impulso alcista):
    EMA(13)[hoy] > EMA(13)[ayer]    (precio sobre media subiendo)
    AND
    MACD-Hist[hoy] > MACD-Hist[ayer] (momentum acelerando al alza)
    → AMBAS fuerzas alcistas: bulls en control de tendencia Y momentum

  RED (impulso bajista):
    EMA(13)[hoy] < EMA(13)[ayer]
    AND
    MACD-Hist[hoy] < MACD-Hist[ayer]
    → AMBAS fuerzas bajistas: bears en control

  BLUE/NEUTRAL:
    Las dos señales no coinciden (una alcista, otra bajista)
    → Mercado indeciso / transición / lateral
```

### Regla de trading con Impulse

```
Screen 1 GREEN (Tide alcista):
  → Solo abrir LONGs cuando Screen 2 confirma
  → SHORTs PROHIBIDOS mientras Screen 1 sea GREEN

Screen 1 RED (Tide bajista):
  → Solo abrir SHORTs cuando Screen 2 confirma
  → LONGs PROHIBIDOS mientras Screen 1 sea RED

Screen 1 BLUE (Neutral):
  → Ambas direcciones permitidas con confirmación completa
  → Señal menos potente, reducir tamaño
```

**El Impulse System en Screen 2 (ola):**
Si Screen 2 (1h) está en BLUE/NEUTRAL mientras Screen 1 (4h) es GREEN:
→ La marea empuja pero la ola está detenida → es el momento de buscar entrada
→ Cuando Screen 2 también se vuelve GREEN → confirmación completa

---

## Cómo nuestro sistema mapea al Elder Triple Screen

### El mapeo exacto

```
ELDER ORIGINAL → NUESTRO SISTEMA

TIDE (Screen 1, macro):
  MACD histogram slope en TF mayor
  → Nuestro equivalente: MACD 4h + EMA 4h por símbolo
  → Output: BULL / BEAR / NEUTRAL (Impulse state)
  → Diferencia: Elder lo hacía en weekly, nosotros en 4h (mercado 24/7)

WAVE (Screen 2, régimen):
  Oscilador buscando correcciones/pullbacks
  → Nuestro equivalente: CI14 + ADX14 + RSI1h plateau
  → ⭐ DIFERENCIA CLAVE: Elder detecta timing dentro del trend.
     Nosotros detectamos QUÉ ESTRATEGIA activar.
     Eso es más poderoso — tenemos dos estrategias, no una.

RIPPLE (Screen 3, entrada):
  Price action: high/low breaks para entrada
  → Nuestro equivalente: BB touch + mecha ≥40% + RSI 15m slope
  → Diferencia: usamos rejeción de banda (mean reversion) o FS break (trend)
    dependiendo de qué estrategia activó Screen 2
```

### Nuestra innovación sobre Elder

**Elder diseñó Triple Screen para trend-following únicamente.**
Screen 2 detectaba pullbacks DENTRO del trend para entrar en dirección de la marea.
Una sola estrategia, una sola dirección.

**Nosotros lo extendemos con dos estrategias que se activan por régimen:**

```
Cuando Screen 2 (CI+ADX) dice LATERAL (CI>62, ADX<20):
  → Activar BB_DUAL (mean reversion)
  → Screen 2 no está buscando pullback en un trend
  → Está confirmando que NO HAY trend → reversión a la media es válida
  → Screen 3 busca: BB touch + plateau RSI (no un trend entry)

Cuando Screen 2 (CI+ADX) dice TRENDING (CI<50):
  → Activar T1/ET (trend following como Elder)
  → Screen 2 detecta corrección dentro del trend
  → Screen 3 busca: failure swing o squeeze break
```

**El Screen 1 (Tide) orienta la dirección dentro de cada estrategia:**
```
TIDE BULL + LATERAL → BB_DUAL prefiere LONG sobre SHORT
                      (el macro pull es alcista, corrección será breve)

TIDE BEAR + LATERAL → BB_DUAL prefiere SHORT
                      (macro empuja abajo, techo del lateral se bate)

TIDE NEUTRAL + LATERAL → BB_DUAL ambas direcciones (puro mean reversion)
```

---

## La Tabla completa del sistema integrado

```
┌─────────────────┬──────────────────┬────────────────────────────────────────┐
│ Screen 1 (4h)   │ Screen 2 (1h)    │ Acción y estrategia                    │
│ Impulse State   │ Regime (CI+ADX)  │                                        │
├─────────────────┼──────────────────┼────────────────────────────────────────┤
│ GREEN (BULL)    │ LATERAL          │ BB_DUAL LONG preferido                 │
│                 │ (CI>62, ADX<20)  │ SHORT solo con plateau ≥6c             │
├─────────────────┼──────────────────┼────────────────────────────────────────┤
│ GREEN (BULL)    │ GRIS CLEAN       │ T1/ET LONG cuando Screen 3 confirma    │
│                 │ (CI50-62,ADX<20) │ BB_DUAL LONG como secundario           │
├─────────────────┼──────────────────┼────────────────────────────────────────┤
│ GREEN (BULL)    │ TRENDING         │ T1/ET LONG (marea + trend = ideal)     │
│                 │ (CI<50)          │ SHORTs VETADOS                         │
├─────────────────┼──────────────────┼────────────────────────────────────────┤
│ RED (BEAR)      │ LATERAL          │ BB_DUAL SHORT preferido                │
│                 │ (CI>62, ADX<20)  │ LONG solo con plateau OS ≥6c           │
├─────────────────┼──────────────────┼────────────────────────────────────────┤
│ RED (BEAR)      │ TRENDING         │ T1/ET SHORT (marea + trend = ideal)    │
│                 │ (CI<50)          │ LONGs VETADOS                          │
├─────────────────┼──────────────────┼────────────────────────────────────────┤
│ NEUTRAL (BLUE)  │ LATERAL          │ BB_DUAL ambas direcciones (puro)       │
│                 │ (CI>62, ADX<20)  │ WR backtest: ~67-70%                  │
├─────────────────┼──────────────────┼────────────────────────────────────────┤
│ NEUTRAL (BLUE)  │ GRIS CLEAN       │ Hermandad BB_DUAL+T1ET (reducido)      │
│                 │ (CI50-62,ADX<20) │ WR backtest: ~63-65%                  │
├─────────────────┼──────────────────┼────────────────────────────────────────┤
│ NEUTRAL (BLUE)  │ TRENDING         │ T1/ET (esperar screen 3 claro)         │
├─────────────────┼──────────────────┼────────────────────────────────────────┤
│ CUALQUIERA      │ SQUEEZE          │ ESPERAR — no operar ninguna estrategia │
│                 │ (sqzOn=true)     │ Preparar ET cuando squeeze rompa       │
└─────────────────┴──────────────────┴────────────────────────────────────────┘
```

---

## Screen 3 diferenciado por estrategia

A diferencia de Elder que tenía un solo tipo de Screen 3, nosotros tenemos dos:

### Screen 3-A — Entrada BB_DUAL (Mean Reversion)

```
Condición previa: Screen 1 + Screen 2 aprueban BB_DUAL

Señal de precio:
  ✅ Precio toca bbUpper (SHORT) o bbLower (LONG) en 15m
  ✅ Mecha ≥ 40% en dirección correcta (rechazo intra-vela)
  ✅ RSI 15m: plateau activo O slope confirmatorio

Gate adicional en zona gris (Screen 2 = GRIS_CLEAN):
  ✅ RSI 15m slope < 0 para SHORT (ya empezó la corrección)
  ✅ RSI 15m slope > 0 para LONG

Veto de Screen 3:
  ❌ BTC Tide (Screen 1 de BTC) en contra → VETO absoluto
  ❌ RSI 1h nuevo high después del plateau → ya no es reversión, es momentum
```

### Screen 3-B — Entrada T1/ET (Trend Following)

```
Condición previa: Screen 1 dice dirección + Screen 2 dice CI<50

T1 (Failure Swing en Screen 3):
  ✅ RSI 15m: M1 detectado + M2 < M1 + break del pullback
  ✅ squeeze terminó (sqzOn → false) hace ≤ 3 velas
  ✅ Precio en pullback (no en extensión)

ET (Emerging Trend en Screen 3):
  ✅ RSI 15m rompe zona neutral (cruza 60 para LONG, 40 para SHORT)
  ✅ Primera vela de la ruptura → entrada rápida con stop tight
```

---

## La diferencia que nos hace mejores que Elder original

| Aspecto | Elder 1986 | Nuestro sistema |
|---|---|---|
| Estrategias | 1 (trend following) | 2 (mean reversion + trend) |
| Selección de estrategia | N/A (siempre trend) | Screen 2 elige la estrategia |
| Mercado objetivo | Stocks semanales | Crypto mid-cap 24/7 |
| Filtro de régimen | Solo dirección | CI + ADX + RSI (3 dimensiones) |
| Screen 2 detector | Oscillator timing | Regime type selector |
| Tamaño de posición | Fijo | Adaptativo por confidence score |
| Post-entrada | Manual | ThesisWatcher automatizado |

**La innovación central:** convertir Screen 2 de "detector de timing" a "selector de estrategia".
Eso transforma el sistema de one-size-fits-all a adaptativo por régimen.

---

## Por qué el 86 importa más allá del año

Elder publicó el Triple Screen en 1986 como respuesta a un problema que él mismo documentó:

> "Most traders lose because they use a single indicator or a single timeframe.
> The market will always find a way to fool a single-dimensional view."

38 años después, con crypto 24/7 y datos en tiempo real, el problema sigue siendo el mismo.
La solución también: múltiples filtros, múltiples timeframes, roles distintos por capa.

Lo que cambia es que ahora podemos:
- Calcular todo automáticamente cada 60 segundos
- Tener dos estrategias que coexisten en vez de una
- Usar CI (que Elder no tenía — es posterior a su libro) para regime detection
- Adaptar el capital al confidence score en tiempo real

---

## Siguiente validación empírica

```
Antes de implementar Screen 1 (MACD 4h por símbolo):
  → Backtest: ¿agregar Screen 1 (MACD 4h slope) mejora WR de BB_DUAL en G4?
  → Hipótesis: en G4 (CI50-62+ADX<20), las señales ALINEADAS con MACD 4h
    tienen WR ≥ 68% vs señales CONTRARIAS al MACD 4h con WR ≤ 58%

Si se confirma:
  → Screen 1 se convierte en filtro de dirección para BB_DUAL en zona gris
  → Expande universe (más señales totales) con WR mejorado por alineación macro
```

---

*Documento creado: 2026-06-03*  
*Fuentes: Elder "Trading For A Living" (1986), "Come Into My Trading Room" (2002)*  
*Backtest base: `ci-adx-dual-gate-analyzer.cjs`, `rsi-pattern-compositor.cjs`*  
*Referencia: `matriz-multi-timeframe.md`, `adx.md`, `rsi-cardwell.md`*
