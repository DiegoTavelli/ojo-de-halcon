# Macro Swing — Resultados del Backtest

**Fecha:** 2026-06-03  
**Script:** `macro-swing-bull-grisn-os.cjs`  
**Señal exacta:**
- Screen 1 (4h): MACD BULL — EMA13(4h) subiendo + MACD-hist(4h) subiendo
- Screen 2 (1h): CI14(1h) entre 50-62 + ADX14(1h) ≥ 20
- RSI (1h): RSI14(1h) ≥ 3 velas consecutivas en zona [28, 42]
- Dirección: LONG | SL: 1.5% | TP: 5% | Time stop: 24h

---

## Resultados globales (17 símbolos, 13 meses)

```
N total:      55 trades (4.2/mes)
TP:           37 (67%)
SL:            9 (16%)
TIME stop:     9 (16%)
WR (TP/dec):  80.4%
P&L total:    $2.880
P&L /mes:     $222
Avg hold:     10.0h
Capital:      $150 × 10x | WIN=$75 | LOSS=$22.50
```

## Kelly Criterion aplicado (para sizing óptimo)

```
WR = 0.804  |  Win/Loss ratio = 75/22.5 = 3.33

Kelly % = W - (1-W)/R = 0.804 - (0.196/3.33) = 0.804 - 0.059 = 74.5%
Half Kelly (recomendado en práctica) = 37.3% del capital total

Con capital de $500 base Pilar 2:
  Full Kelly: $372 por trade → demasiado agresivo, varianza brutal
  Half Kelly: $186 por trade → razonable pero riesgoso con N=55
  Quarter Kelly: $93 por trade → conservador, apropiado para piloto

Aplicar Quarter Kelly hasta tener N=100+ en producción.
```

## Top símbolos

```
NEAR:   6t | WR 100.0% | $35/mes  ← piloto primario
LDO:    8t | WR  83.3% | $34/mes  ← mayor N, buen WR
OP:     5t | WR 100.0% | $27/mes
TIA:    6t | WR  83.3% | $27/mes
AVAX:   3t | WR 100.0% | $17/mes
DOT:    3t | WR 100.0% | $17/mes
INJ:    5t | WR  75.0% | $17/mes
ATOM:   3t | WR 100.0% | $13/mes
```

## Alarmas a monitorear

**1. Concentración temporal — Abril 2026 tiene 27% de todos los trades**
```
2025-05:  3  2025-07:  3  2025-08:  9  2025-09:  4
2025-10:  2  2025-11:  2  2025-12:  3  2026-01:  3
2026-02:  1  2026-03:  7  2026-04: 15  2026-05:  3
```
Distribución desigual — Abril fue un régimen excepcional. Verificar en piloto si el sistema
sigue funcionando fuera de condiciones especiales de mercado.

**2. Patrón en los 9 SL (señal de ajuste potencial)**
```
SOLUSDT  SL: CI=50.5, ADX=24.0, RSI=41.0, streak=4  ← RSI al techo del plateau
LINKUSDT SL: CI=52.6, ADX=31.7, RSI=40.1, streak=9  ← RSI al techo del plateau
APTUSDT  SL: CI=52.3, ADX=41.4, RSI=40.4, streak=14 ← ADX muy alto (41.4)
ARBUSDT  SL: dos casos, WR 33% → símbolo débil para esta señal
```

RSI en 39-42 (tope del plateau [28,42]) → señal más débil (ya casi saliendo del oversold)
ADX > 35 → trend muy fuerte, puede seguir en contra del LONG esperado

**Variantes a probar (ver `macro-swing-variants.cjs` — pendiente):**
```
Variante A: RSI upper bound 42 → 40 (excluir RSI 40-42)
Variante B: ADX máximo 35 (excluir trends muy fuertes)
Variante C: ambas combinadas
Objetivo: ¿sube WR? ¿cae demasiado el N?
```

## Hoja de ruta piloto productivo

```
ANTES DEL PILOTO:
1. [ ] Correr variantes RSI ≤ 40 y ADX ≤ 35
2. [ ] Verificar distribución temporal de Abril 2026 (¿qué pasó?)
3. [ ] Confirmar que NEAR, OP, TIA tienen señales distribuidas en múltiples meses

PILOTO (30 días):
4. [ ] 1 símbolo: NEAR (100% WR, mejor distribución temporal)
5. [ ] Capital: $100 (Quarter Kelly conservador)
6. [ ] Registro manual de cada entrada: CI14, ADX14, RSI, streak al momento
7. [ ] Comparar WR real vs backtest 80.4%

ESCALA:
8. [ ] Si WR real ≥ 65% en 10+ trades → agregar LDO + TIA
9. [ ] Si WR real < 60% → revisar si algo cambió en el régimen de mercado
```

---

*Script: `macro-swing-bull-grisn-os.cjs`*  
*Variantes pendientes: `macro-swing-variants.cjs`*
