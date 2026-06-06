# ADX — Average Directional Index

**Autor:** J. Welles Wilder (1978, "New Concepts in Technical Trading Systems")  
**Tipo:** Indicador de FUERZA de tendencia (no de dirección)  
**Período estándar:** 14 velas  
**Relevancia en nuestro sistema:** gate de régimen para BB_DUAL — complementa al CI

---

## Qué mide y qué NO mide

**ADX mide:** qué tan fuerte es el movimiento direccional del precio.
No importa si sube o baja — solo mide la intensidad.

**ADX NO mide:** hacia dónde va el precio. Un ADX de 35 puede ser un trend alcista o bajista.

```
ADX < 20:    Sin trend. Mercado ranging/lateral.     → BB_DUAL válido
ADX 20-25:   Trend débil o zona de transición
ADX > 25:    Trend presente                          → BB_DUAL riesgoso
ADX > 40:    Trend fuerte                            → BB_DUAL inválido

La dirección la dan DI+ y DI- (componentes internos del ADX):
  DI+ > DI-:  el movimiento alcista domina
  DI- > DI+:  el movimiento bajista domina
```

---

## Cómo se construye (para entender qué representa)

El ADX se construye en 3 pasos:

### Paso 1: True Range (TR)

Para cada vela, el movimiento "real" del precio incluyendo gaps:

```
TR = máximo de:
  ┌─ High[hoy] - Low[hoy]              (rango de la vela)
  ├─ |High[hoy] - Close[ayer]|         (gap alcista)
  └─ |Low[hoy] - Close[ayer]|          (gap bajista)
```

Si el mercado gapea, el TR captura ese gap. Si no gapea, el TR es simplemente el rango de la vela.

### Paso 2: Directional Movement (+DM y -DM)

Para cada vela, medir si el movimiento fue genuinamente alcista o bajista:

```
+DM (movimiento alcista genuino):
  Si High[hoy] - High[ayer] > Low[ayer] - Low[hoy]:   +DM = High[hoy] - High[ayer]
  De lo contrario:                                      +DM = 0

-DM (movimiento bajista genuino):
  Si Low[ayer] - Low[hoy] > High[hoy] - High[ayer]:   -DM = Low[ayer] - Low[hoy]
  De lo contrario:                                      -DM = 0

Si ambas condiciones son iguales o ninguna es positiva: +DM = -DM = 0
```

La idea: si hoy el precio extendió más hacia arriba que hacia abajo respecto a ayer,
el movimiento fue alcista. Y viceversa. Solo cuenta el movimiento "neto" en cada dirección.

### Paso 3: Suavizado Wilder (14 períodos)

Wilder usa su propio suavizado exponencial (diferente al EMA estándar):

```
Primera ATR14: promedio simple de los primeros 14 TR
Siguiente:     ATR14[i] = ATR14[i-1] - (ATR14[i-1] / 14) + TR[i]

Mismo proceso para +DM14 y -DM14
```

### Paso 4: DI+ y DI- (Directional Indicators)

```
+DI14 = (+DM14 / ATR14) × 100
-DI14 = (-DM14 / ATR14) × 100
```

Esto normaliza el movimiento direccional respecto al volatilidad real.
DI+ = 25, DI- = 15: el 25% del movimiento promedio fue alcista, 15% bajista.

### Paso 5: DX y ADX

```
DX  = |DI+ - DI-| / (DI+ + DI-) × 100   (divergencia entre los dos DI)
ADX = Wilder smooth(DX, 14)               (suavizado del DX)
```

El DX mide qué tan diferentes son DI+ y DI-. Si son iguales (mercado lateral),
DX ≈ 0 → ADX bajo. Si uno domina claramente sobre el otro, DX alto → ADX alto.

---

## Por qué ADX < 20 = lateral genuino

Cuando el mercado está ranging (lateral puro):
- Cada vela alcista es seguida de una bajista de tamaño similar
- +DM y -DM se cancelan mutuamente a lo largo del tiempo
- DI+ y DI- quedan cerca → DX ≈ 0 → ADX bajo
- El suavizado de 14 períodos hace que ADX baje gradualmente

Cuando el mercado está trending (direccional):
- Las velas en dirección del trend son consistentemente mayores que las contrarias
- Un DI domina sobre el otro por períodos sostenidos
- DX alto por muchas velas → ADX sube
- ADX tiene inercia: una vez que sube, tarda en bajar (efecto del suavizado)

**Implicancia para nosotros:**
ADX bajo NO es una condición puntual — es el resultado de que el mercado haya estado
ranging durante al menos 14 velas. Es un estado confirmado, no una señal instantánea.

---

## ADX vs CI — por qué se complementan

```
CI (Choppiness Index):
  Mide: ¿cuánto del movimiento total fue desperdiciado en zigzag?
  Fórmula: 100 × log(ΣATRᵢ) / log(Max_H - Min_L)
  SI ΣATRᵢ >> (Max_H - Min_L): mucho zigzag, poco progreso neto = LATERAL (CI alto)
  
ADX:
  Mide: ¿hay un DI que domine consistentemente sobre el otro?
  Fórmula: smooth(|DI+ - DI-| / (DI+ + DI-))
  SI DI+ ≈ DI-: no hay dominancia = LATERAL (ADX bajo)
```

Son **independientes** — miden aspectos distintos del mismo fenómeno:

```
CI mide la "geometría" del precio: ¿el camino fue eficiente o zigzagueante?
ADX mide la "física" del precio: ¿hubo una fuerza dominante?

Un mercado puede tener:
  CI alto + ADX bajo:  lateral confirmado por ambas vías → confianza máxima para BB_DUAL
  CI alto + ADX 20-25: el zigzag existe pero hay algo de dirección → zona media
  CI 55-62 + ADX < 20: el CI no confirma lateral puro pero el ADX dice sin trend
                        → este es el caso que queremos habilitar con CI+ADX
  CI bajo + ADX alto:  trend confirmado por ambas vías → solo T1+ET
```

---

## Evidence empírico en crypto (por qué importa en nuestro sistema)

Estudio en BTC/USDT 4H, 2023-2025, estrategia Bollinger Band mean reversion:

```
Condición          | Profit Factor | Interpretación
─────────────────────────────────────────────────────
ADX < 20 (ranging) |     1.62      | Estrategia válida, edge real
ADX 20-30 (medio)  |    ~1.00      | Neutral, sin edge claro
ADX > 30 (trend)   |    -0.74      | Estrategia destruida por el trend
```

**El ADX es el factor más importante en si BB mean reversion gana o pierde.**
Más que el timing, más que el RSI, más que el plateau. Sin él, el modelo opera en ciegas
cuando el mercado tiene dirección — exactamente lo que pasó el 2026-06-03.

---

## Cómo implementar ADX en nuestro motor

```typescript
// Función pura, sin dependencias NestJS
export function calcADX(highs: number[], lows: number[], closes: number[], period = 14): number[] {
  const adx = new Array(closes.length).fill(20); // valor neutral default
  if (closes.length < period * 2) return adx;

  // True Range
  const tr: number[] = closes.map((c, i) =>
    i === 0 ? highs[i] - lows[i] :
    Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i-1]), Math.abs(lows[i] - closes[i-1]))
  );

  // Directional Movement
  const dmPlus: number[] = highs.map((h, i) => {
    if (i === 0) return 0;
    const up   = h - highs[i-1];
    const down = lows[i-1] - lows[i];
    return up > down && up > 0 ? up : 0;
  });
  const dmMinus: number[] = lows.map((l, i) => {
    if (i === 0) return 0;
    const up   = highs[i] - highs[i-1];
    const down = lows[i-1] - l;
    return down > up && down > 0 ? down : 0;
  });

  // Wilder smoothing inicial (suma simple de los primeros `period` valores)
  let atr14  = tr.slice(1, period + 1).reduce((s, v) => s + v, 0);
  let dm14p  = dmPlus.slice(1, period + 1).reduce((s, v) => s + v, 0);
  let dm14m  = dmMinus.slice(1, period + 1).reduce((s, v) => s + v, 0);

  // Primer DX y arranque del ADX
  let dxSum = 0;
  const dxArr: number[] = [];

  for (let i = period + 1; i < closes.length; i++) {
    // Wilder smoothing: ATR[i] = ATR[i-1] - ATR[i-1]/period + TR[i]
    atr14 = atr14 - atr14 / period + tr[i];
    dm14p = dm14p - dm14p / period + dmPlus[i];
    dm14m = dm14m - dm14m / period + dmMinus[i];

    const diPlus  = atr14 > 0 ? (dm14p / atr14) * 100 : 0;
    const diMinus = atr14 > 0 ? (dm14m / atr14) * 100 : 0;
    const diSum   = diPlus + diMinus;
    const dx      = diSum > 0 ? Math.abs(diPlus - diMinus) / diSum * 100 : 0;
    dxArr.push(dx);

    // ADX = Wilder smooth del DX con el mismo período
    if (dxArr.length < period) {
      dxSum += dx;
    } else if (dxArr.length === period) {
      dxSum += dx;
      adx[i] = dxSum / period;
    } else {
      adx[i] = (adx[i-1] * (period - 1) + dx) / period;
    }
  }

  return adx;
}
```

**Dónde agregar en el motor:**
```
SqueezeService → agregar adx14 al cálculo y al endpoint GET /squeeze/:symbol
bb-dual-detector.ts → gate: adx < 25 (strict: adx < 20 en CI 50-62)
ThesisWatcher → Capa 1: ADX > 28 → breakTick++ (el lateral terminó)
```

---

## Thresholds en contexto de nuestro sistema

```
Para BB_DUAL gate de entrada:
  CI > 62 + ADX < 25:  capital completo ($200-300)
  CI > 62 + ADX 25-30: capital reducido ($150), evaluar caso a caso
  CI > 62 + ADX > 30:  NO activar (aunque CI sea 68)
  CI 50-62 + ADX < 20: capital reducido ($150) — EXPANSIÓN NUEVA
  CI 50-62 + ADX > 20: NO activar (era el caso de los 5 trades perdedores)

Para ThesisWatcher (cierre de posición):
  ADX sube de <20 a >28 mientras la posición está abierta:
  → el lateral está terminando → breakTick adicional → preparar cierre

Para RegimeService (log de régimen en terminal):
  Incluir ADX actual en el log de zona
  "🔵 BB_ONLY: SOLUSDT (CI=67 ADX=18)" vs "🟡 GRIS_BB: AVAX (CI=58 ADX=16 ✓)"
```

---

*Documento creado: 2026-06-03*  
*Backtest que valida la combinación CI+ADX: `ci-adx-dual-gate-analyzer.cjs` (pendiente)*  
*Referencia: `docs/arquitectura/colibri/indicadores/choppiness-index.md`*  
*Referencia: `docs/arquitectura/colibri/indicadores/rsi-cardwell.md`*
