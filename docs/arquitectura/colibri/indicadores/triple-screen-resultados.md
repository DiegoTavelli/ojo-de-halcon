# Triple Screen Compositor — Resultados y Hallazgos

**Fecha:** 2026-06-03  
**Script:** `triple-screen-compositor.cjs`  
**Datos:** 13 meses, 5 símbolos (SOL, ATOM, DOT, AVAX, LINK)

---

## Veredicto

**Screen 1 (MACD 4h Impulse) agrega valor real.**

- Sin Screen 1: max sesgo 48% (compositor anterior)
- Con Screen 1: 46 combinaciones ≥58%, 32 combinaciones ≥63% con N≥20
- Mejor señal: BULL + GRIS_NOISY + PLATEAU_OS → LONG 100% (N=20, 4h)

---

## El hallazgo más importante — la marea invierte el patrón RSI

El mismo patrón RSI tiene resultado OPUESTO según Screen 1:

```
LATERAL + CC_UP (RSI cruzó 50 hacia arriba):
  Screen 1 BULL:    ↑63% ↓17%  (N=169)  ← precio sube
  Screen 1 NEUTRAL: ↑30% ↓45%  (N=177)  ← ruido
  Screen 1 BEAR:    ↑12% ↓72%  (N=57)   ← precio BAJA (invierte)
  Diferencia: 55pp entre BULL y BEAR

LATERAL + FS_BOT_FORM (failure swing bottom formándose):
  BULL:    ↑73% ↓7%   (N=103) ← fuerte LONG
  NEUTRAL: ↑37% ↓35%  (N=338) ← ruido
  BEAR:    ↑34% ↓45%  (N=244) ← leve SHORT
  Diferencia: 39pp

GRIS_CLEAN + CC_DOWN:
  BULL:    ↑66% ↓20%  (N=116) ← fuerte LONG
  NEUTRAL: ↑30% ↓40%  (N=345) ← ruido
  BEAR:    ↑24% ↓56%  (N=324) ← fuerte SHORT
  Diferencia: 42pp

GRIS_CLEAN + PLATEAU_OS_END:
  BULL:    ↑92% ↓8%   (N=13)  ← extremo LONG (N bajo)
  NEUTRAL: ↑61% ↓30%  (N=33)
  BEAR:    ↑29% ↓44%  (N=34)
  Diferencia: 63pp
```

**Validación empírica del principio de Elder:**
*"Trade in the direction of the tide."*
Cuando la marea (Screen 1) va en contra del patrón RSI, el patrón falla sistemáticamente.
Cuando la marea confirma el patrón, el sesgo se amplifica a 60-100%.

---

## Top señales accionables (≥ 63% con N ≥ 20)

### Señales de máxima confianza (≥ 80%)

```
Screen1 | Screen2    | RSI Pattern   | Dir   | Bias  | N   | Estrategia
─────────────────────────────────────────────────────────────────────────
BULL    | GRIS_NOISY | PLATEAU_OS    | LONG  | 100%  |  20 | BB_DUAL LONG
BEAR    | TRENDING   | PLATEAU_OB    | SHORT |  97.7%|  44 | T1/ET SHORT
BULL    | TRENDING   | PLATEAU_OS    | LONG  |  94.6%|  37 | T1/ET LONG
BEAR    | GRIS_NOISY | PLATEAU_OB    | SHORT |  92.0%|  25 | BB_DUAL SHORT
BULL    | GRIS_NOISY | CC_DOWN       | LONG  |  83.3%|  54 | ET/T1 LONG
BEAR    | TRENDING   | PLATEAU_OB    | SHORT |  84.1%|  44 | T1/ET SHORT (8h)
BULL    | TRENDING   | PLATEAU_OS    | LONG  |  81.1%|  37 | T1/ET LONG (8h)
BEAR    | GRIS_NOISY | PLATEAU_OB    | SHORT |  80.0%|  25 | BB_DUAL SHORT (8h)
```

### Señales de alta confianza (63-80%, N grande = más confiables estadísticamente)

```
BEAR    | TRENDING   | CC_UP         | SHORT |  78.0%|  59 | ← CC_UP INVERTIDO por macro BEAR
BEAR    | GRIS_CLEAN | CC_UP         | SHORT |  76.4%|  89 | ← mismo fenómeno, N=89 sólido
BEAR    | TRENDING   | PLATEAU_OB_END| SHORT |  76.2%|  42 |
NEUTRAL | TRENDING   | EXTREME_OB    | SHORT |  75.0%|  36 |
BEAR    | LATERAL    | CC_UP         | SHORT |  73.7%|  57 |
BULL    | LATERAL    | FS_BOT_FORM   | LONG  |  72.8%| 103 | N=103, muy sólido
BEAR    | TRENDING   | CC_UP         | SHORT |  66.1%|  59 |
BEAR    | LATERAL    | FS_TOP_FORM   | SHORT |  65.7%| 134 | N=134, el más sólido
BULL    | GRIS_CLEAN | CC_DOWN       | LONG  |  65.5%| 116 | N=116, muy sólido
BULL    | LATERAL    | CC_UP         | LONG  |  63.3%| 169 | N=169, el mayor N
BEAR    | TRENDING   | CC_DOWN       | SHORT |  62.0%| 221 | N=221, estadísticamente fuerte
```

---

## La regla de routing que emerge de los datos

### Para BB_DUAL (mercados laterales CI>50, ADX<25):

```
✅ ENTRAR con alta confianza:
   Screen 1 BULL + PLATEAU_OS activo → BB_DUAL LONG
   Screen 1 BEAR + PLATEAU_OB activo → BB_DUAL SHORT
   (la marea y el plateau apuntan al mismo lado)

⚠  ENTRAR con confianza media (capital reducido):
   Screen 1 NEUTRAL + PLATEAU → BB_DUAL en cualquier dirección (backtest: ~67%)
   Screen 1 alineado + CC_DOWN/CC_UP confirmatorio

❌ VETO o capital mínimo:
   Screen 1 BEAR + PLATEAU_OS → la marea contradice el plateau OS
   Screen 1 BULL + PLATEAU_OB → la marea contradice el plateau OB
   (el plateau puede ser un rebote DENTRO del trend, no reversión)
```

### Para T1/ET (mercados trending CI<50):

```
✅ ENTRAR con alta confianza:
   Screen 1 BEAR + PLATEAU_OB (overbought) → T1/ET SHORT (rebote en downtrend)
   Screen 1 BULL + PLATEAU_OS (oversold)   → T1/ET LONG  (pullback en uptrend)
   Screen 1 BEAR + CC_UP                  → SHORT (el RSI sube pero macro empuja abajo)
   Screen 1 BULL + CC_DOWN                → LONG  (el RSI baja pero macro empuja arriba)

Nota: aquí el CC_UP/DOWN opera como "señal de pullback terminando" dentro del trend,
NO como señal de cambio de dirección (interpretación opuesta a BB_DUAL).
```

---

## Observación crítica — BB_DUAL no es solo para macros neutrales

Antes creíamos que BB_DUAL funcionaba mejor en macro NEUTRAL (sin dirección).
Los datos dicen lo contrario:

```
BB_DUAL más potente:  macro ALINEADO con el plateau
  BULL macro + OS plateau → LONG 100% en GRIS_NOISY
  BEAR macro + OB plateau → SHORT 97.7% en TRENDING

BB_DUAL razonable:    macro NEUTRAL + plateau
  NEUTRAL + PLATEAU  → ~67% WR (el backtest anterior)

BB_DUAL peligroso:    macro CONTRARIO al plateau
  BEAR macro + OS plateau → el precio puede seguir bajando (la ola está en un downtrend)
  BULL macro + OB plateau → el precio puede seguir subiendo
```

**Implicancia:** cuando el scanner detecta BB_DUAL + plateau, verificar Screen 1.
Si Screen 1 contradice → reducir capital o skip.
Si Screen 1 confirma → señal de máxima calidad.

---

## Diferencias clave entre regímenes

```
LATERAL (CI>62):
  El Screen 1 tiene MUCHO impacto: 55pp diferencia en CC_UP
  La marea domina incluso dentro del lateral
  → Screen 1 es esencial en este régimen

GRIS_CLEAN (CI50-62, ADX<20):
  Screen 1 tiene impacto moderado: 35-42pp diferencia
  Combinaciones N más grandes (más observaciones) → estadísticamente más sólido
  → Screen 1 importante, especialmente para CC y FS patterns

TRENDING (CI<50):
  Las señales más extremas (97.7%, 94.6%) aparecen aquí
  Lógica: en trend, el plateau es un rebote que terminará
  Screen 1 confirma la dirección del trend
  → Screen 1 + plateau en trend = la señal más potente del sistema
```

---

## Lo que esto confirma de Elder

Elder escribió en 1986: cuando la marea y la ola apuntan al mismo lado, la señal
es extremadamente confiable. Cuando van en contra, la señal falla.

Los números lo confirman 40 años después en crypto mid-cap:
- Marea y ola alineadas → 65-100% de sesgo
- Marea y ola opuestas → el patrón RSI se invierte completamente

**La diferencia con Elder:** él tenía una estrategia. Nosotros tenemos dos estrategias
que compiten por el mismo momento de mercado. El Screen 2 (CI+ADX) decide cuál activar.
Screen 1 decide la dirección con alta confianza.

---

## Próximos pasos

```
INMEDIATO:
1. [ ] Incorporar Screen 1 (MACD 4h Impulse por símbolo) en el motor
       → En SqueezeService o nuevo MacroContextService
       → Output: BULL / BEAR / NEUTRAL por símbolo

2. [ ] Actualizar scoring de señales con Screen 1:
       Screen 1 alineado con plateau → confidence + 20 puntos
       Screen 1 contrario al plateau  → confidence - 30 puntos (casi veto)

3. [ ] Volver a probar estos patrones con la condición de price action (mecha + BB touch)
       → ¿Los 97.7% se mantienen cuando agregamos el gate de precio?
       → Hipótesis: sí, y el WR puede ser aún mayor

FUTURO:
4. [ ] Daily/4h CI + ADX para Screen 1 más robusto
5. [ ] Capital adaptativo por nivel de confidence total
6. [ ] Tabla de routing completa implementada en RegimeMatrixService
```

---

*Documento creado: 2026-06-03*  
*Script: `triple-screen-compositor.cjs`*  
*Referencia: `elder-triple-screen.md`, `matriz-multi-timeframe.md`*
