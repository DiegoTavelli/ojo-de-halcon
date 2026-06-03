# RSI Engine para T1+ET — Diseño Validado

**Fecha:** 2026-06-02  
**Estado:** Producción — validado con datos reales

---

## Diseño actual (correcto — no cambiar sin backtest)

El RSI engine para T1+ET implementa el failure swing de Wilder adaptado a 15m:

```
Peak1 (RSI ≥ 60) → Pullback → Peak2 < Peak1 → RSI rompe pivot → ENTRY
```

### Por qué funciona para T1+ET

- Post-squeeze: el precio tuvo momentum comprimido y lo libera
- El peak de RSI es real: el impulso subió, el RSI lo confirmó
- El failure swing detecta que el momentum se agotó (Peak2 no supera Peak1)
- El pending queue da tiempo para que el patrón se forme (1-6 velas 15m)

### Validación con log real (2026-06-02)

DOT SHORT con RSI 1h = 27.9, rsi_now = 30.2 → "sin peak ≥60 — veto previo":

**El motor estaba CORRECTO.** El mercado hizo waterfall directo sin pico de distribución. No hay M1 porque no hubo peak. El RSI engine evitó entrar en caída libre sin estructura. Esto es exactamente el comportamiento deseado.

Nota: CI=47.5 confirma zona T1ET (trending). El dump fue tendencial, no lateral.

---

## Gate RSI 1h — zona neutral 40-60

El gate actual pide RSI 1h en zona 40-60 para confirmar que el setup está en momento neutro, no en extremo.

**Por qué:** en extremos (RSI 1h < 30 o > 70 en T1+ET), el momentum suele continuar en esa dirección. Entrar SHORT con RSI 1h en 27 (oversold) en un mercado trending es entrar contra el momentum de 1h.

**Ajuste pendiente identificado en producción:**
El "veto_previo" en DOT y OP bloquea señales válidas cuando ya hay una señal previa en la misma dirección. Revisar si el veto_previo es necesario cuando el pending queue ya expiró.

---

## Mecanismos M1/M2/M3

→ Documentación completa en `docs/arquitectura/colibri/entry-mechanisms/`

Resumen:
- **M1:** Peak1 fuerte (vol≥1.5x, OB confirmó) → entry inmediata sin worker
- **M1_EARLY:** Precio en mid-band con RSI bajando desde peak → entrada anticipada
- **M2:** Peak2 detectado → worker 5m valida que el rebote falla (2+ de 4 snapshots)
- **M3:** Declive sin Peak2, 3 ejes VSA (vol, NTI, CLV) → LPSY

---

## Relación con BB_DUAL_V2

T1+ET y BB_DUAL_V2 operan en regímenes opuestos:

| | T1+ET | BB_DUAL_V2 |
|---|---|---|
| CI | < 50 | > 50 |
| Squeeze | post-squeeze (sqzEnd o sqzOn) | sqzOn=false |
| RSI en entrada | Forma peak → failure swing | Extremo → mean-reversion |
| Worker | Sí (M2/M3) | No |
| Pending queue | Hasta 90min | No |

No compiten. El RegimeService (zone-router) asegura que las señales van al engine correcto.
