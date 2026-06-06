# Fresh Gate — Detector de Transición Estructural 4h

## Estado: VALIDADO ✅ — pendiente implementación en producción

**Fecha de validación:** 2026-06-05  
**Símbolos validados:** 24 (todo el universo productivo)  
**Script:** `scripts/backtesting/pilar2-direccional/ema-bb-compare/ic-matrix-all-symbols.cjs`

---

## Problema que resuelve

El modelo usa la última vela 4h **cerrada** para determinar S1_4h. Hay un lag estructural:
cuando la 4h está a mitad de flip (ej: venía BEAR pero la nueva vela 4h ya es BULL), el
modelo sigue viendo S1=BEAR y emite señales SHORT que van en contra del movimiento real.

Este fue el mecanismo del error del 04-06-2026: 6 SHORTs simultáneos durante una
reversión BTC→BULL donde la 4h cerrada aún mostraba BEAR.

---

## Mecanismo

```
Condición de bloqueo (para SHORT):
  Las últimas 2+ velas 1h consecutivas tienen S1_1h = BULL

Interpretación:
  Si el 1h lleva 2+ horas seguidas en BULL dentro de una 4h "BEAR",
  la 4h está en proceso de flip estructural.
  No es un pullback temporal (Elder) — es una reversión en curso.

Para LONG: simétricamente, bloquear si 2+ velas 1h consecutivas = BEAR.
```

---

## Por qué 2+ consecutivas y no 1

Con 1 vela BULL, puede ser el pullback normal de Elder → no bloquear.
Con 2+ consecutivas BULL, el momentum 1h ya es sostenido → probable transición.

La distinción es clave: Capa 1 valida "1h BULL" como positivo (pullback → entrada óptima).
Fresh Gate veta "2+ 1h BULL seguidas" como negativo (transición → no entrar).

---

## Resultados de validación — 24 símbolos

| Símbolo | WR base (Modo A) | WR + Fresh Gate (Modo B) | ΔWR |
|---|---|---|---|
| SOLUSDT | 86.1% | 89.1% | +3.0pp |
| NEARUSDT | 87.3% | 90.8% | +3.5pp |
| ATOMUSDT | 86.6% | 90.2% | +3.5pp |
| INJUSDT | 86.7% | 89.6% | +2.9pp |
| LINKUSDT | 85.8% | 88.9% | +3.0pp |
| PENDLEUSDT | 86.3% | 89.9% | +3.5pp |
| AVAXUSDT | 86.1% | 87.6% | +1.6pp |
| DOTUSDT | 85.9% | 88.9% | +3.1pp |
| SUIUSDT | 85.3% | 89.9% | +4.6pp |
| APTUSDT | 85.2% | 89.2% | +4.1pp |
| OPUSDT | 85.0% | 89.4% | +4.4pp |
| ARBUSDT | 85.1% | 91.2% | +6.1pp |
| WLDUSDT | 86.2% | 87.9% | +1.8pp |
| SEIUSDT | 86.0% | 87.0% | +0.9pp |
| LDOUSDT | 87.1% | 91.1% | +3.9pp |
| RUNEUSDT | 83.3% | 88.3% | +5.0pp |
| TIAUSDT | 84.8% | 90.6% | +5.8pp |
| ENAUSDT | 87.0% | 89.4% | +2.4pp |
| JUPUSDT | 87.6% | 89.6% | +2.1pp |
| WIFUSDT | 84.2% | 89.0% | +4.8pp |
| BNBUSDT | 86.6% | 90.4% | +3.8pp |
| 1000PEPEUSDT | 84.6% | 87.4% | +2.8pp |
| RENDERUSDT | 87.8% | 93.4% | +5.6pp |
| STRKUSDT | 85.4% | 89.0% | +3.6pp |
| **PROMEDIO GLOBAL** | **85.9%** | **89.4%** | **+3.5pp** |

**El fresh gate mejora WR en los 24 símbolos sin excepción.**

---

## Costo: frecuencia

Fresh Gate filtra ~69% de las señales (39,797 → 12,278 históricas en 4 años).

```
Sin fresh gate:  ~10-11 señales/día entre 24 símbolos
Con fresh gate:  ~3-4 señales/día entre 24 símbolos

Con más símbolos en el futuro la frecuencia escala sin perder calidad.
Agregar 24 símbolos más → 6-8 señales/día con WR≥89%.
```

Este costo es aceptable en la fase actual: pool $500, leverage 5x, aprendizaje con datos reales.

---

## Implementación en producción

### Lógica a agregar en colibri.service.ts

```typescript
// En receiveIcEntry() antes de emitir señal:
function isFreshGateBlocked(symbol: string, direction: 'SHORT' | 'LONG'): boolean {
  // Obtener las últimas 2 velas 1h cerradas
  const last2h = getLast2Closed1hCandles(symbol);
  const flipTarget = direction === 'SHORT' ? 'BULL' : 'BEAR';
  
  // Bloquear si ambas velas 1h tienen S1 opuesto a la dirección
  return last2h[0].s1 === flipTarget && last2h[1].s1 === flipTarget;
}
```

### Fuente de datos

Las velas 1h se calculan en tiempo real con la misma fórmula `buildContextMap()` del backtest:
```
S1_1h = BEAR si EMA13_1h slope < 0 Y MACD_hist_1h < 0 (ambos declinando)
S1_1h = BULL si EMA13_1h slope > 0 Y MACD_hist_1h > 0 (ambos subiendo)
S1_1h = NEUTRAL en cualquier otro caso
```

### Frecuencia de chequeo

El check ocurre al momento de evaluar una señal M1 entrante. No requiere polling adicional
— se consultan los datos 1h que ya el motor mantiene para Capa 0/1.

---

## Relación con Capa 1

| | Capa 1 (S1_1h=BULL) | Fresh Gate (2+ BULL consecutivas) |
|---|---|---|
| 1 vela 1h BULL | ✅ Pasa (pullback óptimo) | ✅ No bloquea (puede ser Elder) |
| 2+ velas 1h BULL | ✅ Pasa (Capa 1 es por vela) | ❌ Bloquea (transición estructural) |
| Interpretación | "Estoy en el rally" | "El rally ya es tendencia" |

Fresh Gate no reemplaza Capa 1 — la complementa con memoria de secuencia.

---

## Referencias

- Caso real de activación: [caso-20260604.md](caso-20260604.md) — 04/06/2026, 6 SHORTs en reversión BTC
- Test completo: `scripts/backtesting/pilar2-direccional/ema-bb-compare/ic-matrix-all-symbols.cjs`
