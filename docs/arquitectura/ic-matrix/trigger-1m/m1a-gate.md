# M1A Gate — Análisis del gate de confirmación RSI 1m

> Investigación: 2026-06-28 | Conclusión: producción actual es óptima, no modificar.

---

## El mecanismo M1A en producción

```
RSI peak ≥60 SHORT / ≤40 LONG en vela 15m cerrada → m1Idx
RSI cae ≥5pp desde el pico en la vela siguiente → WATCHING_FRESH_DROP

pivotRsi = RSI en la vela del PICO (m1Idx) — ej: 65.3pp
invalidationLevel = pivotRsi

Gate actual en trigger:
  RSI_fresco > pivotRsi + 0pp → CANCELLED  (cancelTol=0)
  RSI_fresco ≤ pivotRsi - 0pp → ENTER      (entryBuf=0)
```

**Diferencia clave vs CIMA:** el pivot de M1A es el pico mismo (≥60pp), no el drop.
El pico ya es extremo — cuando RSI cae bajo 60pp ya está confirmando dirección.

---

## Matriz evaluada

**Parámetros barridos:**

| Eje | Valores |
|---|---|
| cancelTolerance | 0(PROD), 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 4.0 pp |
| entryBuffer | 0(PROD), 0.5, 1.0, 1.5, 2.0, 2.5, 3.0 pp |

Período: 90 días OOS. Símbolos: SOLUSDT, ETHUSDT, XRPUSDT.

---

## Resultados (tabla Δ sobre producción)

### SOLUSDT — WR producción: 78.0% (n=703)

```
entryBuf\cancelTol   PROD    0.5pp    1pp    1.5pp    2pp   2.5pp    3pp    4pp
PROD                 +0.0    +0.1    +0.4    +0.6    +0.7   +0.9    +0.9   +0.9
0.5pp                -0.4    -0.3    +0.1    +0.2    +0.5   +0.6    +0.6   +0.6
1pp                  -1.0    -1.0    -0.7    -0.8    -0.6   -0.4    -0.4   -0.7
1.5pp                -2.5    -2.5    -2.0    -2.2    -2.1   -2.0    -2.0   -2.4
```

Canceladas en PROD: 53 | WR_canceladas: **71.7%** (< WR gate 78.0% → el gate no filtra mal)

### ETHUSDT — WR producción: 72.5% (n=721)

```
entryBuf\cancelTol   PROD    0.5pp    1pp    1.5pp    2pp   2.5pp    3pp    4pp
PROD                 +0.0    -0.2    +0.3    +0.5    +0.7   +0.8    +0.6   +0.7
0.5pp                -0.7    -0.8    -0.4    -0.1    -0.1   +0.1    -0.1   -0.1
1pp                  -1.5    -1.4    -1.0    -0.6    -0.5   -0.3    -0.5   -0.5
```

Canceladas en PROD: 54 | WR_canceladas: **72.2%** (≈ WR gate → filtrado neutral)

### XRPUSDT — WR producción: 77.7% (n=712)

```
entryBuf\cancelTol   PROD    0.5pp    1pp    1.5pp    2pp   2.5pp    3pp    4pp
PROD                 +0.0    +0.3    +0.6    +0.7    +0.7   +0.7    +0.7   +0.8
0.5pp                -0.6    -0.4    -0.1    +0.0    +0.1   +0.1    +0.2   +0.3
1pp                  -1.5    -1.2    -0.9    -0.8    -0.7   -0.7    -0.5   -0.4
```

Canceladas en PROD: 51 | WR_canceladas: **82.4%** (> WR gate — las canceladas son buenas)

---

## Conclusión

**Producción actual (cancelTol=0, entryBuf=0) es la configuración óptima para M1A.**

Razones:

1. **entryBuffer siempre empeora.** Cada fila hacia abajo es negativa en los tres símbolos.
   El pico M1A ≥60pp ya es extremo — exigir que caiga más antes de entrar hace perder
   señales que ya venían bien encaminadas.

2. **cancelTolerance mejora apenas (+0.7-0.9pp máximo)** con rango muy amplio (hasta 4pp).
   La magnitud no justifica modificar producción — el ruido es mayor que el beneficio.

3. **XRP muestra el caso más revelador:** WR_canceladas=82.4% > WR_gate=77.7%.
   Eso significa que el cancelTol=0 actual está filtrando señales que hubieran sido buenas.
   Abrir a cancelTol=4pp recupera ese 0.8pp — pero la magnitud es mínima.

4. **Cobertura del 93%:** M1A ya entra en el 93% de sus señales con cancelTol=0.
   El gate casi no filtra nada — porque el pico extremo (≥60pp) ya es una barrera fuerte.

**Comparación M1A vs CIMA:**

| | M1A | CIMA |
|---|---|---|
| Pivot | Pico RSI (≥60) | Drop RSI (~53 después de caída 5pp) |
| cancelTol=0 entra en | 93% de señales | ~18% de señales |
| Mejora disponible con gate | +0.8pp máx | +10.3pp promedio |
| entryBuffer | **empeora** | mejora (+0.5pp) |
| Decisión | No modificar | Implementado (2.5pp/0.5pp) |

**Por qué la diferencia:** en CIMA el pivot es la zona media (53pp), fácil de recuperar.
En M1A el pivot es el pico extremo (65pp) — el RSI casi nunca vuelve a subir sobre 65pp
después de haber caído, entonces el cancelTol=0 ya es una barrera efectiva y basta.

---

## Script de validación

```bash
cd scripts/backtesting-matrix
../motor/node_modules/.bin/ts-node --transpile-only trigger-1m/tests/m1a-gate-matrix.ts
```

*Investigación: 2026-06-28. No implementar cambios — producción actual es óptima.*
