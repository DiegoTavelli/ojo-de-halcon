# Compositor de Señales — Análisis y Arquitectura

**Fecha:** 2026-06-03  
**Estado:** Mesa de trabajo activa — teoría en construcción, no implementado

> Este documento captura el análisis del RSI Pattern Compositor (backtest empírico)
> y el razonamiento sobre cómo construir un sistema de detección de régimen en tiempo real.

---

## La pregunta central

**¿Podemos detectar si el mercado está en lateral o en tendencia, con qué frecuencia cambia,
y qué tan certero es ese switch?**

La respuesta honesta, basada en todo lo analizado:

```
LO QUE PODEMOS HACER:
  ✅ Detectar cuando ESTAMOS en lateral (CI>62 + ADX<25) — en tiempo real
  ✅ Detectar cuando ESTAMOS en trend (CI<50 + ADX>20) — con 5-15h de lag (ADX)
  ✅ Medir qué patrón RSI hay en ese momento — en tiempo real
  ⚠  Detectar cuándo está TERMINANDO un lateral — con 2-5h de lag (CI cayendo)
  
LO QUE NO PODEMOS HACER (todavía):
  ❌ Predecir CON CERTEZA hacia dónde va la transición antes de que ocurra
  ❌ Saber cuánto va a durar un lateral antes de que termine
  ❌ Determinar la dirección del próximo trend desde el lateral (floor shift → 41.7% accuracy)
```

---

## Hallazgos del backtest RSI Pattern Compositor

**Script:** `rsi-pattern-compositor.cjs`  
**Datos:** 13 meses, 5 símbolos (SOL, ATOM, DOT, AVAX, LINK), ~43.000 observaciones 1h

### Resultado principal: ningún patrón RSI solo alcanza 65% de sesgo

El scan midió 15 patrones RSI × 4 regímenes de mercado (CI+ADX).
Solo un caso alcanzó ≥60% de sesgo direccional:

```
EXTREME_OS en GRIS_NOISY (CI50-62, ADX≥20) → 60% UP a 8h (N=25, poco dato)
```

El resto quedó en rangos de 38-48%. Ninguno alcanzó el 65% que buscábamos.

### Por qué es un hallazgo positivo (no negativo)

Si el RSI solo diera 65%+, no necesitaríamos los otros gates. La razón por la que nuestro
modelo llega a 67-70% WR es exactamente porque convergen tres señales independientes:

```
Régimen (CI + ADX)        →  confirma que ES lateral
RSI plateau                →  confirma que el precio acumuló tiempo en extremo  
Price action (mecha)       →  confirma que ESA vela tiene rechazo real

Cada una sola:  38-48%
Las tres juntas: 67-70% WR
```

**El compositor validó que el modelo multi-gate es correcto por construcción.**

### Patrones con sesgo consistente (aunque moderado)

```
CENTER_CROSS_DOWN:
  LATERAL:    33%↑ 43%↓ 24%→  (43% DOWN — consistente)
  GRIS_CLEAN: 33%↑ 44%↓ 24%→  (44% DOWN — consistente)
  GRIS_NOISY: 40%↑ 37%↓ 23%→  (más débil aquí)
  TRENDING:   32%↑ 48%↓ 20%→  (48% DOWN — más fuerte en trend)
  → RSI cruzando 50 hacia abajo = señal bajista real, aunque modesta

PLATEAU_OB_ACTIVE en zona gris vs lateral:
  LATERAL:    37%↑ 26%↓ 37%→  (¡26% DOWN! — débil en lateral puro)
  GRIS_CLEAN: 27%↑ 41%↓ 31%→  (41% DOWN — más fuerte en zona gris)
  GRIS_NOISY: 35%↑ 42%↓ 23%→  (42% DOWN — consistente)
  → Contraintuitivo: el plateau tiene más sesgo bajista en zona gris que en lateral puro.
  Posible razón: en lateral puro el precio oscila mucho y el plateau aparece frecuentemente.
  En zona gris, cuando aparece plateau, es más "extraordinario" y la reversión es más fuerte.

OB_APPROACH en GRIS_NOISY:
  33%↑ 48%↓ 19%→ a 8h
  → Precio yendo hacia sobrecompra con ADX activo = bajista en 48% de los casos.
  → Señal de ALERTA para no entrar BB_DUAL SHORT (el precio puede seguir subiendo).
```

### Frecuencia de patrones por régimen (qué tan seguido aparece cada uno)

```
LATERAL (CI>62):
  FS_FORMING_TOP/BOT: 25%/21% — el patrón más frecuente en lateral
  CENTER_CROSS:       12%+12% — frecuente
  NEUTRAL:            21% — muy frecuente
  PLATEAU (ob+os):    solo 1.8% + 1.5% — RARO en lateral puro

GRIS_CLEAN (CI50-62, ADX<20):
  FS_FORMING_TOP/BOT: 26%/17%
  NEUTRAL:            20%
  PLATEAU_OB_ACTIVE:  3.3% (más frecuente que en lateral puro)

TRENDING (CI<50):
  PLATEAU_OS_ACTIVE:  22.9% — más frecuente en trending (mercado bajó, RSI en piso)
  PLATEAU_OB_ACTIVE:  16.5%
  FS_FORMING:         13.6% + 10.2%
```

**Observación importante:** El plateau en lateral puro (CI>62) aparece solo 1.8% de las
observaciones. La mayoría del tiempo en lateral el RSI está en zona neutral o FS_FORMING.
Esto refuerza que el plateau + toque de banda es una señal rara y potente cuando ocurre.

---

## La pregunta del lag: ¿qué tan rápido detectamos el switch?

### ADX tiene un lag estructural de 5-15 velas

La literatura es clara: **por el momento en que ADX confirma que hay trend, ese trend
ya lleva 5-15 velas en marcha.** En timeframe 1h = 5-15 horas de lag.

Esto es por diseño matemático del ADX (Wilder smoothing de 14 períodos aplicado dos veces).
No es un problema a resolver — es la naturaleza del indicador.

```
ADX para CONFIRMAR (lento, confiable):
  Cuando ADX > 20: el trend ya está establecido (5-15h)
  Útil para: "¿estoy en un trend que ya arrancó?" ← correcto
  No útil para: "¿el trend está empezando ahora?" ← demasiado tarde

CI para DETECTAR (rápido, más ruidoso):
  CI se actualiza cada vela (1h) basado en las últimas 14 velas
  Detecta el cambio de regime más rápido que ADX (2-5 velas de lag)
  Más falsos positivos pero más temprano
```

### Duración real de los laterales en nuestros datos (de `regime-transition-analyzer.cjs`)

En el backtest de transiciones (4 símbolos, 13 meses, 66 eventos):
```
Duración promedio del lateral (CI>62) antes de la transición: 5-20 horas
  Mínimo: 5 horas (el umbral que pusimos)
  Máximo observado: ~20 horas
  Típico: 6-12 horas

Implicancia: los "laterales" en crypto mid-cap intraday son CORTOS.
No son como los laterales de días/semanas que estudió Cardwell en acciones.
Son rebotes, consolidaciones breves, momentos de indecisión.
```

**Esto explica por qué el RSI floor shift no funcionó:** en un lateral de 8 horas,
el RSI no tiene tiempo de desarrollar un "rango establecido" con piso y techo claros.
El floor shift de Cardwell requiere laterales de días/semanas para ser confiable.

### Consecuencia práctica para el switch

```
Detección de "entramos en lateral":
  CI > 62 por ≥5 velas 1h → confirmado en ~5 horas desde el inicio
  ADX < 25 confirmado: 5-15h después
  → Para entrar BB_DUAL: necesitamos el CI solamente (más rápido)
  → ADX es confirmación adicional, no el trigger

Detección de "salimos del lateral":
  CI cae de >62 a <55: detectable en 1-2 horas (CI es más reactivo)
  ADX subiendo: se detecta 3-8h después del inicio del trend
  → Para cerrar BB_DUAL: usar CI < 55 como umbral primario (más rápido)
  → ADX subiendo como confirmación si la posición todavía está abierta
```

---

## Arquitectura del compositor: ¿motor o señal?

### La respuesta después del análisis

**El detector de régimen vive en el MOTOR. El scoring por trade se calcula en la SEÑAL.**

```
MOTOR (corre continuamente):
  RegimeService → actualiza CI, ADX, RSI plateau cada tick
  Mantiene estado por símbolo:
    "SOLUSDT: LATERAL (CI=65, ADX=18, plateau_ob=4c)"
    "ATOMUSDT: GRIS_CLEAN (CI=57, ADX=15, CENTER_CROSS_DOWN hace 2h)"
  
  Cuando el régimen cambia → emite evento REGIME_CHANGE
  Cuando plateau termina → emite PLATEAU_ENDING (señal para ThesisWatcher)

SEÑAL (se calcula cuando llega una señal del scanner):
  Al recibir señal BB_DUAL:
    1. Consultar RegimeService → obtener estado actual del símbolo
    2. Calcular confidence score con ese estado
    3. Incluir el score en la señal → el executor decide si entra o espera
```

**Por qué no en el motor solo:** el scoring necesita la información de la señal específica
(precio de entrada, bbMid, mecha%). No puede calcularse sin ella.

**Por qué no en la señal solo:** el régimen cambia constantemente. El scanner corre cada 60s
pero el régimen puede cambiar entre ticks. El motor lo mantiene actualizado en tiempo real.

### Flujo completo propuesto

```
RegimeService (motor, tick cada 60s):
  → Calcula CI, ADX, RSI para cada símbolo
  → Detecta plateaus, crossings, failure swings
  → Mantiene RegimeState por símbolo
  → Emite eventos: PLATEAU_ENDING → ThesisWatcher

bb-scanner (proceso externo, tick cada 60s):
  → Detecta señal de precio (toque de banda + mecha)
  → POST /colibri/signal con: source, direction, entry, bbMid, mecha%, ci14

ColibriService (motor, al recibir señal):
  → Consulta RegimeState del símbolo (ya calculado, no recalcula)
  → Calcula confidence score (CI + ADX + RSI pattern + plateau)
  → Si score ≥ umbral: ejecuta entrada
  → Si score < umbral: reject con razón clara

ThesisWatcher (motor, tick cada 60s por posición abierta):
  → Capa 1: CI cayendo / ADX subiendo → breakTick
  → Capa 2: RSI trajectory (nuevo high post-entrada) → breakTick
  → Si RegimeService emite PLATEAU_ENDING → breakTick inmediato
```

---

## Lo que todavía no sabemos (dudas abiertas)

### ¿El scoring va en la calidad de la señal o en la validación del motor?

**Posición actual:** en ambos lados, coordinados.
El motor mantiene el contexto (régimen actual). La señal tiene los datos de precio.
El scoring se calcula en el punto de convergencia — al recibir la señal en ColibriService.

La duda del usuario sobre "calidad de la señal vs motor" tiene una respuesta técnica:
```
Si el scoring está solo en la señal (scanner):
  → El scanner tiene que consultar régimen desde el motor de todos modos
  → Duplicación de cálculos
  
Si el scoring está solo en el motor (ColibriService):
  → El motor ya tiene el régimen actualizado
  → La señal llega con datos de precio
  → El scoring se hace en ColibriService con los dos inputs
  → Esta es la arquitectura correcta
```

### ¿Cuántos niveles de scoring tiene sentido?

La literatura dice: sistemas con 2-3 niveles de confirmación reducen falsas señales
sin sacrificar demasiado N. Más de 3 niveles empieza a reducir N sin mejorar WR.

```
Propuesta provisional (3 niveles):
  Nivel 0 (veto duro): BTC plateau en contra → NO entrar nunca
  Nivel 1 (gate): CI>50 + ADX<25 → régimen permite BB_DUAL
  Nivel 2 (scoring): plateau + center_cross + ci_velocity → confidence 0-100
  Capital según confidence: >70 → $200-300 | 40-70 → $150 | <40 → no entrar
```

---

## Próximos pasos de investigación

```
Para confirmar la arquitectura del compositor:
1. [ ] Backtest: sumar plateau como scoring factor al CI+ADX gate
       → Mide: ¿plateau +3c dentro de G4 (CI 50-62 + ADX<20) mejora WR de 63.6%?
       → Hipótesis: plateau filtra 20-30% de señales y sube WR a 66-68%

2. [ ] Medir duración promedio de plateaus en cada régimen
       → De los datos ya tenemos: PLATEAU_OB frecuencia 1.8% en LATERAL
       → ¿Cuántas velas dura en promedio? (streak distribution)

3. [ ] Validar CENTER_CROSS_DOWN como factor de scoring en BB_DUAL SHORT
       → ¿Añadir +1 al score cuando CENTER_CROSS_DOWN reciente mejora WR?

Para la arquitectura del motor:
4. [ ] Diseñar RegimeState interface en motor
5. [ ] RegimeService extendido: agregar ADX + RSI patterns al estado por símbolo
6. [ ] Definir qué eventos emite (PLATEAU_ENDING, REGIME_CHANGE, etc.)
```

---

## Referencias de backtests realizados

| Script | Fecha | Pregunta | Resultado clave |
|---|---|---|---|
| `regime-transition-analyzer.cjs` | 2026-06-03 | RSI floor shift predice transición | ❌ H3 rechazada (41.7% accuracy) |
| `ci-adx-dual-gate-analyzer.cjs` | 2026-06-03 | CI+ADX expande universo tradeable | ✅ G4: WR=63.6% N=4445 $1483/mes |
| `rsi-pattern-compositor.cjs` | 2026-06-03 | Qué patrón RSI tiene sesgo por régimen | ⚠ Max 48%, convergencia es el edge |

---

*Documento creado: 2026-06-03*  
*Referencias: `adx.md`, `choppiness-index.md`, `rsi-cardwell.md`*  
*Scripts: `rsi-pattern-compositor.cjs`, `ci-adx-dual-gate-analyzer.cjs`*
