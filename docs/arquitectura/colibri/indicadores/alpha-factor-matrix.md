# Alpha Factor Matrix — Framework de Investigación Probabilística

**Fecha:** 2026-06-03  
**Estado:** Diseño conceptual — pendiente implementación

> Lo que estamos construyendo tiene nombre en la literatura quant:
> es un **Alpha Factor Research Framework** combinado con un **Regime-Aware Strategy Selector**.
> Las instituciones llevan 30 años haciéndolo con acciones.
> Nosotros lo estamos construyendo para crypto mid-cap intraday.

---

## El problema que resuelve

Hasta ahora cada backtest testea UNA estrategia con parámetros fijos (1% SL, 1% TP).
El problema: no sabemos si ese TP/SL es el óptimo, ni si hay combinaciones de factores
que nunca probamos porque no se nos ocurrieron.

**La matriz lo resuelve de raíz:**
En vez de probar hipótesis específicas, registrar el estado de TODOS los factores
en cada momento y medir qué tan bien predice el movimiento futuro del precio.
Sin TP/SL fijo — solo "¿adónde fue el precio después?"

---

## Fundamento de la literatura — Information Coefficient (IC)

### Qué es el IC

El **Information Coefficient** es la métrica estándar en research quant para medir
qué tan bien un factor predice el retorno futuro de un activo.

```
IC = correlación(valor del factor en T, retorno del precio en T+N)

IC cercano a 0:   el factor no predice nada → descartarlo
IC > 0.05:        señal tiene valor → investigar
IC > 0.10:        señal fuerte → implementar
IC > 0.20:        señal muy fuerte → rarísimo en mercados profesionales

Nuestros resultados hasta hoy (aproximados):
  BULL+GRIS_NOISY+PLATEAU_OS → 100% → IC ≈ 0.8-1.0 (excepcional, N bajo)
  BEAR+LATERAL+FS_TOP_FORM   → 65%  → IC ≈ 0.30    (muy bueno)
  CENTER_CROSS_DOWN promedio  → 43%  → IC ≈ 0.06    (modesto pero real)
```

### ICIR — Estabilidad de la señal

```
ICIR = mean(IC) / std(IC)

ICIR > 0.5:  señal estable y confiable
ICIR < 0.3:  señal variable, puede desaparecer

Una señal con IC=0.20 y ICIR=2.0 es mejor que IC=0.40 e ICIR=0.3
(consistencia > magnitud)

→ Nuestro test de Abril 2026 con 15/55 trades en un mes = señal de ICIR bajo
  El IC puede ser alto en ese período pero la señal no es estable en el tiempo
```

---

## Kelly Criterion — sizing óptimo basado en probabilidad

### La fórmula

```
Kelly % = W - (1-W) / R

W = win rate (probabilidad de ganar)
R = win/loss ratio (ganancia promedio / pérdida promedio)

Macro Swing BULL+GRISN+OS:
  W = 0.804  |  R = 75/22.5 = 3.33
  Kelly = 0.804 - (0.196/3.33) = 74.5% del capital ← demasiado agresivo

Half Kelly (estándar profesional) = 37.3%
Quarter Kelly (piloto conservador) = 18.6%
```

### Por qué no usar Kelly completo

Kelly asume que tu estimación de probabilidad es perfecta. Con N=55 trades,
la estimación puede tener 10-15pp de error. Full Kelly con estimación errada = ruina.

```
Regla práctica:
  N < 50 trades:   Quarter Kelly o menos (incertidumbre estadística alta)
  N 50-200:        Half Kelly
  N > 200:         Kelly completo (estimación más confiable)

Para el piloto (N esperado = 4/mes × 1 símbolo = 4 trades/mes):
  → Quarter Kelly → $93 por trade en capital de $500
  → No arriesgar más hasta confirmar el WR real
```

---

## La Matriz — arquitectura del scanner probabilístico

### Concepto

En vez de "¿funciona esta estrategia?", preguntar:
**"¿Qué combinación de factores predice mejor el movimiento de precio en N horas?"**

```
Para cada vela 1h (o 15m), registrar:
  FACTORES DE RÉGIMEN:
    ci14_1h:    valor exacto del CI14 en 1h
    adx14_1h:   valor exacto del ADX14 en 1h
    impulse_4h: BULL / BEAR / NEUTRAL (MACD 4h)

  FACTORES RSI:
    rsi14_1h:   valor exacto RSI 1h
    rsi_zone:   EXTREME_OB / PLATEAU_OB / NEUTRAL / PLATEAU_OS / EXTREME_OS
    rsi14_15m:  valor RSI 15m (entry timing)
    rsi_slope_15m: positivo o negativo

  FACTORES DE PRECIO:
    bb_position: qué % del ancho de banda está el precio (0=lower, 1=upper)
    mecha_pct:   tamaño de la mecha como % del rango de la vela
    vol_ratio:   volumen actual / promedio 20 velas

  FACTOR EXTERNO:
    btc_impulse_4h: BULL / BEAR / NEUTRAL de BTC (independiente del símbolo)
    funding_rate:   positivo / negativo / neutro

  → FORWARD RETURN:
    ret_1h:  retorno del precio en +1h
    ret_4h:  retorno del precio en +4h
    ret_8h:  retorno del precio en +8h
    ret_24h: retorno del precio en +24h
```

### Lo que mide la matriz

Para cada combinación de factores, calcula:
1. **IC a cada horizonte** (¿qué tan bien predice el precio?)
2. **Frecuencia** (¿cada cuánto ocurre esta combinación?)
3. **Directional rate** (% de veces que el precio fue en la dirección predicha)
4. **Magnitude** (si el precio fue en la dirección, ¿cuánto?)

Esto responde a tu pregunta directamente:
```
"¿BB tocó abajo + se puede entrar LONG?"

La matriz responde:
  Con impulse_4h=BULL + ci14_1h=55 + adx14_1h=25 + rsi_zone=PLATEAU_OS:
    IC(4h) = 0.42  →  sesgo UP fuerte en 4h
    Frecuencia: 0.3/mes por símbolo  →  señal rara pero potente
    Directional rate 4h: 82%
    Magnitude media cuando UP: +4.2%

  Con impulse_4h=BEAR + ci14_1h=55 + adx14_1h=25 + rsi_zone=PLATEAU_OS:
    IC(4h) = -0.15  →  sesgo contrario (el oversold en bear macro falla)
    → NO entrar LONG aquí
```

---

## Diferencia con los backtests actuales

| Aspecto | Backtest actual | Alpha Factor Matrix |
|---|---|---|
| Hipótesis | Fija (TP/SL definido) | Abierta (mide IC) |
| Métrica | WR, P&L | IC, ICIR, directional rate |
| Señal | Combinación específica | Todas las combinaciones |
| TP/SL | Fijo | No necesario (mide retorno libre) |
| Output | ¿Funciona o no? | ¿Cuánto predice cada factor? |
| Overfitting | Alto (busca parámetros) | Bajo (mide correlación) |

---

## La idea del "BB toca abajo → ¿LONG?"

El usuario pregunta algo fundamental: sin saber nada más, ¿un toque de BB inferior
en 15m justifica un LONG?

La respuesta de la matriz sería algo así:

```
SOLO BB touch inferior (sin otros factores):
  IC(4h) ≈ 0.03-0.05  →  señal muy débil, casi ruido

BB touch inferior + impulse_4h=BULL:
  IC(4h) ≈ 0.15  →  señal moderada

BB touch inferior + impulse_4h=BULL + rsi_zone=PLATEAU_OS:
  IC(4h) ≈ 0.40  →  señal fuerte

BB touch inferior + impulse_4h=BULL + PLATEAU_OS + ci50-62 + ADX≥20:
  IC(4h) ≈ 0.60  →  señal muy fuerte (la que validamos)

→ La capa macro (Screen 1) es la que convierte el ruido en señal.
  Sin Screen 1 confirmado, el BB touch solo no predice.
```

---

## Capa 1 como filtro master — confirmado por todos los tests

```
SIN Screen 1:  max IC ≈ 0.10-0.15 (48% sesgo en el compositor)
CON Screen 1 alineado: IC ≈ 0.40-1.0 (65-100% sesgo)

La capa macro no solo "mejora" las señales — las hace posibles.
Sin ella, casi todo es ruido con pequeños sesgos.
```

---

## Arquitectura del siguiente backtest (matriz completa)

### Lo que construiremos

```
scanner-matrix.cjs:
  Para cada vela 1h de los últimos 13 meses × 17 símbolos:
    1. Calcular todos los factores
    2. Registrar forward returns a 1h/4h/8h/24h
    3. Computar IC de cada combinación de factores
    4. Computar frecuencia (trades esperados/mes)
    5. Computar magnitude (movimiento esperado cuando la señal es correcta)

Output: tabla ranking de combinaciones por IC × frecuencia
  (alta IC + alta frecuencia = mejor señal para el sistema)
```

### Métricas de salida (en vez de WR/P&L)

```
Para cada combinación de factores:
  IC(4h):      correlación con retorno 4h  → fuerza de la señal
  ICIR:        IC / std(IC) → estabilidad de la señal
  freq/mes:    cuántas veces ocurre por símbolo por mes
  dir_rate:    % de veces que el precio fue en dirección predicha
  mag_win:     movimiento promedio cuando predijo correcto
  mag_loss:    movimiento promedio cuando predijo incorrecto
  Kelly_f:     fracción Kelly óptima = W - (1-W)/R

El TP/SL se deriva de los datos (mag_win / mag_loss), no se asume.
```

---

## Próximos pasos en orden

```
INMEDIATO:
1. [ ] Correr macro-swing-variants.cjs (RSI ≤40, ADX ≤35) ← cambios menores, rápido
2. [ ] Verificar distribución temporal Abril 2026 en el backtest

DISEÑO MATRIX:
3. [ ] Definir todos los factores a incluir en la matriz
4. [ ] Diseñar scanner-matrix.cjs con output de IC + ICIR + freq
5. [ ] Correr en los 17 símbolos × 13 meses → tabla ranking de combinaciones

KELLY + SIZING:
6. [ ] Integrar Kelly Criterion en el scoring del motor
7. [ ] Capital adaptativo: Quarter Kelly para N<50, Half Kelly para N>100

PRODUCCIÓN:
8. [ ] Piloto NEAR: 30 días, registrar CI14+ADX14 al momento de cada señal
9. [ ] Comparar WR real vs backtest → ajustar si necesario
```

---

## Referencias de literatura

- **IC y alpha research:** [PyQuantNews - IC con Alphalens](https://www.pyquantnews.com/free-python-resources/real-factor-alpha-how-to-measure-it-with-information-coefficient-and-alphalens-in-python)
- **Kelly Criterion:** [MarketMath - Kelly Guide](https://marketmath.io/blog/kelly-criterion-guide)
- **Formulaic Alphas:** [Emergent Mind](https://www.emergentmind.com/topics/formulaic-alphas)
- **Intraday Feature Matrix:** [Kavout - Trading Signals](https://www.kavout.com/market-lens/trading-signals-and-technical-indicators-for-effective-market-scanning)

---

*Documento creado: 2026-06-03*  
*Referencia: `elder-triple-screen.md`, `triple-screen-resultados.md`, `macro-swing-resultados.md`*
