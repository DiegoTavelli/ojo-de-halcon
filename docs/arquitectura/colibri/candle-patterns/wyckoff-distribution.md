# Wyckoff — Distribución y Detección de Techos

**Relevancia**: El Wyckoff Distribution Schematic es el framework más robusto para entender la estructura de techos. Todos nuestros patrones visuales son sub-eventos de este modelo.

---

## El Modelo de Distribución Wyckoff

Wyckoff describe cómo el "Composite Man" (el mercado, institucionales) distribuye sus posiciones al público retail antes de una caída. El proceso no es instantáneo — es una estructura de fases.

```
Precio
  ↑
  │         UTAD ←── techo falso (trampa para retail)
  │    BC ──────────────────────
  │   /   AR   SOW  LPSY  LPSY
  │  /   └──────────────────────
  │ /              distribución activa
  │/
  └──────────────────────────────→ tiempo
```

---

## Las 5 Fases (en 15m esto está comprimido a horas)

### Fase A — Parada del alza anterior
| Evento | Descripción | En 15m |
|---|---|---|
| **BC (Buying Climax)** | Vela de vol climax que marca el pico. Puede ser la misma que el techo o una cercana. | 1 vela + contexto |
| **AR (Automatic Reaction)** | Primera caída después del BC. Define el piso del rango de distribución. | 2-5 velas |
| **ST (Secondary Test)** | Re-test del BC en menor vol — confirma que el BC fue distribución. | 1-3 velas |

### Fase B — Construcción de la causa bajista
| Evento | Descripción |
|---|---|
| Precio oscila entre BC y AR | Múltiples ST's, UT's menores, la distribución continúa |
| Volumen generalmente decreciente en rallies | Los profesionales van vendiendo progresivamente |

### Fase C — El test final (la trampa)
| Evento | Descripción |
|---|---|
| **UTAD (Upthrust After Distribution)** | Spike por encima del BC que cae de vuelta — la "trampa" máxima. Activa stops de shorts y atrae compradores tardíos. Alta prioridad en nuestro sistema. |
| Duración: 1-2 semanas en daily | En 15m: 30min - 4 horas |

### Fase D — Caída confirmada
| Evento | Descripción |
|---|---|
| **SOW (Sign of Weakness)** | Caída fuerte que rompe el soporte del AR |
| **LPSY (Last Point of Supply)** | Rebote débil (bajo vol) antes de la caída grande — excelente punto de entrada SHORT |

### Fase E — Tendencia bajista
Precio abandona el rango y baja con fuerza. El trade ya está activo.

---

## Win Rate de la Estructura Completa

> **"El Wyckoff Distribution Schematic resuelve a la baja aproximadamente 65-70% del tiempo."**
> — Investigación cuantitativa sobre estructuras Wyckoff (TrendSpider, 2024)

---

## UTAD — El Patrón Más Importante para Nuestro Sistema

El UTAD (Upthrust After Distribution) es el equivalente exacto de nuestro **Patrón B + el contexto del RSI Failure Swing**.

**Características del UTAD:**
```
1. Precio rompe momentáneamente por encima del techo anterior (BC o resistencia)
2. Volumen: generalmente ALTO (atrae compradores)
3. Cierra: DENTRO del rango anterior (debajo del techo que rompió)
4. La siguiente vela confirma la caída
5. RSI típicamente forma el "peak2" del failure swing en este punto
```

**Detección algorítmica propuesta:**
```
utad_detected =
  high > prior_swing_high × 1.002        (rompe mínimamente por encima)
  AND close < prior_swing_high            (cierra dentro del rango)
  AND close_position ≤ 0.50              (cierra en la mitad inferior)
  AND volume_ratio ≥ 1.2                 (vol alto para atrapar compradores)
```

**Conexión con nuestro RSI Failure Swing:**
El UTAD generalmente coincide con el `peak2` del failure swing:
- peak1 = BC (Buying Climax)
- pullback = AR/ST (Automatic Reaction / Secondary Test)
- peak2 = UTAD
- CONFIRMED = caída por debajo del pivot = SOW

Esto valida que nuestro RSI pattern captura la estructura Wyckoff completa.

---

## Stopping Volume — Patrón de Confusión Frecuente

**No confundir con Buying Climax:**

| | Buying Climax | Stopping Volume |
|---|---|---|
| Volumen | Climax (≥2x) | Climax (≥2x) |
| Spread | Wide | Wide |
| Close | Medio (0.30-0.70) | Alto (≥0.70) |
| Significado | Distribución — profesionales venden | Compradores absorben — puede subir más |
| Señal | Bearish top | Neutral/Bullish |

**Implicación para nuestro sistema**: Si el peak1 del RSI tiene CLV > 0.40 + vol ≥ 2x → es potencialmente Stopping Volume → `requirePeak2 = true` (esperar confirmación). Ya capturado parcialmente por `scDetectedFromClv` con CLV > 0.50.

---

## Aplicación en 15m Crypto

Wyckoff fue diseñado para daily/weekly. En 15m el esquema se comprime dramáticamente:

| Wyckoff (daily) | 15m crypto equivalente |
|---|---|
| Fase B: semanas | 1-4 horas de lateralización |
| UTAD: días | 1-3 velas de spike |
| LPSY: días | 1-2 velas de rebote débil |

**Implicación práctica**: En 15m no esperamos la estructura completa Wyckoff. Lo que buscamos son los **eventos aislados** (BC, UTAD, LPSY) confirmados por el RSI failure swing.

**Investigación confirma aplicabilidad en crypto intraday:**
> "Traders apply Wyckoff schematics on intraday charts (5m/15m) while referencing higher timeframes for context. Cryptocurrency markets exhibit characteristics that make Wyckoff particularly applicable due to dominance of large holders."
> — Altrady, 2024

---

## Fuentes

- [TrendSpider — Wyckoff Distribution](https://trendspider.com/learning-center/chart-patterns-wyckoff-distribution/)
- [Wyckoff Analytics — Official Method](https://www.wyckoffanalytics.com/wyckoff-method/)
- [Altrady — Wyckoff Crypto Complete Guide](https://www.altrady.com/blog/cryptocurrency/wyckoff-method-crypto)
- [Gate.io — Definitive Guide Wyckoff](https://www.gate.com/crypto-wiki/article/the-definitive-guide-to-mastering-wyckoff-accumulation-and-distribution-trading-strategies-using-the-wyckoff-method-20260115)
- [DollarContext — Upthrusts in Trading](https://www.dollarcontext.com/tutorial-wyckoff-upthrust-concept/)
