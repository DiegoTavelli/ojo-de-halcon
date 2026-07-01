# Clasificador de Régimen — CI + ADX + Cardwell

**Fuentes:** Wilder *New Concepts* (1978), Cardwell (1994), LuxAlgo Choppiness Index research (2024)
**Investigación:** sesión 2026-06-30

---

## El problema que resuelve

El mismo indicador (RSI Failure Swing) falla diferente en mercados tendenciales vs laterales.
En tendencia fuerte, el precio puede continuar contra la señal durante mucho tiempo —
el "fallo" es ignorado por el mercado. En lateralización, el retroceso es más predecible.

El clasificador de régimen responde: **¿en qué tipo de mercado estamos ahora mismo?**

---

## Choppiness Index (CI)

**Autor:** E.W. Dreiss (adaptado a trading)
**Período estándar:** 14 velas

```
CI = 100 × log10(ΣTR_n / (HH_n - LL_n)) / log10(n)

ΣTR_n  = suma de True Ranges en n períodos
HH_n   = máximo del máximo en n períodos
LL_n   = mínimo del mínimo en n períodos
Rango: 0–100
```

**Interpretación:**
- CI **alto** (> 61.8): precio usa poca parte del rango disponible → mercado CHOPPY (lateral)
- CI **bajo** (< 38.2): precio atraviesa la mayor parte del rango → mercado TRENDING

Los umbrales 38.2 y 61.8 son niveles de Fibonacci — no arbitrarios.

**Nuestros umbrales:**
- CI > 62 → LATERAL/GRIS (nuestro umbral ≈ coincide con 61.8)
- CI < 50 → TRENDING (nuestro umbral es MÁS permisivo que 38.2 de la literatura)

**Implicación:** clasificamos como TRENDING situaciones que podrían ser aún transición.
H98 dirá si ajustar a CI < 38 mejora la discriminación.

---

## ADX — Average Directional Index (Wilder)

**Período estándar:** 14 velas

ADX mide la **fuerza** de la tendencia, sin importar la dirección:
- ADX < 20: sin tendencia definida
- ADX 20-25: tendencia emergente
- ADX > 25: tendencia establecida
- ADX > 40: tendencia fuerte

**En nuestro clasificador:** ADX complementa CI en la zona gris (CI 50-62):
- CI gris + ADX < 20 → GRIS_CLEAN (ambigüedad sin fuerza)
- CI gris + ADX ≥ 20 → GRIS_NOISY (ambigüedad con fuerza — más peligroso)

---

## Régimen combinado CI + ADX

```
getCiRegime(ci, adx):
  CI > 62 AND ADX < 25   → "LATERAL"      precio oscilando sin dirección
  CI 50-62 AND ADX < 20  → "GRIS_CLEAN"   zona de transición tranquila
  CI 50-62 AND ADX ≥ 20  → "GRIS_NOISY"   zona de transición con momentum
  CI < 50                → "TRENDING"      tendencia definida
  else                   → null            zona no clasificable

Fuente: ic-matrix.service.ts producción → portado a context-builder.ts framework
```

**Patrón documentado:** estrategias de mean-reversion (como RSI Failure Swing) funcionan
mejor en LATERAL (CI alto). En TRENDING el precio puede extender contra la señal.
H98 verificará si esto se confirma en datos reales.

---

## Cardwell — Range Rules por régimen

Andrew Cardwell extendió el RSI de Wilder con observación empírica clave:
**el RSI se comporta diferente según el régimen de mercado.**

### Rangos por tipo de mercado

| Régimen | RSI mínimo esperado | RSI máximo esperado | Zona neutral |
|---|---|---|---|
| Bull market | 40 | 80 | 40-80 |
| Super Bull | 60 | 80 | 60-80 |
| Bear market | 20 | 60-65 | 20-60 |
| Super Bear | 20 | 40 | 20-40 |
| Lateral | 40 | 60-65 | 40-60 |

**Implicación directa para el sistema:**

En régimen BEAR (S1=BEAR):
- RSI 1h no debería superar 60-65 en rebotes normales
- Si RSI 1h llega a 60-65 y no puede superarlo → confirmación de BEAR → SHORT válido
- Si RSI 1h llega a 70+ en contexto BEAR → señal de posible reversión del S1

En régimen BULL (S1=BULL):
- RSI 1h no debería bajar de 40 en correcciones normales
- Si RSI 1h llega a 30-35 en contexto BULL → corrección inusual → LONG válido
- Si RSI 1h baja de 30 con S1=BULL → posible reversión

**Esto valida nuestro PLATEAU_OB:**
Si en régimen BEAR el RSI 1h llega a zona 58-65 y se queda (PLATEAU_OB sin poder superarlo),
Cardwell lo interpreta como el mercado confirmando la tendencia bajista — la "resistencia del régimen".

### Positive / Negative Reversals (IMPORTANTE — no son reversiones)

**Positive Reversal** (en Bull market):
- RSI hace mínimo más alto (higher low) mientras precio hace mínimo más bajo (lower low)
- Señal de CONTINUACIÓN alcista — el momentum no confirma la caída del precio

**Negative Reversal** (en Bear market):
- RSI hace máximo más bajo (lower high) mientras precio hace máximo más alto (higher high)
- Señal de CONTINUACIÓN bajista — el momentum no confirma la suba del precio

⚠️ **Error común:** llamarlas "reversiones" es incorrecto. Son señales de continuación del trend dominante.

En nuestro contexto: una Negative Reversal en 1h con S1=BEAR es confirmación adicional
de que el SHORT es correcto — el precio sube pero el RSI no puede seguirlo.

---

## RSI Zone Classifier

Portado de producción (`getRsiZone` en ic-matrix.service.ts):

```
getRsiZone(rsiArr, idx):
  RSI > 75          → "EXTREME_OB"     sobrecompra extrema
  RSI < 25          → "EXTREME_OS"     sobreventa extrema
  3+ barras RSI 58-72 → "PLATEAU_OB"  agotamiento alcista (heurística original)
  3+ barras RSI 28-42 → "PLATEAU_OS"  agotamiento bajista (heurística original)
  RSI 60-72         → "OB_APPROACH"   acercándose a sobrecompra
  RSI 28-40         → "OS_APPROACH"   acercándose a sobreventa
  else              → "NEUTRAL"
```

**Alineación con Cardwell:** PLATEAU_OB en contexto BEAR (S1=BEAR) coincide con la
"resistencia de régimen" de Cardwell — el RSI no puede superar 60-65 = bear confirmado.

**Caveat:** el patrón PLATEAU específico (3+ barras en zona 58-72) no está en la literatura.
Es una heurística del sistema. H98 generará la primera evidencia estadística de su valor.

---

## Tabla de confluencia esperada

| S1 | ciRegime | rsiZone | Hipótesis SHORT | Calidad esperada |
|---|---|---|---|---|
| BEAR | LATERAL | PLATEAU_OB | Precio en resistencia régimen BEAR, mercado lateral → reversión | Alta |
| BEAR | LATERAL | OB_APPROACH | Similar pero RSI no llegó a plateau | Media-Alta |
| BEAR | GRIS_CLEAN | PLATEAU_OB | Mercado en transición + resistencia | Media |
| BEAR | TRENDING | OB_APPROACH | Tendencia bajista con rebote → continuar | Media |
| NEUTRAL | LATERAL | PLATEAU_OB | Sin dirección macro → señal débil | Baja |
| BULL | LATERAL | PLATEAU_OB | Contra la marea → evitar | Muy baja |

H98 va a cuantificar estas hipótesis con datos reales de SOLUSDT.
