# Investigación — Ideas sin backtest todavía

> Todo lo que está aquí requiere validación empírica antes de implementar.
> Una vez backtestado, el ítem se mueve a ic-matrix.md con el resultado.

---

## I1 — RSI 1h direction como filtro adicional

**Idea:** usar la posición del RSI 1h relativa al midline 50 como bias para la dirección.
LONG solo si RSI 1h > 50 (momentum alcista). SHORT solo si RSI 1h < 50.

**Motivación:** caso AVAX 2026-05-26 — RSI 1h plató exactamente en 49.94 dos horas seguidas
sin superar 50 (resistencia clásica de downtrend según Wilder). Un LONG en ese momento
pasaría el gate actual (40-60) pero tiene sesgo bajista evidente.

**Propuesta de backtest:**
Comparar WR con gate actual (40-60 simétrico) vs gate direccional (LONG: RSI>50, SHORT: RSI<50).
Framework: `scripts/backtesting-matrix/tests/ic-matrix-rsi1h-direction.ts`

**Implementación estimada si valida:** modo soft primero (penalización score -1 si contra sesgo), luego hard post-30 trades.

---

## I2 — Early Entry 1h Failure Swing

**Idea:** entrar antes del toque de banda BB cuando el RSI 1h completa un failure swing.
Precio más favorable, SL más ajustado, señal más estructural que BB touch 15m.

**Condición SHORT:** RSI 1h Peak1≥50 → pullback → Peak2<Peak1 → rompe pullback → RSI<50.
**Condición LONG:** simétrico con trough1≤50, trough2>trough1, rompe rebound, RSI>50.

**Pendiente manual primero:** encontrar 3-5 casos en histórico donde hubiera funcionado
antes de gastar esfuerzo en backtest formal.

**Referencia:** `docs/arquitectura/pendientes/rsi-1h-direction-filter.md` (detalle completo)

---

## I3 — BTC Correlación Dinámica como factor en Lupa

**Idea:** calcular correlación Pearson rolling 20-30h entre retornos 1h del par y BTC.
Par muy pegado a BTC (corr≥0.80) con BTC en estructura contraria → penalizar o vetar.

**Por qué esperar:** necesitamos 30+ trades reales productivos para correlacionar
correlación dinámica con outcome real. Sin datos reales el backtest puede overfitear.

**Implementación estimada:** un fetch adicional de BTCUSDT 1h por ciclo scanner (ya disponible),
correlación O(N) por símbolo. Costo computacional bajo.

**Referencia:** `docs/arquitectura/pendientes/btc-correlation-dinamica.md` (diseño completo)

---

## I4 — M2 como señal de mayor convicción

**Idea:** M2 = segundo pico RSI más bajo que el primero (failure swing completo Wilder).
Estadísticamente más raro pero potencialmente mayor WR. Mapear a score automático 8+ → sizing $50.

**Pendiente:** no testeado con SL/TP real. Primero observar frecuencia en producción,
luego backtest con R:R real.

---

## I5 — Correlación BTC: validado como SIZING, no como GATE

**Resultado del backtest 2026-06-07:**
BTC RSI direction (SUBIENDO/PLANO/BAJANDO) se valida como **amplificador de sizing**, no como gate.
- SHORT+BTC BAJANDO: 77.3% WR (mejor)
- LONG+BTC SUBIENDO: 81.2% WR (mejor)
- Blanket gates: ratio <1.0, no tienen edge neto

**Estado:** arquitectura de sizing validada, pendiente de implementación → ver ic-matrix.md P1.
