# Pendientes: Alineamiento Backtest vs Producción
**Última actualización:** 2026-06-08

---

## PENDIENTE 1 — Marker visual en chart: desplazado 1 vela

**Problema:**
El backtest detecta M1 en barra `i` usando lookahead (`rsi[i+1]` para confirmar pico).
Asigna `entryTs = sig.ts` = timestamp de la barra del pico.
En producción, M1 se confirma al CIERRE de barra `i+1` (cuando el motor ve RSI[i+1] < RSI[i]).

**Consecuencia visual:**
El marker de entrada en el chart de backtesting aparece UNA VELA ANTES de donde realmente
hubiera entrado el motor productivo. No afecta win rate, solo la visualización.

**Fix:**
En `scripts/backtesting-matrix/export-for-ui.ts`:
```typescript
// Antes
entryTs: sig.ts,

// Después
entryTs: sig.ts + 15 * 60_000,   // barra i+1 = donde producción confirmaría
```

Luego regenerar exports de los 15 símbolos.

**Prioridad:** Media — afecta feedback visual del trader, no la lógica del sistema.

---

## ~~PENDIENTE 2~~ — RESUELTO 2026-06-08 — M1 miss en caída brusca

**Problema detectado:** 2026-06-08 ETH SHORT
RSI estaba en 69.2 (subiendo). En la siguiente vela 15m bajó directo a 58.8 (−10.2pp).
Condición de detección en producción: `currentRsi >= 60 && currentRsi < prevRsi`.
Como 58.8 < 60, M1 no se detectó aunque hubo un pico claro.

**El backtest SÍ captura estos casos** (usa lookahead: `rNow > rNext`).
Esto crea una divergencia: backtesting ve el trade, producción no lo ejecuta.

**En este caso específico (ETH 2026-06-08):**
Fresh Gate también hubiera bloqueado (S1_1h BULL×2 = transición estructural).
Resultado final: el mismo. Pero en otros casos sin Fresh Gate activo, se perdería la entrada.

**Decisión pendiente:**
¿Capturar estos picos de caída brusca? Requiere:
```typescript
// Alternativa: si prevRsi >= 60 Y currentRsi < prevRsi → pico ocurrió aunque ya salió de zona
const isM1 =
  direction === 'SHORT'
    ? (currentRsi >= 60 && currentRsi < prevRsi)             // caída dentro de zona (actual)
      || (prevRsi >= 60 && currentRsi < prevRsi && state.m1RsiExtreme >= 60)  // salió de zona
    : (currentRsi <= 40 && currentRsi > prevRsi)
      || (prevRsi <= 40 && currentRsi > prevRsi && state.m1RsiExtreme <= 40);
```

**Riesgo:** Entrar en movimientos ya ejecutados (el precio ya se movió 10pp).
**Beneficio:** Capturar exhaustions reales que el backtest sí valida.

**Prioridad:** Baja — requiere backtestear el impacto antes de tocar producción.

---

## ESTADO DE ALINEAMIENTO (resumen)

| Componente | Estado |
|---|---|
| Lupa v3 scoring | ✅ Idéntico |
| Ajuste 1A threshold (Boost+2) | ✅ Idéntico |
| Detección M1 umbral base | ✅ Idéntico (≥60 SHORT / ≤40 LONG) |
| M1 en caída brusca | ⚠️ Backtest sí / Prod no (Pendiente 2) |
| Marker visual chart | ⚠️ 1 vela adelantado (Pendiente 1) |
| Fresh Gate | ✅ Equivalente |
| C0 clasificación S1 | ✅ Idéntico |
