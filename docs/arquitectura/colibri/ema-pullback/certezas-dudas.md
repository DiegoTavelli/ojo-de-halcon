# EMA Pullback — Certezas y Dudas

> Validado con literatura: 2026-06-01
> Documento actualizado post-investigación — ver conclusiones al final de cada sección

---

## HALLAZGO CENTRAL — cambia la narrativa

**El EMA 20 pullback sin filtros tiene WR ~48% (prácticamente moneda al aire).**
El 60-65% WR documentado en fuentes es el resultado DESPUÉS de aplicar filtros de régimen.

**Consecuencia directa:** el CI (selector de régimen) no es un "extra" que mejora el WR —
**ES lo que construye el WR de 60%+**. Sin el switch lateral/tendencia, la estrategia no
tiene edge suficiente para justificar su construcción.

Esto no invalida la estrategia. La hace más sólida: el mecanismo dual (BB en lateral,
EMA en tendencia) está respaldado por evidencia real, no por números fuera de contexto.

---

## Certezas — estado post-investigación

### C1 — EMA 20 pullback con filtros de régimen: WR 60-75% ✅ VALIDADA CON MODIFICACIÓN

**Original:** "60-65% WR base documentado"
**Corrección:** el baseline sin filtros es ~48%. Con filtro de régimen + confirmación: 60-75%.

**Evidencia:**
- Sin filtros: backtest EUR/USD → 48.5% WR. "Performs terribly in sideways markets."
- Con filtros de régimen activos: 60-75% (múltiples fuentes, TradingSim, QuantifiedStrategies)
- La diferencia entre 48% y 65% **es exactamente el selector de régimen** (CI o similar)

**Implicación para el sistema:**
El CI no es Fase 2 — es Fase 1. Sin él, el EMA scanner no tiene edge demostrado.
En el backtest inicial (sin CI), esperamos números cercanos a 48-52%. Si el backtest
sin CI da 60%+, hay algo más que está filtrando (los símbolos seleccionados, el período
histórico, etc.) — hay que entenderlo antes de confiar en el número.

**Nivel de confianza actualizado:** Fuerte para el concepto dual, Moderado para los números exactos.

---

### C2 — RSI 50-60 como zona de pullback en downtrend ✅ VALIDADA (conceptualmente)

**Original:** "RSI 50 distinguidor pullback/reversión — threshold 60"
**Corrección:** el concepto es válido, el threshold exacto de 60 no está cuantificado.

**Evidencia:**
- RSI > 50 = ganancias promedio superan pérdidas promedio = zona positiva de momentum (Wilder, indirecto)
- "En downtrend, el RSI tipicamente rebota desde 40-60 usando 50-60 como resistencia de momentum" — consistente en múltiples fuentes independientes
- No hay backtest que compare threshold 60 vs 55 vs 58 — es convención práctica, no número empírico

**Implicación:**
El threshold de 60 se mantiene como convención operativa razonable. Pendiente de calibración
con datos propios. En el backtest: probar también RSI max = 55 y 58 como variantes.

**Nivel de confianza actualizado:** Moderado conceptual, Débil en threshold exacto.

---

### C3 — Volumen declinante en pullback ⚠️ NÚMERO NO VERIFICABLE → se convierte en duda

**Original:** "+7% WR documentado por QuantifiedStrategies"
**Corrección:** el número +7% NO tiene fuente trazable. El concepto es válido.

**Evidencia:**
- QuantifiedStrategies describe el volumen declinante como característica de pullback genuino
  (descriptivo, sin WR adjunto)
- El concepto de "No Demand" candle (Wyckoff/VSA) existe en literatura pero sin backtest
  cuantificado accesible que aísle su impacto en WR
- El threshold de 80% del baseline no aparece en ninguna fuente — es convención interna

**Implicación:**
Mantener el filtro de volumen declinante por razón lógica (compradores sin fuerza = pullback
se agota). Eliminar el "+7% WR" de cualquier documentación. El impacto real se medirá
en el backtest propio: comparar resultados con y sin el filtro de volumen.

**Nivel de confianza actualizado:** Moderado para el concepto, No verificado para el número.

---

### C4 — Sistema dual-mode mejora el Sharpe significativamente ✅ VALIDADA con fuente académica

**Original:** "PyQuantLab Sharpe 1.8-2.5 vs 0.5-1.0"
**Corrección:** esos números de PyQuantLab son inaccesibles. Pero hay evidencia académica real.

**Evidencia concreta:**
- **Paper arxiv 2602.11708** (acceso abierto): trend-following con regime filter en 150+ crypto pairs,
  36 meses → **Sharpe 2.41 con drawdown máximo -12.7%**. Esta es la fuente más sólida.
- PyQuantLab usa ADX + BBwidth + MA Separation como detector de régimen — **no el CI**.
  Los números de PyQuantLab no son verificables sin membresía.
- El concepto de regime-switching mejorando Sharpe es robusto y tiene paper académico real.

**Implicación:**
Reemplazar los números de PyQuantLab con la cita del arxiv en la documentación.
El CI como selector específico NO tiene backtest publicado que lo compare contra ADX.
La elección CI vs ADX vs BBwidth para el selector es una pregunta abierta a resolver
en el backtest propio.

**Nivel de confianza actualizado:** Fuerte para el concepto (paper arxiv). Débil para CI específicamente.

---

### C5 — Hidden bearish divergence como confirmación ✅ VALIDADA conceptualmente

**Original:** "Confirmación de continuación bajista bien documentada"
**Corrección:** el WR específico es amplio (50-65%) y la crypto aumenta los falsos positivos.

**Evidencia:**
- Hidden divergence como señal de CONTINUACIÓN (no reversión) — más confiable que divergencia regular en tendencia — consistente en múltiples fuentes
- WR: 50-65% dependiendo del activo y contexto (rango amplio, no sirve como número único)
- En crypto: mayor volatilidad aumenta falsos positivos en divergencias

**Implicación:**
Usar como filtro de calidad que sube el score (+1 o +2 puntos) pero no como condición
obligatoria. En scalping 15m, las continuaciones son más cortas — esto puede desafiar
el TP de 1% en algunas configuraciones. Monitorear en el backtest qué % de señales
con hidden divergence llegan al TP vs sin ella.

**Nivel de confianza actualizado:** Moderado. Usar como filtro cualitativo, no como predictor WR.

---

## Dudas — estado post-investigación

### D1 — Threshold CI para crypto 15m ❌ SIN RESOLVER

**LuxAlgo menciona 35/65 para activos volátiles sin evidencia empírica detrás.**
No existe ningún backtest comparativo entre 35/65, 38.2/61.8 y 40/60 en crypto futures.

**Situación:**
- 38.2/61.8 (Fibonacci): threshold original de Dreiss, sin justificación matemática
- 35/65 (LuxAlgo): recomendación editorial para activos volátiles, sin datos detrás
- El CI en crypto 24/7 vs equity con sesiones: impacto teórico bajo, no medido

**Qué hacer en el backtest:**
Correr el backtest con los tres thresholds y ver cuál separa mejor los trades ganadores
de los perdedores. El threshold óptimo es un resultado del backtest, no una entrada.

**Punto de partida recomendado:** 38.2/61.8 (el original). Validar luego.

---

### D2 — Velas mínimas en tendencia ❌ SIN RESOLVER

**No existe literatura empírica sobre N velas bajo el EMA para confirmar tendencia.**

**Hallazgo alternativo de la literatura:**
El concepto correcto puede no ser "N velas bajo el EMA" sino "N touches al EMA".
"El primer o segundo rebote del EMA en una tendencia suele funcionar mejor" — lo cual
implica que la métrica relevante es el número de veces que el precio tocó y rechazó
el EMA, no cuántas velas estuvo por debajo.

Una alternativa mejor documentada: **pendiente del EMA** (slope negativo por N períodos)
en lugar de velas consecutivas bajo el EMA. Más robusto, menos sensible a spikes.

**Qué hacer en el backtest:**
Probar: 3, 5, 7 velas mínimas + variante con pendiente EMA negativa por 5 velas.

---

### D3 — Tolerancia al EMA: 0.3% vs 0.5-1% ⚠️ PARCIALMENTE RESUELTA

**TradingSim documenta 1% como zona estándar de pullback al EMA.**

**Evidencia:**
- TradingSim: "within 1% of the 20 moving average" — threshold más explícito encontrado
- El cierre de la vela al otro lado del EMA es el filtro más importante (más que la distancia del toque)
- Para crypto 15m con mayor volatilidad que forex, 0.3% puede ser demasiado estricto

**Recomendación:**
Usar zona de tolerancia de **0.5-1%** en lugar de 0.3%. Mantener el requisito de que
el cierre esté al otro lado del EMA como condición principal.
El low/high puede tocar el EMA con tolerancia; el close debe estar del lado correcto.

---

### D4 — Incompatibilidad arquitectónica con RSI Pattern Filter ⚠️ CONFIRMADA COMO PROBLEMA

**Esta es la duda más crítica. La investigación confirma el riesgo arquitectónico.**

**Análisis:**
En un pullback al EMA en downtrend:
- Peak1 ya ocurrió (RSI estuvo alto)
- RSI bajó → sube en el pullback al EMA → llega a zona 50-58
- Precio rechaza el EMA → RSI empieza a bajar de nuevo

Esto es **PULLBACK_FOUND** del RSI engine. La señal EMA coincide con M1 o M3 del sistema.

**Pero:** el sistema actual fue diseñado para señales BB (precio en extremo). Si el filtro
exige que la señal BB esté acompañada de RSI en zona extrema, las señales EMA donde el
RSI está en 50-58 serán vetadas por el RSI 1h gate u otros filtros contextuales.

**Lo que necesita verificarse en código:**
1. ¿El filtro per-símbolo chequea que bb_pct esté en extremo?
2. ¿El RSI Pattern Filter exige peak1 en zona OB/OS (>65 o <35)?

**Si el filtro exige peak1 en zona extrema → señales EMA serán rechazadas.**
**Si no lo exige (solo espera PULLBACK_FOUND) → puede haber compatibilidad.**

**Solución probable:**
Una señal EMA_PULLBACK puede pasar el RSI Pattern como M1 DIRECT si el peak1 ya ocurrió
y el RSI está en PULLBACK_FOUND. Esto requiere validación en código antes de asumir
compatibilidad. En el peor caso: crear un mecanismo M4 con lógica propia.

---

### D6 — Frecuencia de señales ❌ SIN DATOS PUBLICADOS

**Estimación razonada (no encontrada en literatura):**
- Downtrend típico de 5h en crypto 15m = 20 velas
- Pullbacks válidos con todos los filtros: 1-2 por downtrend
- Downtrends de calidad por semana en SOLUSDT/NEARUSDT: 3-5
- **Estimación: 3-10 señales válidas por semana por par**

Esta frecuencia es estadísticamente manejable. Para validar: 100 trades ≈ 10-15 semanas
con todos los filtros activos. El backtest histórico de un año resuelve esto directamente.

---

## Tabla resumen actualizada

| Punto | Estado | Confianza | Acción |
|---|---|---|---|
| C1 — EMA WR 60-75% | ✅ Validada con corrección | Moderado | Filtros son obligatorios, no opcionales |
| C2 — RSI 50-60 zona de pullback | ✅ Validada conceptualmente | Moderado | Threshold 60 = convención, probar 55/58 |
| C3 — Vol dry-up filtro | ⚠️ Número no verificable | Débil (número) | Mantener filtro, eliminar "+7%" de docs |
| C4 — Dual-mode Sharpe | ✅ Validada (arxiv 2.41) | Fuerte concepto, Débil CI específico | Citar arxiv, no PyQuantLab |
| C5 — Hidden divergence | ✅ Válida como filtro cualitativo | Moderado | Usar como score bonus, no condición |
| D1 — CI threshold | ❌ Sin resolver | Débil | Backtest con los 3 valores |
| D2 — Velas en tendencia | ❌ Sin resolver | No encontrado | Probar velas + pendiente EMA |
| D3 — Tolerancia EMA | ⚠️ Parcialmente resuelta | Moderado | Usar 0.5-1%, close obligatorio al otro lado |
| D4 — Compatibilidad RSI Filter | ⚠️ Problema confirmado | — | Validar en código antes de asumir compat |
| D6 — Frecuencia señales | ❌ Sin datos | No encontrado | Conteo directo en backtest |

---

## Conclusiones para el desarrollo

### Lo que está suficientemente sólido para construir

1. **El concepto dual-mode es el core de la estrategia** — sin régimen, no hay edge demostrado
2. **EMA 20 como nivel dinámico** con tolerancia 0.5-1% es operativo
3. **RSI 50-60 como zona de pullback** en downtrend tiene respaldo conceptual sólido
4. **Volumen declinante** como filtro es lógicamente sólido (concepto, no el número)
5. **Hidden divergence** como factor de score adicional (no como gate)

### Lo que requiere backtest propio antes de confiar

1. El threshold CI óptimo para crypto 15m (comparar 3 valores)
2. El impacto real del filtro de volumen (con vs sin)
3. La frecuencia real de señales con todos los filtros
4. Compatibilidad con el RSI Pattern Filter actual (verificar en código)

### Decisión de arquitectura bloqueada en D4

**No empezar a construir el scanner de producción hasta resolver D4.**
Si el RSI Pattern Filter es incompatible → hay que diseñar M4 antes de construir el scanner.
Si es compatible → el scanner puede usar el pipeline actual directamente.

---

*Actualizado: 2026-06-01 post-investigación exhaustiva*
*Fuentes clave: arxiv 2602.11708 (Sharpe crypto trend), TradingSim (EMA 1% zone), Elirox (RSI 50-60 downtrend)*
