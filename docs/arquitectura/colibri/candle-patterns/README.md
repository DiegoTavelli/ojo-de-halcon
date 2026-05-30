# Candle Patterns en Techos — Documentación

**Origen**: Análisis visual de 8 picos de AVAX 15m (mayo 2026) + investigación en literatura VSA / Wyckoff / Candlestick japonés.
**Propósito**: Base de conocimiento para eventualmente construir un socket de detección de patrones de precio complementario al RSI Failure Swing.
**Estado**: Investigación completada. No implementado. Pre-diseño.

---

## Índice

| Archivo | Contenido |
|---|---|
| [vsa-framework.md](vsa-framework.md) | VSA: definiciones, fórmulas algorítmicas, scores, fuentes |
| [wyckoff-distribution.md](wyckoff-distribution.md) | Wyckoff: distribución, fases A-E, UTAD, win rates |
| [japanese-candlestick.md](japanese-candlestick.md) | Patrones japoneses validados: win rates y condiciones |
| [patron-map.md](patron-map.md) | Mapa: nuestros 6 patrones ↔ literatura (VSA + Wyckoff + japonés) |
| [open-questions.md](open-questions.md) | Preguntas abiertas, hipótesis a validar, próximos pasos |

El análisis de observación original (los 8 casos de AVAX) vive en [../candle-pattern-peaks.md](../candle-pattern-peaks.md).

---

## Resumen Ejecutivo

### Lo que encontramos

Los 6 patrones identificados visualmente en AVAX tienen **nombre y validación en la literatura**:

| Nuestro Patrón | Nombre en literatura | Win rate documentado |
|---|---|---|
| A — Proporcional + ruptura low | "No Supply" (VSA) | No documentado aislado |
| B — Wick Rejection + BB | "Upthrust" (Wyckoff) | 65-70% (distribución) |
| C — Cobertura verde grande | "Bearish Engulfing" (japonés) | 65-75% |
| D — Vela de lucha | "Doji de resistencia" / "No Demand" (VSA) | Variable |
| E — Absorción CLV engañoso | "Buying Climax" (VSA) | N/A aislado, señal fuerte |
| F — Spike aislado | "Buying Climax" (VSA) extremo | Señal máxima: 4/4 pts |

### Lo que ya tenemos implementado

**Nuestro sistema ya captura parte de esto:**
- CLV < -0.2 en peak1 → ya suma score en `clv-peak-confirm.condition.ts`
- CLV > 0.5 en peak1 (SC) → ya fuerza `requirePeak2` via `scDetectedFromClv`
- Vol ≥ 2x en peak → ya cuenta en `vol-ob-aggressive.condition.ts`
- Vol < 0.8x en peak → ya cuenta en `bid-withdrawal.condition.ts`

Los patrones japoneses de multi-vela (C, D, E) no están implementados.

### Hallazgo clave de la investigación

**Contradicción en "Buying Climax"** — dos definiciones opuestas en la literatura:
- MarketCalls (interpretación clásica): close > 70% del rango = climax = bullish signal erróneo
- ATAS / Wyckoff (interpretación VSA profunda): close en el MEDIO = distribución real = profesionales vendiendo EN el climax

La segunda definición es la correcta para detección de techo:
→ **Vol climax (≥2x) + CLV medio (0.2–0.6) = distribución confirmada** (lo que parece alcista pero no lo es)
→ **Vol climax + CLV alto (>0.7) = Stopping Volume** (los compradores ganaron esta vela, puede continuar)

Esta distinción es crítica y no estaba en nuestro sistema original.

---

## Conexión con Sistema Actual

```
RSI Failure Swing (existente)
  └── peak1 detectado
        └── peak1-quality socket (existente)
              ├── vol-ob-aggressive   ← captura Patrón F (spike) parcialmente
              ├── bid-withdrawal      ← captura Patrón A (no supply) parcialmente
              └── clv-peak-confirm    ← captura Patrón B (wick) parcialmente

              [PENDIENTE] candle-pattern socket
              ├── buying-climax       ← Patrón F + E (spike + absorción)
              ├── upthrust            ← Patrón B (wick + BB)
              ├── engulfing           ← Patrón C (cobertura)
              └── struggle-candle     ← Patrón D (vela de lucha)
```

*Creado: 2026-05-30*
