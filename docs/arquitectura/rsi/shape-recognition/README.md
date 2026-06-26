# RSI Shape Recognition — Investigación y Arquitectura

## Por qué existe esta carpeta

El sistema IC Matrix detecta picos RSI (Failure Swing) pero trata cada pico como un
evento aislado. Dos picos al mismo nivel RSI (ej. 55) tienen WR radicalmente diferente
según el "dibujo" que el RSI estaba haciendo antes y después de ese pico.

**El problema concreto que motivó esto (ENAUSDT 2026-06-25):**
- RSI flushó de 62.5 a 45 en 7 velas (evento genuino de sobreventa)
- Rebotó a 51.2 en 2 velas
- El sistema vio un "pico en CIMA" y entró SHORT
- Pero el RSI estaba subiendo desde oversold — era un rebote, no distribución
- SL hit al continuar subiendo

El fix parche (chequear min RSI últimas N velas) **no funcionó** en backtest:
WR de señales "vetadas" ≈ baseline (96.1% vs 96.3%). Las señales malas se diluyen
estadísticamente porque la mayoría de los picos sí son distribución legítima.

La solución estructural: entender la **forma completa** del RSI como un lenguaje,
no como valores puntuales.

---

## Documentos en esta carpeta

| Archivo | Contenido |
|---|---|
| [01-zigzag-pivots.md](01-zigzag-pivots.md) | Algoritmo ZigZag: detección de picos y valles en RSI |
| [02-trajectory-classification.md](02-trajectory-classification.md) | De dónde viene el RSI: FROM_ABOVE vs FROM_BELOW |
| [03-shape-vocabulary.md](03-shape-vocabulary.md) | Vocabulario de formas: V, U, W, M, descending peaks, ascending valleys |
| [04-velocity-acceleration.md](04-velocity-acceleration.md) | Velocidad y aceleración del RSI (Delta-RSI) |
| [05-divergence-detection.md](05-divergence-detection.md) | Divergencia RSI/precio: algoritmo canónico |
| [06-sequence-patterns.md](06-sequence-patterns.md) | Secuencias de pivotes como lenguaje: HP/LP/HV/LV |
| [07-aplicacion-ic-matrix.md](07-aplicacion-ic-matrix.md) | Cómo aplicar todo esto al IC Matrix específicamente |

## Fuentes principales

- **ZigZag**: `jbn/ZigZag` (PyPI), LuxAlgo documentation
- **Peak detection científica**: `scipy.signal.find_peaks`, `erdogant/findpeaks`
- **RSI Divergence**: `SpiralDevelopment/RSI-divergence-detector` (PyPI), `NotLazyBear` (TradingView)
- **Delta-RSI**: `tbtkg` (TradingView), Sofien Kaabar (Medium)
- **Estadísticas de patrones**: Bulkowski (thepatternsite.com)
- **Market structure + RSI**: MQL5 "From Novice to Expert: Trading the RSI with Market Structure Awareness"
