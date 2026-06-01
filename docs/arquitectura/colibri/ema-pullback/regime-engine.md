# Regime Engine — Choppiness Index

> Creado: 2026-06-01
> Actualizado: 2026-06-01 — threshold calibrado con backtest real

---

## Qué es el Choppiness Index

Mide si el mercado está en tendencia o lateralización en las últimas N velas.

```
CI(N) = 100 × log10( Σ TR_1 / (max_high_N - min_low_N) ) / log10(N)
```

- **CI > 61.8**: mercado lateral (energía dispersa)
- **CI < 38.2**: mercado en tendencia fuerte
- **CI 38.2-61.8**: zona de transición

---

## Threshold calibrado: 42 (no 40 ni 38.2)

**Resultado del sweep sobre 90 días × 7 símbolos:**

```
CI<38 → WR 60.0%  / 25 señales  — correcto pero muy pocas señales
CI<40 → WR 57.4%  / 47 señales  — el que estaba en producción
CI<42 → WR 63.3%  / 79 señales  ← ÓPTIMO en WR (calibrado con datos)
CI<45 → WR 58.6%  / 157 señales ← más señales pero WR cae
CI<48 → WR 51.5%  / 274 señales — pierde edge real
CI<50 → WR 50.4%  / 375 señales — moneda al aire
```

**El salto más significativo está entre CI<45 y CI<48** — ahí el mercado deja de ser
"trending suficiente" para el EMA pullback. El threshold 42 captura el sweet spot:
más señales que 40, mejor WR que 45.

**Esto contradice la recomendación literaria de 38.2** — los papers usan equity/forex
con comportamiento distinto a crypto 24/7. 42 es el número correcto para nuestros pares.

---

## Bug corregido: CI negativo con ta.atr(1)

**Problema:** `ta.atr(1)` en Pine Script aplica suavizado de Wilder aunque el período sea 1.
En ciertos contextos esto hace que `sum(atr) < range` → `log10(x<1)` → **CI negativo**.

**Fix:** usar `ta.tr(true)` = True Range puro sin suavizado.
La suma de TRs individuales es siempre ≥ al rango total (propiedad matemática garantizada).

```pine
// INCORRECTO — puede dar CI negativo:
_atr_sum = math.sum(ta.atr(1), 14)

// CORRECTO — siempre 0-100:
_tr_sum = math.sum(ta.tr(true), 14)
ci14    = math.max(0, math.min(100,
            100 * math.log10(_tr_sum / _ci_range) / math.log10(14)))
```

---

## Integración en el sistema dual

**Actual (EMA scanner producción):**
```
CI(14) < 42 → mercado trending → EMA scanner evalúa señal
CI(14) >= 42 → mercado lateral → EMA scanner no genera señal (BB scanner domina)
```

**Futuro (sistema dual completo — pendiente de diseño):**
```
CI > 61.8 → BB scanner activo exclusivamente
CI < 42   → EMA scanner activo exclusivamente
CI 42-61.8 → transición → mantener modo previo (evitar flip-flop)
```

El flip-flop en zona de transición (CI oscilando entre 40-44) es un problema real.
**Propuesta (pendiente de implementar):** hysteresis — cambiar de modo solo si el CI
sale de la zona de transición por ≥ 3 velas consecutivas.

---

## Período: CI(14) es correcto para 15m

CI(14) en 15m = 3.5 horas de historia. Cubre una sesión de trading completa.
No se evaluaron alternativas CI(10) o CI(20) — CI(14) es el estándar de Dreiss y
funciona bien en los backtests. Sin evidencia para cambiar.

---

*Creado: 2026-06-01*
*Actualizado: 2026-06-01 — threshold 42 calibrado con datos reales*
