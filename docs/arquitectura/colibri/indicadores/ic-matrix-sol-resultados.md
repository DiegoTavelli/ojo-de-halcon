# IC Matrix SOLUSDT — Resultados Completos

**Fecha:** 2026-06-03  
**Scripts:** `ic-matrix-sol.cjs` (13 meses) + `ic-matrix-sol-lifetime.cjs` (5.7 años)  
**Período lifetime:** Sep 2020 → Jun 2026 | N=48.065 observaciones 1h

---

## Metodología — Information Coefficient sin TP/SL

Para cada vela 1h de SOL, se registraron todos los factores y el retorno libre
a T+4h, T+8h, T+24h. El IC = (dirRate - 0.5) × 2 mide la correlación entre
el factor y el retorno. Sin TP/SL artificiales — los datos determinan el edge real.

```
IC = 0.0:    señal aleatoria (50% UP, 50% DOWN)
IC = 0.20:   señal modesta  (60% en una dirección)
IC = 0.40:   señal fuerte   (70% en una dirección)
IC = 0.60:   señal muy fuerte (80% en una dirección)
IC = 1.00:   señal perfecta (100% en una dirección)

ICIR > 0.5:  señal estable a lo largo del tiempo (meses distintos)
ICIR > 2.0:  señal muy estable — confiable para producción
ICIR > 4.0:  señal extremadamente estable — máxima confianza estadística
```

---

## Hallazgo 1 — IC = 1.000 (señal perfecta en 5.7 años)

```
Condición exacta:
  Screen 1 (MACD 4h SOL): BULL — EMA13(4h) subiendo + MACD-hist(4h) subiendo
  RSI 1h:                  PLATEAU_OS — ≥3 velas en zona [28, 42]

Resultado (lifetime):
  IC(4h) = 1.000  |  Dir% = 100%↑  |  N = 49  |  +mov = 5.44%  |  -mov = 0.00%

Variantes equivalentes con la misma señal:
  BTC BULL + SOL BULL + PLATEAU_OS:    IC=1.000  N=33  100%↑  +mov=4.84%
  SOL BULL + TRENDING + PLATEAU_OS:    IC=1.000  N=33  100%↑  +mov=5.27%
```

**Interpretación:**
Las 49 veces en 5.7 años que MACD 4h de SOL fue BULL con RSI 1h en oversold plateau,
el precio subió en las siguientes 4h. Sin excepción.

**Advertencia (ICIR=0.00):**
El ICIR no pudo calcularse porque la señal se concentró en pocos meses específicos.
Esto es esperable: BULL macro + oversold plateau solo ocurre en los fondos de correcciones
dentro de bull runs. Son ~8 señales/año, no una señal frecuente.

**Cuándo aparece:** fondos de correcciones en mercados alcistas. SOL subía, corrigió,
RSI se fue a oversold, la macro seguía alcista → rebote asegurado.

**SL/TP derivados por datos:**
```
SL: el -mov = 0.00% histórico. Usar SL 0.5% de seguridad (sin datos adversos históricos)
TP: +mov = 5.44% × 0.8 = 4.3%
Tiempo: la mayoría en 4h — time stop sugerido: 8h
Capital: Half Kelly ($150 de $300 máx) por ICIR bajo
```

---

## Hallazgo 2 — La señal SHORT más estable de toda la historia

```
BEAR(SOL S1) + NEUTRAL(RSI 1h):
  IC(4h) = -0.501  |  N = 7.301  |  ICIR = 4.52 ✓  |  Dir% = 25%↑ (75% DOWN)
  +mov = 1.61%  |  -mov = 2.16%  |  IC(8h) = -0.363  |  IC(24h) = -0.195
```

N=7.301 es el mayor de toda la matriz. ICIR=4.52 es el más alto. Esta señal
estuvo presente y fue consistente a través de bull runs, crashes y laterales.

**Cuándo aparece:** constantemente — cada vez que SOL tiene downtrend en 4h y el RSI 1h
está en zona neutral [40-60]. Es la configuración más frecuente en mercados negativos.

**Señal doble bear con ICIR también muy alto:**
```
BTC BEAR + SOL BEAR + PLATEAU_OB:
  IC(4h) = -0.947  |  N = 38  |  ICIR = 4.47 ✓  |  Dir% = 3%↑ (97% DOWN)
  +mov = 0.35%  |  -mov = 3.95%
```

Cuando BTC 4h Y SOL 4h ambos BEAR con RSI en overbought plateau: 97% van DOWN.
R es desfavorable (TP << SL) pero accuracy tan alta que el EV es positivo.

**SL/TP para SHORT confiable (BEAR+NEUTRAL, N=7301):**
```
SL: -mov × 1.2 = 2.16% × 1.2 = 2.6%
TP: +mov × 0.8 = 1.61% × 0.8 = 1.3%
R = 1.3 / 2.6 = 0.5  (desfavorable)
W = 0.75
Kelly = 0.75 - (0.25 / 0.5) = 0.75 - 0.5 = 0.25 (25% del capital)
Capital = $300 × 0.25 = $75 por trade
EV = 0.75 × 1.3% - 0.25 × 2.6% = 0.975% - 0.65% = +0.325%
En $75 × 10x: +$2.44 esperado por trade
```

---

## Hallazgo 3 — Comparativa 13 meses vs lifetime

```
Señal               | IC 13 meses | IC lifetime | Diferencia | Conclusión
─────────────────────────────────────────────────────────────────────────────
BEAR (SOL S1)       |     -0.401  |     -0.357  |    +0.044  | Señal real, consistente
BULL (SOL S1)       |      0.000  |     +0.037  |    +0.037  | Débil en lifetime
BTC BULL + OS       |     +0.556  |     +0.183  |    -0.373  | Inflado en bear period
LATERAL (CI>62)     |     -0.275  |     -0.182  |    +0.093  | El bias bajista era coyuntural
```

**La señal BTC_BULL+PLATEAU_OS cayó de IC=0.556 a IC=0.183.**
En los últimos 13 meses (período bajista) esa señal fue extraordinariamente potente.
En el lifetime completo es modesta. Esto confirma que los 13 meses eran un régimen especial.
La señal sigue siendo válida (59% accuracy en lifetime) pero no es el "santo grial".

---

## Top señales por confiabilidad (ICIR + N)

### Para producción inmediata (ICIR alto + N grande)

```
Señal                          | IC(4h) | N      | ICIR  | Dir% | Estrategia
────────────────────────────────────────────────────────────────────────────────
BEAR(SOL)+NEUTRAL(RSI)         | -0.501 |  7.301 | 4.52✓ |  75%↓| SHORT robusto
BEAR(BTC)+BEAR(SOL)+NEUTRAL    | -0.536 |  3.942 | 3.28✓ |  77%↓| SHORT máxima estabilidad
BEAR(SOL)+GRIS_CLEAN(S2)       | -0.481 |  2.701 | 2.55✓ |  74%↓| SHORT con régimen
NEUTRAL(SOL)+PLATEAU_OB        | -0.516 |  1.511 | 2.22✓ |  76%↓| SHORT sin macro alcista
```

### Para capital elevado cuando aparece (N bajo, IC extremo)

```
BULL(SOL)+PLATEAU_OS           | +1.000 |     49 | 0.00  | 100%↑| LONG en fondos de corrección
BEAR(SOL)+PLATEAU_OB           | -0.927 |     55 | 5.65✓ |  96%↓| SHORT extremo, raro y potente
NEUTRAL+TRENDING+EXTREME_OS    | +0.756 |     41 | 1.92✓ |  88%↑| LONG en SOL extremadamente oversold
BEAR+BEAR+PLATEAU_OB (doble)   | -0.947 |     38 | 4.47✓ |  97%↓| SHORT perfectamente alineado
```

---

## Implicancias para el sistema

### Señal de "fondo" vs señal "continua"

El sistema necesita distinguir dos tipos de señales:

```
TIPO A — Continua (alta N, alta ICIR):
  BEAR+NEUTRAL (N=7301, ICIR=4.52): dispara constantemente, WR=75%
  → Motor puede activarla automáticamente cuando se detecta
  → Capital: $75 (Quarter Kelly por R desfavorable)
  → Scalp tradicional: SL 2.6%, TP 1.3%

TIPO B — Fondo/Evento (baja N, IC extremo):
  BULL+PLATEAU_OS (N=49, IC=1.000): rara, aparece en momentos específicos
  → Motor la detecta y alerta, operador decide con información completa
  → Capital: $150 (Half Kelly)
  → Swing: SL 0.5%, TP 4.3%, hold hasta 8h
```

### El ICIR como filtro de producción

```
ICIR > 2.0:  implementar directamente — señal ha sido consistente histórica
ICIR 0.5-2.0: implementar con monitoreo — puede haber cierta dependencia de régimen
ICIR < 0.5:  piloto manual primero — riesgo de que sea señal específica de un período
```

---

## Próximos pasos

```
INMEDIATO:
1. [ ] Correr la misma matriz en NEAR (el símbolo con mejor WR en triple screen)
       → Ver si los IC son similares o distintos
       → Cada símbolo puede tener señales propias

2. [ ] Validar BULL+PLATEAU_OS en SOL:
       → ¿En qué fechas exactas ocurrió? ¿Solo en bull runs?
       → ¿Es implementable en tiempo real o solo en retrospectiva?

DISEÑO DE PRODUCCIÓN:
3. [ ] Señal TIPO A (BEAR+NEUTRAL): implementar como SHORT continuo en SOL
       cuando MACD 4h SOL = BEAR y RSI 1h en zona [40-60]
       SL 2.6%, TP 1.3%, capital $75

4. [ ] Señal TIPO B (BULL+PLATEAU_OS): alertar cuando aparece
       para evaluación manual → LONG con SL 0.5%, TP 4.3%

MATRIZ COMPLETA:
5. [ ] Diseñar scanner-matrix.cjs que corra esta lógica en los 17 símbolos
       y genere tabla de IC × ICIR × frecuencia para todos los factores
```

---

*Scripts: `ic-matrix-sol.cjs` (13m) + `ic-matrix-sol-lifetime.cjs` (5.7 años)*  
*Referencia: `alpha-factor-matrix.md`, `capital-sizing-probabilistico.md`*
