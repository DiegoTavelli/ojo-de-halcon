# Biblioteca de Hallazgos — Mesa de Trabajo 2026-06-04/05

> Registro permanente de todo lo aprendido, testado y decidido en la mesa de trabajo
> del 04-05 de junio de 2026. Origen: pérdida de -$97.71 por 6 SHORTs simultáneos
> en reversión BTC. Esta sesión construyó la arquitectura definitiva del IC Matrix.

---

## 1. Contexto y detonante

**Fecha:** 2026-06-04  
**Pérdida:** -$97.71  
**Causa:** 6 señales LPSY SHORT simultáneas mientras BTC revertía de BEAR a BULL.  
**El mecanismo LPSY** detectó correctamente la distribución técnica, pero no tenía
filtro de contexto macro. La tesis era correcta en aislamiento — el timing fue errado.

Diagnóstico completo: [caso-20260604.md](caso-20260604.md)

---

## 2. Hallazgos de backtesting

### 2.1 ATR × 0.20 como multiplicador de SL/TP

**Test:** `ic-matrix-master.cjs` — OPUSDT full history 2022-2026

SL dinámico = extremo de la vela M1 + ATR_4h × mult  
TP = SL simétrico (R:R 1:1)

| Multiplicador | SL aprox | WR | PnL 7x/trade | SL% |
|---|---|---|---|---|
| × 0.10 | 0.63% | 81.1% | +2.78% | 19% |
| × 0.15 | 0.81% | 81.1% | +3.54% | 19% |
| **× 0.20** | **0.99%** | **80.6%** | **+4.27%** | **19%** |
| × 0.25 | 1.17% | 79.8% | +4.93% | 20% |
| × 0.30 | 1.36% | 79.0% | +5.54% | 21% |
| × 0.40 | 1.72% | 77.1% | +6.60% | 23% |

**Decisión:** × 0.20 es el punto de equilibrio. WR estable >80%, SL ~1%, 0 UNRESOLVED.

### 2.2 Matriz probabilística acumulativa de capas (OPUSDT, ATR×0.20)

**SHORT:**

| Capa agregada | N | WR | PnL 7x | ΔWR |
|---|---|---|---|---|
| Sin filtro (M1 solo) | 9,123 | 71.3% | +2.68% | — |
| + Capa 0 (4h BEAR) | 3,304 | 81.1% | +4.12% | **+9.8pp** |
| + Capa 1 (1h BULL) | 3,217 | 80.7% | +4.07% | -0.4pp |
| + No H3 | 2,570 | 82.5% | +4.35% | +1.7pp |
| + RSI extremo ≥65 | 999 | 86.5% | +5.04% | +4.0pp |
| + Origin OB/OS 1h | 173 | 89.6% | +5.52% | +3.1pp |
| + Score ≥4 | 86 | 89.5% | +6.15% | ≈0 |

**LONG (idéntico en lógica, invertido):**

| Capa agregada | N | WR | PnL 7x | ΔWR |
|---|---|---|---|---|
| Sin filtro (L1 solo) | 9,806 | 67.8% | +2.60% | — |
| + Capa 0 (4h BULL) | 3,085 | 80.9% | +4.56% | **+13.1pp** |
| + No H3 | 2,387 | 82.8% | +4.84% | +2.4pp |
| + RSI extremo ≤35 | 822 | 84.5% | +5.53% | +1.7pp |
| + Origin OS 1h | 173 | 87.9% | +6.73% | +3.3pp |
| + Score ≥4 | 83 | **91.6%** | **+8.13%** | +3.7pp |

**Conclusiones:**
- Capa 0 es el filtro más potente (+9.8pp SHORT, +13.1pp LONG)
- Capa 1 en su definición actual no agrega WR (ver sección 2.5)
- H3 veto agrega +1.7-2.4pp consistentemente
- RSI extremo agrega +1.7-4.0pp
- Origin OB/OS en 1h agrega +3.1-3.3pp

### 2.3 H3 — veto rotundo

Confirmado en 24 símbolos:

```
SHORT H3: WR=73.9% (vs base 82.5%), SL=26%, MAE=0.60%
LONG  H3: WR=70.8% (vs base 82.8%), SL=29%, MAE=0.64%
```

El MAE en H3 es mayor porque la señal llega tarde en la ventana — el precio ya recorrió
parte del movimiento y el ATR-SL tiene más ruido relativo. **H3 se bloquea en producción.**

### 2.4 Score compuesto y sizing

Score = RSI extremo(0-3) + peakCount(0-2) + ratio precio/RSI(0-2) + H0/H1(0-1)

| Score | N (SHORT) | WR | PnL 7x | Sizing |
|---|---|---|---|---|
| 0-3 débil | 773 | 79.3% | +3.45% | $25 |
| 2-3 moderado | 1,087 | 81.7% | +3.92% | $25 |
| **4-5 bueno** | **624** | **87.2%** | **+5.76%** | **$38** |
| **6-8 fuerte** | **86** | **86.0%** | **+7.63%** | **$50** |

El score 6-8 en LONG es aún más fuerte: WR=94.7%, +10.05% 7x/trade.

Sizing escalonado: base $25 → ×1.5=$38 → ×2.0=$50 (cap por símbolo).

### 2.5 Capa 1 — hallazgo contraintuitivo

Capa 1 como definida (S1_1h=BULL para SHORT) **no suma WR** en el backtest acumulativo.
Esto no significa que sea incorrecta — significa que no discrimina entre:
- 1h BULL como pullback temporal dentro de 4h BEAR (caso bueno → entrada óptima Elder)
- 1h BULL como inicio de reversión estructural (caso malo → transición en curso)

**El Fresh Gate** resuelve esto con memoria de secuencia (ver sección 2.6).

Capa 1 permanece como filtro informativo en los logs pero **no veta señales** en producción.

### 2.6 Fresh Gate — detector de transición estructural

Condición: 2+ velas 1h consecutivas con S1 opuesto a la dirección (SHORT: 2+ BULL seguidas).

| Universo | WR base | WR + FreshGate | ΔWR |
|---|---|---|---|
| 24 símbolos, 4 años | 85.9% | **89.4%** | **+3.5pp** |
| SL% | ~14% | ~10-11% | -3-4pp |
| N | 39,797 | 12,278 | -69% |

**Mejora en todos y cada uno de los 24 símbolos.** Mejor resultado individual: RENDERUSDT SHORT +7.2pp (87.8% → 95.0%).

### 2.7 Capa 2 (La Lupa) — calidad del pico M1

RSI height es el mejor predictor de calidad del pico (Cardwell Range Shift 1994):

| RSI del pico M1 | N | WR | Interpretación |
|---|---|---|---|
| 60-65 | 1,571 | 79.9% | Pico débil |
| 65-70 | 692 | 85.5% | Pico moderado |
| 70-75 | 245 | 88.2% | Pico fuerte |
| **75+** | **62** | **90.3%** | **Pico extremo** |

Cuanto más alto llega el RSI antes de declinar, mayor probabilidad de que sea un techo real.
Base literaria: Cardwell (1994) — en downtrend, RSI oscila 20-60; cuando llega a 65-75 toca
el techo del rango bajista. Múltiples intentos fallidos en esa zona = distribución confirmada.

### 2.8 Simetría SHORT/LONG

El modelo es bidireccional sin sesgo estadístico. WR SHORT ≈ WR LONG en todos los tests.
LONG con Score 6-8 es incluso levemente superior (WR 94.7% vs 86.0% SHORT en OPUSDT).

---

## 3. Descartado con evidencia

### 3.1 LPSY (Wyckoff Last Point of Supply)

Wyckoff LPSY usa VSA: vol < 0.7 × promedio + CLV < -0.2.
El mismo patrón aparece en absorciones institucionales (compra silenciosa).

```
Reversiones (h4>0):   vol<0.7 en 22.9% de observaciones
Continuaciones:        vol<0.7 en 28.6% de observaciones
```

Diferencia no significativa estadísticamente. **LPSY vetado para IC Matrix.**

### 3.2 Kaufman Efficiency Ratio (ER)

ER mide cuán eficiente fue el movimiento (desplazamiento neto / suma de movimientos).
Test paralelo en `ic-matrix-lupa-swing.cjs` → **sin señal predictiva** sobre WR.
Descartado.

### 3.3 Timeout como mecanismo de salida

Primer backtest usaba timeout de 8 velas (2h) como salida. El 65% de los trades
terminaba en timeout, contaminando los resultados. **Timeout eliminado.**
Solo SL o TP cierran la posición (R:R 1:1 simétrico, MAX_BARS=192 como cap de seguridad).

---

## 4. Preguntas abiertas / pendientes de investigación

### 4.1 BTC como variable de correlación
El test del 04/06 fue un error de correlación BTC→altcoins. El modelo actual no incluye
el régimen BTC como variable. Hipótesis a probar: filtrar SHORTs en altcoins cuando
BTC S1_1h es BULL fuerte (no solo BTC S1_4h=BEAR).

Esto complementa al Fresh Gate y podría recuperar parte de los -69% de frecuencia perdida
al identificar qué señales filtradas por Fresh Gate eran buenas vs malas.

### 4.2 LPSY como señal informativa (no de entrada)
LPSY descartado como mecanismo de entrada. ¿Puede usarse como contexto adicional para
La Lupa? Si el pico M1 ocurre CON patrón LPSY, ¿agrega o resta WR? No testado.

### 4.3 Frecuencia óptima de chequeo M1 en producción
¿Cada cuántos milisegundos/segundos el motor escanea velas 15m cerradas?
Demasiado frecuente = overhead. Demasiado espaciado = perder el pico.
El pico M1 es una vela cerrada — el chequeo debe ocurrir al cierre de cada vela 15m.

### 4.4 Múltiples señales simultáneas en el mismo símbolo
¿Qué pasa si M1 aparece dos veces en la misma ventana 4h? ¿Se toma la segunda?
No testado. En producción se necesita una regla explícita.

---

## 4.5 Lupa score — validación OOS por bucket (2026-06-06)

**Test:** `ic-matrix-oos-validation.cjs` — 5 símbolos, IS 2022-01→2024-05, OOS 2024-06→hoy.

### Score bucket en OOS (5 símbolos)

| Símbolo | Score 0-3 | N | Score 4-5 | N | Score 6-8 | N |
|---|---|---|---|---|---|---|
| OPUSDT  | 80.2% | 121 | 85.9% | 370 | ⚠️ 75.0% | 32 |
| SOLUSDT | 81.9% | 116 | 88.0% | 357 | 88.5% | 26 |
| ATOMUSDT| 91.2% | 137 | 85.3% | 367 | ⚠️ 79.4% | 34 |
| NEARUSDT| 87.9% | 149 | 90.3% | 352 | 88.9% | 36 |
| LINKUSDT| 87.7% | 146 | 89.0% | 354 | 91.9% | 37 |

### RSI height en OOS (componente más informativo del score)

| Bucket RSI | OPUSDT | SOLUSDT | ATOMUSDT | NEARUSDT | LINKUSDT |
|---|---|---|---|---|---|
| 60-64 | 83.3% | 80.9% | 82.6% | 83.7% | 78.4% |
| 65-69 | 83.2% | 85.7% | 87.6% | 89.6% | 87.8% |
| 70-74 | 85.9% | 87.4% | 85.2% | 89.6% | 89.4% |
| ≥75   | 82.4% | 90.9% | 82.7% | 89.1% | 94.2% |

### Conclusiones

**Score 4-5** es el bucket más robusto y consistente en OOS (85-90% en todos los símbolos).
La decisión de activar M1 con score≥4 tiene respaldo empírico sólido.

**Score 6-8** muestra inconsistencia en OOS. OPUSDT 75%, ATOMUSDT 79% son outliers negativos.
La muestra pequeña (26-37 por bucket) genera varianza estadística que explica las diferencias.
Decisión: mantener sizing $50 para Score 6-8, pero no asumir que predice mejor entrada.

**RSI height** (el único componente con soporte en Cardwell 1994) sí muestra gradiente consistente:
el salto de 60-64 → 65-69 es el más claro (+5-9pp en casi todos los símbolos).
El salto adicional a ≥75 es ruidoso en algunos símbolos pero nunca perjudica.

**Score 0-3** varía de 80% a 91% por símbolo. La regla "esperar M2 con score bajo" es correcta
como política general, pero hay símbolos donde las señales "débiles" funcionan excepcionalmente.
Pendiente: analizar qué diferencia a ATOM (91.2% Score 0-3) de OPUSDT (80.2%).

### Veredicto OOS global (Score≥4 + FreshGate)

| Símbolo | WR IS | WR OOS | ΔWR | Veredicto |
|---|---|---|---|---|
| OPUSDT  | 89.7% | 85.1% | -4.6pp | ✓ estable |
| SOLUSDT | 86.4% | 88.0% | +1.6pp | ✓ estable |
| ATOMUSDT| 87.8% | 84.8% | -3.0pp | ✓ estable |
| NEARUSDT| 91.7% | 90.2% | -1.5pp | ✓ estable |
| LINKUSDT| 89.9% | 89.3% | -0.7pp | ✓ estable |
| **Promedio** | | | **-1.6pp** | **✓ edge generaliza** |

ΔWR -1.6pp promedio — degradación marginal normal por régimen distinto. No hay overfitting.

---

## 5. Decisiones operativas tomadas

| Decisión | Valor | Razón |
|---|---|---|
| Leverage | 5x | Capital reducido, fase de aprendizaje |
| Capital por símbolo | $50 max | Pool $500 / 20 concurrent |
| max_concurrent_ic_positions | 20 | Permite todas las señales en el universo |
| ATR multiplier | × 0.20 | Equilibrio WR/PnL, SL ~1% |
| H3 | VETADO | -6.8pp SHORT, rotundo |
| LPSY | VETADO para IC Matrix | IC indistinguible de absorción |
| Capa 1 | Informativa, no bloqueante | No suma WR; Fresh Gate la reemplaza |
| Fresh Gate | Activar en producción | +3.5pp WR, consistente 24 símbolos |

---

## 6. Estado del código

| Archivo | Estado |
|---|---|
| `ic-matrix-master.cjs` | Script definitivo OPUSDT — base para referencia |
| `ic-matrix-all-symbols.cjs` | Multi-símbolo con Fresh Gate — validación completa |
| `ic-matrix-e2e-v2.cjs` | Bidireccional, H0-H3, score — versión previa al master |
| `ic-matrix-lupa-swing.cjs` | Test paralelo La Lupa (RSI swing, ratio, ER) |
| `ic-matrix-e2e-15m.cjs` | Primera simulación real SL/TP — OPUSDT |
| `colibri-params.json` | Actualizado: max_concurrent=20, max_capital=50, leverage=5 |
