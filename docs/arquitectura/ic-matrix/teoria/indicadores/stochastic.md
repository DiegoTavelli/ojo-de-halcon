# Stochastic Oscillator — Alternativa S2

**Autor:** George Lane (1950s)
**Período estándar:** %K(14, 3, 3) — 14 períodos, suavizado 3, señal 3

---

## Qué mide

El Stochastic mide la posición del cierre relativa al rango alto-bajo del período:

```
%K = (close - LL_n) / (HH_n - LL_n) × 100

close = precio de cierre actual
LL_n  = mínimo de los últimos n períodos
HH_n  = máximo de los últimos n períodos
```

Resultado: 0-100. Cerca de 100 = precio cerró cerca del máximo (fuerza compradora).
Cerca de 0 = precio cerró cerca del mínimo (fuerza vendedora).

**%D:** EMA simple de 3 períodos de %K (señal):
```
%D = SMA(3) de %K
```

---

## Zonas de referencia

| Zona | %K / %D | Interpretación |
|---|---|---|
| Sobrecompra | > 80 | Precio cerró cerca del máximo del rango |
| Neutral | 20-80 | Sin señal clara |
| Sobreventa | < 20 | Precio cerró cerca del mínimo del rango |

**En Elder Triple Screen (S2):**
- SHORT: %K > 80 (precio en sobrecompra del período intermedio = rebote agotándose)
- LONG: %K < 20 (precio en sobreventa del período intermedio = retroceso agotándose)

---

## Señales S2 en Triple Screen (Elder)

Elder menciona Stochastic como alternativa a Force Index para S2:

```
Para SHORT (S1 4h = BEAR):
  Stochastic 1h entra en sobrecompra (%K > 80) → rebote activo
  %K cruza hacia abajo desde zona sobrecompra → rebote terminado → ENTRAR SHORT
  Confirmar con %K cruzando %D hacia abajo dentro de zona OB

Para LONG (S1 4h = BULL):
  Stochastic 1h entra en sobreventa (%K < 20) → retroceso activo
  %K cruza hacia arriba desde zona sobreventa → retroceso terminado → ENTRAR LONG
```

---

## Algoritmo — implementación

```typescript
interface StochasticData {
  k: number[];  // %K raw
  d: number[];  // %D = SMA(3) de %K
}

function calcStochastic(
  candles:  Candle[],
  kPeriod = 14,
  dPeriod = 3,
): StochasticData {
  const n = candles.length;
  const k = new Array<number>(n).fill(NaN);
  const d = new Array<number>(n).fill(NaN);

  for (let i = kPeriod - 1; i < n; i++) {
    const slice = candles.slice(i - kPeriod + 1, i + 1);
    const hh = Math.max(...slice.map(c => c.h));
    const ll = Math.min(...slice.map(c => c.l));
    k[i] = hh !== ll ? (candles[i].c - ll) / (hh - ll) * 100 : 50;
  }

  // %D = SMA(dPeriod) de %K
  for (let i = kPeriod + dPeriod - 2; i < n; i++) {
    const slice = k.slice(i - dPeriod + 1, i + 1).filter(v => !isNaN(v));
    if (slice.length === dPeriod) {
      d[i] = slice.reduce((a, b) => a + b, 0) / dPeriod;
    }
  }

  return { k, d };
}
```

---

## Comparación Force Index vs Stochastic para S2

| Aspecto | Force Index | Stochastic |
|---|---|---|
| Incluye volumen | ✅ Sí (multiplicado por precio) | ❌ No |
| Detecta fuerza del movimiento | ✅ Directamente | Indirectamente (via rango) |
| Señal de timing | Cruce de cero | Cruce en zona OB/OS |
| Preferencia de Elder | ✅ Primaria | Secundaria |
| Interpretación visual | Menos intuitivo | Más intuitivo |
| Implementación | Requiere volumen | Solo OHLC |

**Recomendación:** Stochastic como primera aproximación (sin volumen). Force Index como
confirmador una vez que tengamos implementación de volumen robusta.

---

## Alineación con el sistema actual

Nuestro `rsiZone` captura conceptualmente lo mismo que Stochastic:
- `OB_APPROACH` / `PLATEAU_OB` ≈ Stochastic %K > 70 / > 80
- `OS_APPROACH` / `PLATEAU_OS` ≈ Stochastic %K < 30 / < 20

La diferencia es que RSI mide **velocidad del movimiento** (momentum) mientras Stochastic
mide **posición relativa** (dónde cerró dentro del rango). Son complementarios.

**Variable que aportaría:** `stoch_k_1h` añade información de "qué tan lejos está
el precio del mínimo del rango 1h" — diferente a "qué tan fuerte fue el movimiento (RSI)".
Potencialmente captura mejor el agotamiento del rebote en términos de estructura de precio.

---

## Estado en el sistema

| Componente | Estado |
|---|---|
| Algoritmo documentado | ✅ |
| Implementado en framework/indicators | ⬜ pendiente próxima sesión |
| En BarContext1h | ⬜ pendiente |
| Backtestado como variable en h98 | ⬜ pendiente |
