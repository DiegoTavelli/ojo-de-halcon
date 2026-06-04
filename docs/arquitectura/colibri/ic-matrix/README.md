# IC Matrix — Diccionario y Framework Completo

**Fecha:** 2026-06-03  
**Estado:** Framework validado en SOL (5.7 años) y NEAR (5.4 años)  
**Scripts:** `ic-matrix-sol-lifetime.cjs` | `ic-matrix-near-lifetime.cjs`

---

## ¿Qué es el IC Matrix?

El IC Matrix es un sistema de validación estadística que responde una pregunta simple:

> **"Dado el contexto actual del mercado (macro 4h + régimen 1h + estado del RSI), ¿hacia dónde va el precio en las próximas horas?"**

A diferencia de un sistema de scoring con parámetros fijos (SL/TP predefinidos), el IC Matrix:
- Observa millones de velas históricas **sin asumir ningún TP/SL**
- Mide la **frecuencia real** con la que el precio sube o baja en cada contexto
- Deriva SL y TP **de los datos mismos** (magnitud promedio de movimientos)

---

## Diccionario — Cada concepto explicado

### IC — Information Coefficient

El IC mide cuánto predice un factor la dirección del precio futuro.

```
Fórmula: IC = (porcentaje_de_aciertos - 0.5) × 2

IC =  0.00 → el factor no predice nada (50% arriba, 50% abajo — azar)
IC = +0.20 → el factor predice que el precio sube en el 60% de los casos
IC = +0.40 → el factor predice que el precio sube en el 70% de los casos
IC = +0.60 → predice correctamente en el 80% de los casos
IC = +1.00 → predice correctamente en el 100% de los casos
```

Lo mismo aplica en negativo: IC = -0.40 significa que el precio **baja** en el 70% de los casos.

**¿Por qué medir IC y no simplemente "win rate"?**
El win rate depende de cómo definas "ganar" (¿0.5%? ¿1%? ¿2%?). El IC mide la dirección pura usando un umbral pequeño (0.3%) que filtra ruido pero no impone un objetivo. Es una medida más limpia del edge real.

---

### ICIR — IC Information Ratio

El ICIR mide si el IC es **consistente a lo largo del tiempo** o si fue un accidente de un período específico.

```
Fórmula: ICIR = IC_promedio_mensual / desviación_estándar_mensual

ICIR > 0.5 → señal estable (fue consistente varios meses distintos)
ICIR > 2.0 → señal muy estable — confiable para producción
ICIR > 4.0 → señal extremadamente estable — máxima confianza estadística
ICIR = 0.0 → el IC ocurrió en pocos meses muy específicos
```

**Ejemplo de por qué ICIR importa:**
Una señal con IC=0.80 pero ICIR=0.00 puede ser espectacular en un análisis histórico pero nunca más repetirse. Una señal con IC=0.45 e ICIR=4.52 ocurrió consistentemente todos los meses durante años → esa es la señal de producción.

---

### Horizonte de medición (T+4h, T+8h, T+24h)

Para cada vela 1h observada, el IC Matrix mide el retorno del precio en tres momentos futuros:

```
T+4h  → ¿Qué pasó 4 horas después? (el más relevante — misma sesión)
T+8h  → ¿Qué pasó 8 horas después? (sesión siguiente)
T+24h → ¿Qué pasó 24 horas después? (al día siguiente)
```

El IC(4h) es el principal. Si IC(4h) es fuerte pero IC(24h) se debilita, la señal es de corto plazo (scalp/daytrading). Si el IC se mantiene sólido hasta T+24h, es una señal de swing.

---

### mag_win / mag_loss

El movimiento promedio cuando la señal acierta y cuando falla.

```
mag_win:  promedio de retornos POSITIVOS cuando la señal fue correcta
mag_loss: promedio de retornos NEGATIVOS cuando la señal falló (en absoluto)

Ejemplo SOL BEAR+NEUTRAL:
  mag_win  = 1.61%  → cuando acertó, el precio cayó 1.61% en promedio
  mag_loss = 2.16%  → cuando falló, el precio subió 2.16% en promedio
```

De estos datos se derivan SL y TP:
```
SL sugerido = mag_loss × 1.2   (margen de seguridad del 20%)
TP sugerido = mag_win × 0.8    (tomar beneficio antes del promedio)
```

**¿Por qué multiplicar por 1.2 y 0.8?**
El promedio es solo eso — un promedio. Hay casos extremos. El 1.2 en el SL protege de los movimientos adversos más grandes. El 0.8 en el TP asegura capturar la ganancia antes de que el precio revierta.

---

### Kelly Criterion — Sizing por probabilidad

Una vez que tenemos W (win rate), mag_win y mag_loss, podemos calcular cuánto capital apostar por trade.

```
Fórmula Kelly: K% = W - (1-W) / R
  W = win rate (ej: 0.75)
  R = mag_win / mag_loss (ratio ganancia/pérdida)

Ejemplo SOL BEAR+NEUTRAL:
  W = 0.75, R = 1.61/2.16 = 0.745
  K% = 0.75 - 0.25/0.745 = 0.75 - 0.335 = 0.415 → 41.5% del capital

En producción: usar Quarter Kelly (K/4) o Half Kelly (K/2)
  Quarter Kelly: cuando N<50 trades de validación
  Half Kelly:    cuando N es 50-150 y ICIR>0.5
  Full Kelly:    solo en señales con N>200 e ICIR>4.0 (raro)
```

---

## Los 3 Screens — Cómo se construye el contexto

La matriz organiza los factores en tres capas (Elder Triple Screen adaptado):

### Screen 1 — Macro Tide (4h)

**Indicador:** Elder Impulse System = EMA13(4h) + MACD Histogram(4h)

```
BULL:    EMA13 subiendo AND MACD histograma subiendo → tendencia alcista activa
BEAR:    EMA13 bajando AND MACD histograma bajando  → tendencia bajista activa
NEUTRAL: cualquier otra combinación                 → sin tendencia clara

IC típico en 5+ años:
  BEAR:    IC ≈ -0.35 a -0.40 (señal fuerte, consistente, UNIVERSAL)
  NEUTRAL: IC ≈ -0.17 a -0.20 (sesgo bajista leve)
  BULL:    IC ≈ +0.04 a +0.06 (señal débil — BULL raramente ocurre solo)
```

**Por qué el Screen 1 es el factor más importante:**
El IC del Screen 1 es prácticamente idéntico en SOL y NEAR (validado en 5+ años cada uno). Es una señal **universal** — no depende del símbolo.

---

### Screen 2 — Régimen de Mercado (1h)

**Indicadores:** Choppiness Index 14 (CI14) + ADX14

El CI mide si el mercado está "moviéndose eficientemente" o "rebotando sin rumbo":
```
CI > 62:           LATERAL — mercado choppy, alta entropía
CI 50-62, ADX<20:  GRIS_CLEAN — zona gris, sin trend fuerte
CI 50-62, ADX≥20:  GRIS_NOISY — zona gris con algo de momentum
CI < 50:           TRENDING — el precio se mueve eficientemente
```

**Hallazgo clave del backtesting:**
En un contexto BEAR macro, el CI LATERAL tiene el IC más fuerte (-0.50 a -0.62 en SOL), no el TRENDING. Razón: en BEAR+LATERAL el precio rebota sin poder recuperar terreno y reanuda la caída. En BEAR+TRENDING el precio ya cayó mucho → rebotes más fuertes cuando falla.

---

### Screen 3 — Estado del RSI 1h

**Indicador:** RSI14(1h) con clasificación de zonas

```
NEUTRAL:     RSI entre 40-60 — precio no sobreextendido, tiene recorrido
PLATEAU_OB:  RSI ≥ 3 velas consecutivas en zona [58, 72] — "RSI pegado al techo"
PLATEAU_OS:  RSI ≥ 3 velas consecutivas en zona [28, 42] — "RSI pegado al piso"
OB_APPROACH: RSI entre 60-72 — acercándose a sobrecomprado
OS_APPROACH: RSI entre 28-40 — acercándose a sobrevendido
EXTREME_OB:  RSI > 75 — sobrecomprado extremo
EXTREME_OS:  RSI < 25 — sobrevendido extremo
```

**Cardwell Range Shift (concepto clave):**
En régimen alcista (BULL), el RSI opera entre 40-80. En régimen bajista (BEAR), opera entre 20-60. PLATEAU_OB en un BEAR macro significa que el precio llegó al techo de su rango bajista — señal de SHORT potente.

---

## Tipos de señales que emergen

### Tipo A — Señales continuas (motor de ingresos)

Alta frecuencia, ICIR alto, implementables automáticamente.

```
Señal: BEAR(S1) + NEUTRAL(RSI)
  SOL: IC=-0.501, N=7301, ICIR=4.52, WR=75%↓, SL=2.1%, TP=0.93%
  NEAR: IC=-0.458, N=7299, ICIR=2.09, WR=73%↓, SL=2.6%, TP=1.3%

Frecuencia: ~3.5 disparos/día en régimen BEAR
Capital: $60 SOL / $47 NEAR (Quarter Kelly, mismo riesgo absoluto)
Rol arquitectónico: motor de scalp SHORT continuo
```

### Tipo B — Señales de evento (alto impacto, baja frecuencia)

Aparecen en momentos específicos del ciclo, IC extremo, validación manual.

```
Señal LONG de fondo:
  BULL(S1) + PLATEAU_OS:
    SOL: IC=+1.000, N=49, 100%↑, +mov=5.44%, ICIR=0.00
    NEAR: IC=+1.000, N=56, 100%↑, +mov=4.77%, ICIR=0.00
  → Ocurre ~8-10 veces/año. Solo en fondos de correcciones dentro de bull runs.
  → Nunca falló en 5+ años en ambos símbolos.
  → Capital: Half Kelly ($150), LONG con SL 0.5%, TP 4%+

Señal SHORT de agotamiento:
  BEAR(S1) + PLATEAU_OB:
    SOL: IC=-0.927, N=55, ICIR=5.65, 96%↓
    NEAR: IC=-0.925, N=53, ICIR=4.26, 96%↓
  → Ocurre ~10 veces/año. ICIR alto = fue consistente todos los años.
  → Capital: Half Kelly ($150), SHORT con SL más amplio
```

---

## Hallazgos universales vs símbolo-específicos

Validado en SOL (5.7 años) y NEAR (5.4 años):

```
Señal                    | IC SOL  | IC NEAR | Veredicto
──────────────────────────────────────────────────────────
BEAR (propio S1)         | -0.357  | -0.346  | ✓ UNIVERSAL
NEUTRAL (propio S1)      | -0.182  | -0.170  | ✓ UNIVERSAL
BULL (propio S1)         | +0.037  | +0.055  | ✓ UNIVERSAL
BULL + PLATEAU_OS        | +1.000  | +1.000  | ✓ UNIVERSAL
BEAR + PLATEAU_OB        | -0.927  | -0.925  | ✓ UNIVERSAL
BTC BULL + PLATEAU_OS    | +0.183  | +0.214  | ✓ UNIVERSAL
BTC BEAR + NEUTRAL RSI   | -0.423  | -0.322  | ≠ SOL-específica
```

**Conclusión crítica:** El framework es símbolo-agnóstico. Los IC del Screen 1 son casi idénticos en cualquier altcoin líquida. Lo que cambia entre símbolos es `mag_win` / `mag_loss` — la volatilidad propia. Eso ajusta el sizing, no el edge.

---

## Nueva Arquitectura — IC Matrix como núcleo

### El problema que resuelve

El sistema anterior (BB Dual + scoring + vetos) tenía el problema de que el score era arbitrario. ¿Por qué 7 puntos y no 6? ¿Por qué ese peso a ese factor? El IC Matrix reemplaza el scoring con validación estadística real sobre 5+ años de datos.

### Flujo propuesto

```
┌─────────────────────────────────────────────────────────────────┐
│                    IC MATRIX SCANNER (1h)                       │
│                                                                 │
│  Al cierre de cada vela 1h:                                    │
│  1. Calcular S1 (MACD 4h propio del símbolo)                   │
│  2. Calcular S2 (CI14 + ADX14 → régimen)                       │
│  3. Calcular RSI zone (plateau, neutral, extreme)              │
│  4. Buscar combinación S1+S2+RSI en tabla IC validada           │
│  5. Si IC > umbral → emitir señal con parámetros               │
│                                                                 │
│  OUTPUT: { symbol, direction, sl_pct, tp_pct, capital,         │
│            ic, icir, n, signal_type: A|B }                     │
└───────────────────────────┬─────────────────────────────────────┘
                            │
                            ▼
┌─────────────────────────────────────────────────────────────────┐
│                 ENTRY EXECUTOR (15m)                            │
│                                                                 │
│  Recibe la señal validada. Busca el precio exacto de entrada.  │
│                                                                 │
│  Mecanismo A — BB Dual 15m:                                    │
│    → espera toque de banda + confirmación RSI                   │
│    → entrada en pullback hacia la banda                         │
│                                                                 │
│  Mecanismo B — RSI Pattern Filter (Failure Swing):             │
│    → espera M1 → pullback → M2 < M1 → break                   │
│    → entrada en la ruptura del pullback                         │
│                                                                 │
│  Ambos mecanismos son agnósticos a la dirección:               │
│    → reciben {direction: SHORT} → buscan el pico               │
│    → reciben {direction: LONG}  → buscan el piso               │
│                                                                 │
│  SL y TP ya vienen definidos en la señal — no se recalculan.  │
└───────────────────────────┬─────────────────────────────────────┘
                            │
                            ▼
┌─────────────────────────────────────────────────────────────────┐
│                   ColibriService (Motor)                        │
│                                                                 │
│  Gestión post-entrada: TP Guard, Trailing Stop, cierre.        │
│  Sin cambios respecto al motor actual.                         │
└─────────────────────────────────────────────────────────────────┘
```

### Roles redefinidos

| Componente | Rol anterior | Rol nuevo |
|---|---|---|
| BB Dual scanner | Generador de señal con score | Entry executor — precio exacto |
| RSI Pattern (T1ET) | Generador de señal con score | Entry executor alternativo |
| Scoring (7-12+) | Validación de señal | **Eliminado** — reemplazado por IC Matrix |
| Vetos BTC/funding | Filtro ad-hoc | **Eliminado** — el Screen 1 propio del símbolo captura la macro |
| IC Matrix Scanner | No existía | **Nuevo núcleo** — genera y valida la señal |

### Por qué T1ET (failure swing) sigue siendo valioso

El RSI failure swing en 15m es exactamente el mecanismo para encontrar el techo (SHORT) o el piso (LONG) dentro de una ventana validada por la matriz:

```
Ventana BEAR+GRIS_CLEAN+NEUTRAL activa (S1+S2+RSI validado) →
  15m: precio intenta subir → RSI forma M1 (pico) →
       precio baja levemente → RSI forma M2 < M1 →
       precio rompe por debajo del pullback → ENTRADA SHORT
```

La diferencia: antes el T1ET buscaba el patrón en cualquier momento. Ahora solo busca dentro de una ventana donde el IC Matrix ya confirmó el sesgo. Eso reduce los falsos positivos drásticamente.

---

## Próximos pasos de implementación

```
1. [ ] IC Matrix Scanner como módulo en el motor NestJS
       → corre en cada cierre 1h (cron '0 * * * *')
       → para cada símbolo activo: calcular S1+S2+RSI → lookup tabla IC
       → emite evento interno cuando IC > 0.30 y ICIR > 0.5

2. [ ] Entry Executor como servicio dentro del motor
       → recibe señal del IC Matrix Scanner
       → activa búsqueda de entrada en 15m (BB Dual o RSI Pattern)
       → tiene timeout: si no encuentra entrada en 2h → cancelar

3. [ ] Tabla IC embebida por símbolo
       → JSON con las combinaciones validadas y sus parámetros
       → actualizable sin tocar código

4. [ ] Deprecar scoring BB Dual como señal primaria
       → mantener el código de detección de BB touch
       → reutilizarlo dentro del Entry Executor

5. [ ] Correr IC Matrix en los 17 símbolos
       → scanner-matrix.cjs → tabla comparativa IC × ICIR × frecuencia
       → elegir los mejores pares para cada tipo de señal
```

---

*Referencia scripts: `scripts/backtesting/pilar2-direccional/ema-bb-compare/`*  
*Resultados: `resultados/sol-lifetime.md` | `resultados/near-lifetime.md`*
