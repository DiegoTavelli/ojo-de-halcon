# IC Matrix — Fundamento Teórico

Este directorio contiene la base intelectual del sistema IC Matrix:
qué dice la literatura, cómo la adaptamos, y qué descubrimos nosotros.

## Estructura

| Documento | Contenido |
|---|---|
| [elder-triple-screen-aplicado.md](elder-triple-screen-aplicado.md) | Cómo Elder mapea a nuestro S1/S2/S3 y los gaps identificados |
| [regime-classifier.md](regime-classifier.md) | CI + ADX + Cardwell — clasificación de régimen de mercado |
| [variables-por-capa.md](variables-por-capa.md) | Lista completa de variables S1/S2/S3 para el backtesting |
| [indicadores/force-index.md](indicadores/force-index.md) | Force Index — S2 real de Elder (precio × volumen) |
| [indicadores/stochastic.md](indicadores/stochastic.md) | Stocástico — alternativa S2 y comparador |

## Documentos base (compartidos con Colibrí)

- [RSI + Cardwell](../../colibri/indicadores/rsi-cardwell.md) — base del trigger S3
- [Elder Triple Screen general](../../colibri/indicadores/elder-triple-screen.md) — marco conceptual original
- [Choppiness Index](../../colibri/indicadores/choppiness-index.md) — CI como detector de régimen

## Estado del conocimiento — resumen rápido

### Lo que está validado
- **S1 (4h MACD impulso):** OOS validado, alineación macro funciona
- **S3 (15m Failure Swing RSI):** WR 85-88% OOS con gates completos (h50-h75)
- **CI > 62 + ADX < 25 = LATERAL:** thresholds Fibonacci, respaldados por literatura
- **Cardwell range rules:** RSI 1h no supera 60 en régimen BEAR → valida PLATEAU_OB

### Lo que está en revisión
- **S2:** implementado como clasificador de régimen (CI+ADX), no como timing de retroceso (Force Index)
- **IC_TABLES:** valores calculados con retornos 4h crudos — no con outcomes Failure Swing → inválidos
- **Threshold CI < 50 para TRENDING:** literatura usa < 38.2 (Fibonacci) — nuestro umbral es más permisivo

### Lo que es investigación original (sin backing externo)
- `PLATEAU_OB/OS`: RSI 1h en zona 58-72 por 3+ barras como agotamiento — heurística original
- `barsInS1`: duración del régimen actual como predictor de calidad — sin paper publicado
- `rsi4hDelta`: momentum del RSI macro — no documentado en literatura

→ Ver hallazgos completos: [MESA-DE-TRABAJO-2026-06-30.md](../../../backtesting-matrix/MESA-DE-TRABAJO-2026-06-30.md)
