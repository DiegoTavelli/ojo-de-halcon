# Capa 1 — Macro MACD 4h (Screen 1 / Tide)

**Fecha:** 2026-06-03  
**Estado:** Validado empíricamente — pendiente implementación en motor

---

## Qué es y por qué importa

La Capa 1 es el contexto macro por símbolo: ¿hay una fuerza direccional dominante
en las últimas 16-24 horas? No se trata de predecir — se trata de saber en qué
dirección "empuja el río" antes de entrar.

**Validación empírica (triple-screen-compositor.cjs):**
Sin Capa 1: sesgo máximo de RSI patterns = 48%
Con Capa 1 alineada: señales de 65-100%

El mismo patrón RSI tiene resultado OPUESTO según la Capa 1:
```
CC_UP en LATERAL:
  Capa1 BULL → precio UP 63%   (la marea amplifica el patrón)
  Capa1 BEAR → precio DOWN 72% (la marea invierte el patrón)
```

---

## Cálculo — Elder Impulse System

```
Insumos: klines 4h del símbolo (no BTC — por símbolo propio)

EMA13 slope:     ema13[i] > ema13[i-1]  → alcista
MACD Histogram:  hist[i]  > hist[i-1]   → momentum alcista

Estado Impulse:
  BULL:    EMA13 subiendo AND hist subiendo    (bulls controlan trend Y momentum)
  BEAR:    EMA13 bajando  AND hist bajando     (bears controlan ambos)
  NEUTRAL: señales mixtas                      (transición / lateral macro)
```

**Por qué EMA13 + MACD juntos:**
- EMA13 solo: puede subir en zigzag (noise)
- MACD solo: puede subir en tendencia bajista (rebote)
- Juntos: cuando ambos están de acuerdo, el movimiento tiene TANTO tendencia como momentum

---

## Señales más potentes validadas por datos

### Señales de máxima confianza (≥ 80%, N ≥ 20):

```
BULL + GRIS_NOISY + PLATEAU_OS    → LONG  100.0%  N=20   BB_DUAL LONG
BEAR + TRENDING   + PLATEAU_OB    → SHORT  97.7%  N=44   T1/ET SHORT
BULL + TRENDING   + PLATEAU_OS    → LONG   94.6%  N=37   T1/ET LONG
BEAR + GRIS_NOISY + PLATEAU_OB    → SHORT  92.0%  N=25   BB_DUAL SHORT
BULL + GRIS_NOISY + CC_DOWN       → LONG   83.3%  N=54   ET/T1 LONG
BEAR + TRENDING   + PLATEAU_OB    → SHORT  84.1%  N=44   (8h)
BULL + TRENDING   + PLATEAU_OS    → LONG   81.1%  N=37   (8h)
```

### Señales de alta confianza con N grande (estadísticamente sólidas):

```
BEAR + LATERAL    + FS_TOP_FORM   → SHORT  65.7%  N=134  ← más trades
BULL + LATERAL    + FS_BOT_FORM   → LONG   72.8%  N=103
BULL + GRIS_CLEAN + CC_DOWN       → LONG   65.5%  N=116
BEAR + TRENDING   + CC_DOWN       → SHORT  62.0%  N=221  ← mayor N
BEAR + GRIS_CLEAN + CC_UP         → SHORT  76.4%  N=89   ← CC invertido
```

---

## La regla de oro que emerge

**Screen 1 determina la dirección válida. Screen 2 determina la estrategia.**

```
Screen 1 BULL:
  → Solo LONGs de alta confianza
  → SHORTs solo si plateau OB es muy fuerte (≥6c) y CI > 62 (lateral puro)
  → CC_DOWN en cualquier régimen = LONG probable

Screen 1 BEAR:
  → Solo SHORTs de alta confianza
  → LONGs solo si plateau OS es muy fuerte y lateral puro
  → CC_UP en cualquier régimen = SHORT probable (¡inverso al patrón RSI!)

Screen 1 NEUTRAL:
  → Ambas direcciones permitidas
  → Sesgo basado solo en Screen 2 + RSI (~48-67%)
  → Capital reducido vs casos alineados
```

---

## La pregunta de los targets: ¿1% o más?

*Esta pregunta requiere el test de distribución de movimientos — ver `move-distribution-analyzer.cjs`*

Intuición previa a los datos:
- Con Screen 1 NEUTRAL: 1% TP es correcto (no sabemos hasta dónde va)
- Con Screen 1 BEAR + PLATEAU_OB (97.7%): el movimiento probablemente es mayor que 1%
  ¿Pero cuánto mayor? ¿Vale la pena arriesgar el 1% seguro por un 3% posible?

El test de distribución medirá:
- Cuando BEAR+TRENDING+PLATEAU_OB dispara, ¿qué % de veces llega a 2%, 3%, 5%?
- ¿Cuánto tiempo tarda en llegar? (¿es 4h o es 24h+?)
- ¿Cuál es el max adverse excursion (MAE) antes de llegar al target?
  Si el MAE promedio es 1.5% antes de llegar al 3%, un SL de 1% nos sacaría siempre.

---

## Pendiente de implementación

```
Motor (SqueezeService o nuevo MacroContextService):
  → Calcular MACD 4h Impulse por símbolo cada tick
  → Exponer en RegimeMatrixState por símbolo

ColibriService (scoring):
  Screen 1 alineado con plateau → confidence += 20
  Screen 1 neutro               → confidence += 0
  Screen 1 contrario al plateau → confidence -= 30

bb-dual-detector.ts:
  → Incluir impulse4h en el payload de señal enviado al motor
  → El motor ya no necesita recalcularlo
```

---

*Documento creado: 2026-06-03*  
*Validado por: `triple-screen-compositor.cjs`*  
*Test pendiente: `move-distribution-analyzer.cjs`*
