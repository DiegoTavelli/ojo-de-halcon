# RSI Engine por Régimen — Mesa de Trabajo

**Fecha:** 2026-06-02  
**Contexto:** Integración BB_DUAL_V2 — decidir cómo el RSI engine trata cada fuente de señal.

---

## El problema central

El RSI engine actual (M1/M1_EARLY/M2/M3 + pending queue) fue diseñado para un contexto específico:
precio en post-squeeze con momentum, formando pico de distribución que necesita confirmación de agotamiento.

Con BB_DUAL_V2 el contexto es completamente diferente. Usar el mismo engine para ambos es un error de diseño.

---

## Lo que aprendió la literatura

### Failure swing de Wilder (1978) — diseño original

Wilder lo construyó para mercados en **tendencia**, no para ranging. La condición es:
- Precio hace higher high → RSI NO confirma (falla en hacer HH) → RSI rompe su swing low anterior → ENTRY
- Aplica cuando hay un trend activo y buscamos agotamiento del impulso

**Diferencia crítica con divergencia:** el failure swing es solo RSI (no requiere divergencia precio-RSI). La divergencia es price-RSI mismatch.

**Aplicación correcta en el sistema:** T1+ET. Post-squeeze, precio con momentum, peak formándose → M1/M2/M3 confirman agotamiento.

→ **Documento detallado:** `docs/arquitectura/rsi/rsi-failure-swing.md`

---

### RSI en mercados laterales (CI > 61.8 Fibonacci)

La literatura es clara: en ranging, los umbrales 30/70 **son la señal**, no un filtro a pasar.

- RSI > 70 en toque de banda superior = SHORT signal (no "momentum alcista")
- RSI < 30 en toque de banda inferior = LONG signal
- En trending, RSI puede quedarse en extremos extendidos (false signals)
- En ranging, los extremos son confiables y representan reversión a la media

**Ajuste de umbral:** 35/65 en baja volatilidad, 25/75 en alta. Standard 30/70 es el punto de equilibrio.

**El failure swing NO aplica en ranging:** en lateral no hay pico de distribución que confirmar. El precio toca la banda y revierte — la mecha de rechazo intra-vela es la confirmación suficiente.

---

### Cardwell Reversals (extensión de Wilder)

En uptrend (bias 4h bullish), los failure swings **por encima de RSI 50** son más confiables que los que cruzan por debajo.
En downtrend, failure swings por debajo de 50 son más confiables.

Esto ya está parcialmente implementado en el gate RSI 1h neutral 40-60: señales T1+ET en zona neutral tienen mayor fiabilidad que en extremos.

---

### Lo que valida el sistema actual (log 2026-06-02)

**Ejemplo DOT SHORT — RSI 1h = 27.9, rsi_now = 30.2:**
- Motor dice: "sin peak ≥60 — veto previo"
- El mercado cayó sin formar pico de distribución (waterfall directo)
- El RSI engine está CORRECTO: no hubo peak → no hay failure swing → no hay señal M1
- El CI=47.5 indica zona T1ET (trending), no lateral
- Conclusión: el engine funciona como diseñado. El problema no es el engine — es que el mercado hizo un dump sin pausa.

---

## Diseño por régimen

### T1+ET (CI < 50) — Engine completo

```
Señal llega (source='T1'|'ET')
  → Regime check: zona T1ET ✅
  → BB-EMA filter (per-símbolo)
  → Capital check
  → entryFilters.evaluate() → RSI pattern (M1/M1_EARLY/M2/M3)
      Si no hay pattern → PENDING queue (hasta 90min)
      Si hay pattern → ejecutar
  → ColibriGuard post-entrada (pressure_1m activo)
```

El pending queue tiene sentido acá: el peak puede tardar 1-6 velas 15m en formarse y confirmar agotamiento.

### BB_DUAL_V2 (CI > 50) — Engine ligero

Ver análisis completo en: `rsi-engine-bb-dual-v2.md`

---

## Preguntas abiertas

1. ¿El engine ligero para BB_DUAL_V2 necesita algún gate RSI o solo stale check?
2. ¿ColibriGuard pressure_1m en modo relajado o diferente config?
3. ¿RsiContextEngine 1h puede enriquecer TP/SL para BB_DUAL_V2 sin bloquear?

→ Estas preguntas se responden en `rsi-engine-bb-dual-v2.md`
