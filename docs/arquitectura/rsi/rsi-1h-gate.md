# RSI 1h Gate — Filtro de tendencia HTF

## Estado actual: IMPLEMENTADO

Archivo: `scripts/motor/src/colibri/entry-filters/rsi-pattern.filter.ts`

```typescript
const RSI_1H_LONG_MAX = 60;   // bloquea LONG si RSI 1h > 60 (mercado extendido alcista)
const RSI_1H_LONG_MIN = 40;   // bloquea LONG si RSI 1h < 40 (downtrend confirmado)
const RSI_1H_SHORT_MAX = 60;  // bloquea SHORT si RSI 1h > 60 (uptrend confirmado)
const RSI_1H_SHORT_MIN = 40;  // bloquea SHORT si RSI 1h < 40 (oversold, rebote esperado)
```

**Gate simétrico 40-60:** una entrada pasa solo si RSI 1h está en zona neutral.

## Fundamento teórico

### Wilder original (1978)
> "Bull markets hold RSI above 40. Bear markets hold RSI below 60."

Esto define 40-60 como la **zona sin sesgo de tendencia**. Fuera de ese rango el timeframe mayor tiene dirección establecida.

### Regla del midline
RSI > 50 = sesgo alcista, RSI < 50 = sesgo bajista.
El midline 50 es el punto de equilibrio entre compradores y vendedores.

### Comportamiento en tendencias (investigación 2026-05)
- **Uptrend confirmado:** RSI oscila 40-90, soporte dinámico en zona 40-50
- **Downtrend confirmado:** RSI oscila 10-60, resistencia dinámica en zona 50-60
- **Lateral:** RSI oscila alrededor de 50, rebota entre 40 y 60

## Por qué 40-60 es correcto para Colibrí

Colibrí es **mean-reversion** (BB touch + failure swing 15m), no trend-following.
Para que la mean-reversion funcione, el par no debe tener tendencia fuerte en el HTF.

| RSI 1h | Contexto | LONG en BB inf | SHORT en BB sup |
|---|---|---|---|
| 40-60 | Mercado neutral/lateral | ✅ Rebote probable | ✅ Vuelta probable |
| < 40 | Downtrend activo | ❌ Puede seguir cayendo | ❌ Oversold, rebote esperado |
| > 60 | Uptrend activo | ❌ LONG ya pasó momentum | ❌ Puede seguir subiendo |

**Lección NEAR (2026-05):** señal SHORT con RSI 1h = 66.76 → sistema habría entrado SHORT contra uptrend activo → con el gate habría sido bloqueado.

## ¿Por qué no ajustar los umbrales?

**¿45-55 más estricto?**
Bloquearía entradas válidas sin ganar seguridad. RSI 1h = 42 en par lateral es normal; el rebote funciona igual. Perderíamos edge sin evidencia de mejora.

**¿35-65 más permisivo?**
RSI 1h = 62 indica que el par está siendo comprado con momentum real. Un SHORT ahí tiene win rate reducido. El NEAR case confirma que 60 como techo es correcto.

**¿Asimétrico?**
Podría tener sentido post-50 trades cuando tengamos datos segmentados por `rsi_1h_at_entry`. Sin evidencia empírica, mantener simétrico.

## Limitación conocida — el problema del valor sin dirección

El gate actual solo evalúa el **valor** del RSI 1h, no su **dirección**.

Ejemplo: RSI 1h = 47 pasa el gate para LONG y SHORT.
Pero si RSI 1h = 47 y está **bajando desde 50** (sesgo bajista leve):
- LONG: lucha contra el sesgo HTF → menor win rate
- SHORT: alineado con el sesgo → mayor win rate

Esta limitación es conocida y está documentada como mejora pendiente.
→ Ver: [rsi-direction-signal.md](rsi-direction-signal.md)

## Métricas a trackear (post-30 trades)

Tenemos `rsi_1h_at_entry` en el trade log (JSON). Al llegar a 30+ trades, segmentar:

```
Bandas de análisis:
  40-44 | 45-49 | 50-54 | 55-60

Por cada banda: win rate, P&L promedio, % SL vs TP

Si alguna banda < 40% win rate → considerar estrechar el gate en esa zona
```
