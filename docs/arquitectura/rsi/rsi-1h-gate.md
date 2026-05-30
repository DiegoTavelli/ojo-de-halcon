# RSI 1h Gate — Filtro de tendencia HTF

## Estado actual: IMPLEMENTADO + THRESHOLD DINÁMICO (2026-05-29)

Archivo: `scripts/motor/src/colibri/entry-filters/rsi-pattern.filter.ts`

```typescript
const RSI_1H_LONG_MAX = 60;   // bloquea LONG si RSI 1h > 60 (mercado extendido alcista)
const RSI_1H_LONG_MIN = 40;   // bloquea LONG si RSI 1h < 40 (downtrend confirmado) — base
const RSI_1H_SHORT_MAX = 60;  // bloquea SHORT si RSI 1h > 60 (uptrend confirmado) — base
const RSI_1H_SHORT_MIN = 40;  // bloquea SHORT si RSI 1h < 40 (oversold, rebote esperado)
```

**Gate simétrico 40-60 base:** una entrada pasa solo si RSI 1h está en zona neutral.

---

## Threshold dinámico — implementado 2026-05-29

### Motivación

El gate fijo de 60 veta entradas válidas cuando el RSI 1h acaba de subir desde zona baja (momentum temprano) o cuando el RSI baja desde zona alta hacia 38-39 (pullback en uptrend). El valor del RSI sin contexto de dónde venía genera falsos vetos.

### Concepto: RSI Range Shift (LuxAlgo, QuantifiedStrategies 2025)

```
Contexto A — RSI viene de 70+ bajando (SHORT bloqueado, correcto):
  RSI: 74 → 71 → 68 → 62 = sobrecomprado que cede = uptrend real
  → threshold estricto 60 correcto

Contexto B — RSI viene de 40-50 subiendo (SHORT antes bloqueado, incorrecto):
  RSI: 44 → 48 → 54 → 62 = momentum ascendiendo desde neutral
  → 62 es fase TEMPRANA, no agotamiento → threshold debe relajarse
```

Evidencia: "Adaptive RSI constructs dynamic threshold boundaries that reflect actual momentum distribution — tightening during low-volatility consolidation, widening during trending environments." (LuxAlgo Adaptive Bounds RSI).

### Implementación SHORT — MAX dinámico

```typescript
// sma_4h = promedio de las últimas 4 velas 1h cerradas del RSI
const series4h = rsi1h.series.slice(-4).filter(v => !isNaN(v));
const rsi1hSma4 = series4h.length >= 3
  ? series4h.reduce((a, b) => a + b, 0) / series4h.length
  : rsiNow1h;

const dynamicShortMax = rsi1hSma4 < 52 ? 65 : RSI_1H_SHORT_MAX;
```

| sma_4h | Threshold SHORT MAX | Interpretación |
|---|---|---|
| < 52 | **65** | RSI venía de zona baja → momentum temprano → permitir hasta 65 |
| ≥ 52 | **60** | RSI lleva tiempo elevado → uptrend real → threshold estricto |

**Caso de hoy (2026-05-29 13:18):** NEAR pump — RSI 1h estuvo en 44-54 las últimas horas (sma_4h ~48), llegó a 62. Con threshold estricto = bloqueado. Con threshold dinámico = entrada permitida (62 < 65). El gate bloqueó por stale adverso (precio ya se había movido 1.52%), no por RSI — lo que demuestra que el dinámico habría permitido la señal correctamente.

### Implementación LONG — MIN dinámico

```typescript
const series4hLong = rsi1h.series.slice(-4).filter(v => !isNaN(v));
const rsi1hSma4Long = series4hLong.length >= 3
  ? series4hLong.reduce((a, b) => a + b, 0) / series4hLong.length
  : rsiNow1h;

const dynamicLongMin = rsi1hSma4Long > 50 ? 35 : RSI_1H_LONG_MIN;
```

| sma_4h | Threshold LONG MIN | Interpretación |
|---|---|---|
| > 50 | **35** | RSI venía de zona bullish → dip a 37-39 = pullback válido → permitir |
| ≤ 50 | **40** | RSI lleva tiempo bajo → downtrend real → threshold estricto |

Evidencia: "In strong uptrends, RSI often pulls back to 40-45 during healthy corrections. If RSI dips to this area and starts turning back up, it often signals the end of a pullback." (HighStrike, MindMathMoney 2025).

### PENDIENTE — MAX dinámico para LONG (evidencia moderada, no implementado)

**Concepto:** si sma_4h > 55 (RSI lleva horas en zona alta = uptrend sostenido), comprar el dip 15m con RSI 1h hasta 65 sería válido (dip en uptrend establecido).

```typescript
// NO IMPLEMENTADO — requiere validación con 30+ trades LONG en producción
const dynamicLongMax = rsi1hSma4Long > 55 ? 65 : RSI_1H_LONG_MAX;
```

**Por qué no se implementó:** comprar con RSI 1h > 60 = comprar extendido. La evidencia es moderada (momentum continuation) vs el riesgo de entrar cerca de un techo de corto plazo. Requiere datos reales segmentados (`rsi1h=60-65 + sma4h>55`) antes de decidir.

**Cuándo revisar:** después de 30+ trades LONG en producción, analizar WR de los que habrían pasado este gate relajado vs los que pasaron con threshold estricto.

---

## Fundamento teórico original

### Wilder original (1978)
> "Bull markets hold RSI above 40. Bear markets hold RSI below 60."

Esto define 40-60 como la **zona sin sesgo de tendencia**.

### Comportamiento en tendencias
- **Uptrend confirmado:** RSI oscila 40-90, soporte dinámico en zona 40-50
- **Downtrend confirmado:** RSI oscila 10-60, resistencia dinámica en zona 50-60
- **Lateral:** RSI oscila alrededor de 50, rebota entre 40 y 60

## Por qué 40-60 es el gate base correcto para Colibrí

Colibrí es **mean-reversion** (BB touch + failure swing 15m). Para que la mean-reversion funcione, el par no debe tener tendencia fuerte en el HTF.

| RSI 1h | Contexto | LONG en BB inf | SHORT en BB sup |
|---|---|---|---|
| 40-60 | Mercado neutral/lateral | ✅ Rebote probable | ✅ Vuelta probable |
| < 40 | Downtrend activo | ❌ Puede seguir cayendo | ❌ Oversold, rebote esperado |
| > 60 | Uptrend activo | ❌ LONG ya pasó momentum | ❌ Puede seguir subiendo |

## Check adicional — RSI 1h dirección (implementado)

Además del valor, el gate verifica que el RSI 1h esté subiendo (para LONG):

```typescript
// RSI 1h < SMA(14) = RSI declinando = LONG contra momentum bajista → ABORT
const rsi1hSma = series14.reduce((a, b) => a + b, 0) / series14.length;
if (rsiNow1h < rsi1hSma) → ABORT LONG
```

Caso documentado: LINK 2026-05-27 — rsi1h=41.84 bajando desde 65, sma≈44.8 → LONG inválido, correctamente bloqueado.

## Logs en producción

```
# Gate dinámico activo — threshold relajado:
RSI 1H GATE [SHORT] rsi1h=62.0 > 65 (dinámico: sma4h=48.0<52 → thr=65) — pasa ✅
ALERT:COLIBRI:RSI1H_GATE sym=X dir=SHORT rsi1h=62.0 sma4h=48.0 thr=65 reason=uptrend

# Gate estricto — sin relajación:
RSI 1H GATE [SHORT] rsi1h=62.0 > 60 — tendencia 1h alcista ❌
ALERT:COLIBRI:RSI1H_GATE sym=X dir=SHORT rsi1h=62.0 sma4h=56.0 thr=60 reason=uptrend
```

## Métricas a trackear

Con `rsi_1h_at_entry` en el trade log, post-30 trades segmentar:

```
SHORT: bandas 40-44 | 45-49 | 50-54 | 55-60 | 60-65 (dinámico)
LONG:  bandas 35-39 (dinámico) | 40-44 | 45-49 | 50-54 | 55-60

Si alguna banda < 40% WR → estrechar el gate en esa zona
Si banda 60-65 SHORT ≥ 65% WR → confirma el dinámico funciona
Si banda 35-39 LONG ≥ 60% WR → confirma el MIN dinámico funciona
```
