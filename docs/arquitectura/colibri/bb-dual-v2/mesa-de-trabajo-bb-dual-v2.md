# BB Dual v2 — Mesa de Trabajo

**Estado:** Diseño activo  
**Fecha:** 2026-06-02  
**Contexto:** El sistema T1+ET cubre el 27% del tiempo (CI<45). El 36% restante del tiempo total es lateralización sin squeeze (sqzOn=false + CI>50) — habitat natural de BB dual v2. Este documento centraliza las certezas actuales y los gaps a investigar.

---

## 1. El problema que resuelve

```
Tiempo total mercado:
  27% → T1+ET activo      (CI<45, squeeze presente o recién terminado)
  36% → BB dual v2         (CI>50, sqzOn=false — ESTE ES EL TARGET)
  27% → Squeeze formándose (sqzOn=true, CI>45 — sin modelo hoy)
  10% → Transición         (zona gris entre rangos)
```

BB dual v2 no compite con T1+ET — opera exactamente cuando T1+ET duerme.
El CI es el switch natural: **CI<45 → T1+ET | CI>50 → BB dual v2**.

---

## 2. Certezas del modelo (validadas por datos o construcción lógica)

### 2.1 El CI como árbitro de régimen

**Hecho medido** (dead-zones-analysis.cjs, 17 símbolos, 13.2 meses):
- Runs muertos duran en promedio **4.4h**, mediana **3h**
- 99.4% de los runs son menores a 24h → no hay sequías largas
- Máximo histórico: 44h (NEAR)
- BB dual v2 aplica al **50.4%** del tiempo muerto total

El CI captura el estado del mercado con lag mínimo en 15m:
- CI < 38.2: trending fuerte (Fibonacci — literatura clásica)
- CI 38.2–45: zona T1+ET (nuestro threshold calibrado)
- CI 45–61.8: neutral/lateral leve → zona gris
- CI > 61.8: lateral fuerte (Fibonacci — chopping zone)
- Nuestro threshold BB dual v2: CI > 50 (moderado, no esperar 61.8)

### 2.2 La BB en lateralización — qué sabemos

**Certeza:** en mercado lateral la banda de Bollinger 20×2 funciona como soporte/resistencia dinámica. El precio rebota desde la banda con probabilidad mayor al 60% cuando el mercado está realmente lateral.

**Por qué BB dual v2 falla sin gates de contexto (BB dual v1 lesson):**
- BB dual v1 entró en trending → precio "toca la banda" y sigue → SL
- Sin CI gate: WR ~50% (coin flip)
- Con CI>50 gate: WR sube porque eliminamos los falsos toques en tendencia

**Diferencia estructural con T1+ET:**
- T1+ET: precio en medio de la banda (mid-band), squeeze terminó, momentum claro
- BB dual v2: precio toca la banda exterior, CI alto (lateral), rebote esperado al mid-band

### 2.3 MACD como confirmador de "sin momentum"

**Certeza de diseño:** MACD histograma plano/débil = sin momentum direccional. Si MACD tiene momentum fuerte (histograma creciendo en una dirección), el precio en la banda exterior probablemente va a continuar, no a rebotar.

Gate propuesto: `|histograma| < threshold_dinámico`  
**Gap:** cuánto es "plano"? El threshold depende de la volatilidad del par. ATR-normalizado sería más robusto.

### 2.4 RSI 1h como gate de timing

**Certeza:** RSI 1h en extremo (>65 para SHORT, <35 para LONG) confirma que el precio está sobreextendido en el TF mayor. En lateralización esto es señal de reversión real, no momentum.

**Certeza adicional** (del RSI engine de T1+ET): el RSI 1h neutral (40-60) no favorece BB dual v2 — en ese rango el precio puede continuar en cualquier dirección. Los extremos RSI 1h son los que tienen edge en reversal.

### 2.5 SqzOn como gate de exclusión

**Certeza absoluta:** si sqzOn=true, el sistema está en squeeze. La banda exterior de BB está dentro del KC — el "toque de banda" es ilusorio (las bandas están comprimidas). NO entrar con BB dual v2 durante squeeze.

**Adicional:** `sqzDur` como buffer post-squeeze. Si el squeeze terminó hace 1-2 velas (<30min), el precio todavía tiene momentum de la liberación. Gate mínimo: sqzDur==0 por N velas (post-squeeze cooldown).

### 2.6 Stale favorable aplica (igual que ET)

**Certeza de arquitectura:** BB dual v2 ancla el precio en la banda exterior. Si el precio ya se alejó del toque antes de que el RSI engine confirme, la señal está caduca.  
→ `stale_favorable` aplica con el mismo mecanismo que ET (no bypass como T1).  
→ `originalSignalPrice` = precio del toque de banda = ancla válida.

### 2.7 Fuente en la señal: `source: 'BB_DUAL_V2'`

**Certeza de integración:** el motor ya distingue por `signal.source`:
- `T1` → bypass stale favorable
- `ET` → stale favorable aplica
- `BB_DUAL_V2` → stale favorable aplica (precio en banda = ancla)

Sin cambios en el motor. El scanner envía el campo y el motor lo maneja.

---

## 3. Arquitectura del scanner (heredada de ema-scanner-v2)

```
bb-scanner-v2 (nuevo PM2, mismo patrón que ema-scanner-v2)
│
│  tick cada 60s por símbolo:
├─ GET /squeeze/:symbol   → SqueezeService (motor)
│   sqzOn, CI14, sqzDur, bb.upper, bb.lower, bb.mid
│
├─ GET /macd/:symbol/direction → MacdService (motor)  
│   histogram, isBull, isBear
│
├─ [GATE 1] sqzOn = false?  → NO → skip (squeeze activo, T1+ET territorio)
├─ [GATE 2] CI14 > 50?      → NO → skip (trending, no lateral)
├─ [GATE 3] MACD flat?      → NO → skip (momentum activo, no reversal)
│
├─ ¿precio toca banda? (curHigh >= bbUpper SHORT / curLow <= bbLower LONG)
│   NO → skip
│
├─ [GATE 4] GET /rsi/:symbol (motor, RSI 1h)
│   SHORT: RSI1h > 65? → NO → skip
│   LONG:  RSI1h < 35? → NO → skip
│
└─ POST /colibri/signal
     source: 'BB_DUAL_V2'
     bb_pct: calculado real (precio en banda exterior = ~1.0)
     mechaPct, funding, obRatio, btcBias (igual que ema-scanner)
```

**Dedup:** misma lógica que ema-scanner-v2 — `SignalDedup` con JSON persistence.  
**Cooldown motor:** 90min por símbolo+dirección — compartido con T1+ET, no se solapan.

---

## 4. Diferencias clave BB dual v1 → v2

| Aspecto | v1 (colibri-scanner.cjs) | v2 (nuevo) |
|---|---|---|
| CI gate | ❌ sin check | ✅ CI>50 obligatorio |
| Squeeze gate | ❌ sin check | ✅ sqzOn=false obligatorio |
| MACD gate | ❌ sin check | ✅ histograma plano |
| RSI 1h gate | ❌ sin check | ✅ extremo (>65/<35) |
| source en señal | ❌ undefined | ✅ 'BB_DUAL_V2' |
| Stale favorable | ✅ aplica | ✅ aplica (igual) |
| SL gate bb_pct | ✅ calculado | ✅ calculado real |
| Cooldown motor | ✅ 90min | ✅ 90min (compartido) |

---

## 5. Símbolos candidatos

Del análisis dead-zones (% del tiempo muerto que es BB dual v2 territorio):

```
Mejores candidatos (BB dual% > 50%):
  PENDLE  53.5%  ⭐ — lateral más frecuente
  SEI     52.9%  ⭐
  APT     51.4%
  INJ     51.2%
  NEAR    51.0%
  LINK    50.8%
  ATOM    50.7%
  LDO     50.4%
  TIA     50.1%

Referencia (Pilar 1, validados para lateralización):
  SOL, ADA, XRP — los mejores candidatos por ER < 0.3 histórico
```

**Criterio adicional:** Kaufman ER < 0.3 en últimas 4 semanas confirma lateralización actual.  
→ Validar con `BinanceCustomGridCandidateAnalyzer` antes de activar por símbolo.

---

## 6. Gaps a investigar (mesa de trabajo)

### 6.1 Threshold dinámico de MACD "plano"

**Pregunta:** ¿cómo normalizar "histograma plano" por par?
- ¿`|histograma| < ATR(14) × factor`?
- ¿`|histograma| < percentil 25 del histograma de las últimas N velas`?
- ¿`slope del histograma < threshold`? (derivada, no valor absoluto)

### 6.2 Distancia óptima al toque de banda

**Pregunta:** ¿exactamente en el toque (curHigh >= bbUpper) o con buffer?
- ET usa `bbLower × (1 + 0.030)` para LONG (3% dentro de la banda)
- ¿BB dual v2 debería usar un threshold similar? ¿o exacto?
- Implicación: con buffer amplio → más señales, precio puede continuar más; sin buffer → menos señales, más precisas

### 6.3 Post-squeeze cooldown óptimo

**Pregunta:** cuántas velas post-squeeze debe esperar BB dual v2?
- Si sqzDur acaba de ser 0 (última vela), el momentum de liberación puede durar 4-8 velas (1-2h)
- ¿N=8 velas (2h) de cooldown? ¿N=4?
- ¿O usar el CI directamente? (CI sube > 50 naturalmente cuando el momentum se agota)

### 6.4 TP objetivo en lateral

**Pregunta:** en lateralización, ¿cuál es el TP natural?
- En T1+ET el TP=1% es salida estándar
- En BB dual v2 el objetivo lógico es el **mid-band** (Bollinger mean, 20 SMA)
- Distancia media al mid-band desde la banda exterior: depende del ancho de la BB (≈1 ATR)
- ¿TP fijo 1%? ¿TP dinámico = (bbUpper - bbMid) × 0.8?

### 6.5 SL estructural en lateral

**Pregunta:** en T1+ET el SL=1% funciona porque hay momentum. En BB dual v2 el SL debería ser:
- ¿La banda exterior + buffer? (si el precio rompe la banda claramente = tendencia)
- ¿Fijo 1% como T1+ET?
- En lateral puro, ¿cuánto puede extenderse el precio más allá de la banda antes de romper?

### 6.6 Señales múltiples en mismo período lateral

**Pregunta:** en una lateralización de 24h, el precio puede tocar la banda varias veces.
- ¿Cooldown más largo que 90min? (evitar re-entrar en la misma lateral)
- ¿O aprovechar múltiples toques si el rebote falla?
- Relación con el pending queue del RSI engine

### 6.7 Validez del RSI 1h como gate

**Pregunta:** en lateralización 15m, el RSI 1h puede no llegar a extremo (>65/<35) si la lateral es estrecha.
- ¿RSI 1h > 60 suficiente? ¿O el >65 es necesario para confirmar sobreextensión?
- Alternativa: RSI 15m sobrecomprado (>70 SHORT, <30 LONG) como gate más sensible

---

## 7. Integración con el motor — sin cambios necesarios

El motor ya soporta BB_DUAL_V2 sin modificaciones:
```typescript
// colibri.service.ts — ya maneja source como campo de ColibriSignal
// rsi-pattern.filter.ts — ya tiene lógica por source:
//   'T1' → bypass stale favorable
//   'ET' | 'BB_DUAL_V2' → stale favorable aplica

// El filtro per-símbolo (xxx.filter.ts) puede agregar lógica específica
// para source==='BB_DUAL_V2' si es necesario separar scoring
```

---

## 8. Prioridad de implementación

```
Fase 1 — Backtest (antes de código):
  1. Construir bb-dual-v2-backtest.cjs usando sim/data/ existente
  2. Aplicar los 4 gates (sqzOn, CI, MACD, RSI1h)
  3. Medir WR por símbolo, comparar con v1
  4. Calibrar thresholds (MACD flat, RSI1h nivel, post-squeeze N)

Fase 2 — Scanner mínimo viable:
  1. Nuevo proyecto TypeScript (misma estructura que ema-scanner-v2)
  2. 1 símbolo piloto (SOL o ATOM — mejores candidatos por lateralización histórica)
  3. Deploy PM2, monitorear 2 semanas antes de escalar

Fase 3 — Escalar:
  1. Agregar símbolos según resultados del piloto
  2. Calibrar TP dinámico (mid-band) si el fijo 1% no funciona bien
```

---

## 9. Respuestas de investigación externa (2026-06-02)

### 9.1 MACD flat detection — respuesta

**MACD-V (Volatility-Normalized) es el método más robusto** — Spiroglou, NAAIM 2022:
```
MACD-V = (EMA12 - EMA26) / ATR26 × 100
```
- Zona neutral (sin momentum): `abs(MACD-V) < 50` persistiendo 15+ velas
- Cross-market comparable porque ATR normaliza por volatilidad del activo
- **Gate concreto para BB dual v2:** `abs(MACD-V_histogram) < 50` por ≥15 barras

Alternativa más simple: slope del histograma < 6° sobre 3-5 barras.  
NO usar histograma absoluto sin normalizar — varía por activo y período.

### 9.2 BB rebound probability en lateral — respuesta

**Win rate documentado con filtros de régimen: 58-65%** (backtests BTC/USDT, varios TFs).
- Sin filtros de régimen: ~45% (flip de moneda — trending days destruyen la estrategia)
- Con ADX < 20 (régimen lateral): **profit factor 1.62** en BTC/USDT 4H 2023-2025
- Sin filtro: profit factor **-0.74** (negativo)

**Condición crítica adicional:** ATR percentile filter previno el 72% de las mayores pérdidas. El CI confirma el régimen pero el ATR puntual filtra breakouts dentro del lateral.  
→ **Gate adicional recomendado:** ATRP (ATR/Close × 100) < percentil 75 de últimas 50 velas.

### 9.3 %B + BandWidth — respuesta

**BW + CI = doble confirmación más sólida que CI solo:**
- CI > 50: movimiento no eficiente (lateral)
- BW < percentil 30 de últimas 50 velas: volatilidad comprimida dentro del lateral
- CI alto + BW bajo = lateralización quieta → rebotes más confiables
- CI alto + BW alto = lateralización ruidosa → rebotes menos confiables (CI solo no detecta esto)

**%B como señal de entrada exacta:**
- %B > 1.0: precio arriba de banda superior → SHORT entry
- %B < 0.0: precio debajo de banda inferior → LONG entry
- %B cruza 0.5 desde extremo → confirmación de reversión al mid-band (TP señal)

En Bitcoin: BW < 5% = squeeze; BW > 15% = no operar rebotes.  
**Uso recomendado:** CI + BW percentile como gates de régimen, %B como trigger de entrada.

### 9.4 RSI extremos en lateral vs trending — respuesta

**Estudio peer-reviewed (PMC/NIH, crypto 2018-2022, 10 activos):**
- RSI en trending (señales Cardwell): Bitcoin +723% vs +243% buy-and-hold → funciona
- RSI señales clásicas (>70/<30) en lateral: portfolio +177% vs +275% buy-and-hold → **underperform**

**Conclusión del estudio:** "RSI proves ineffective using traditional reversal signals in range-bound conditions."

**Implicación directa:** RSI 1h > 65 en lateral NO funciona solo como gate. Funciona como **confirmación secundaria** cuando hay toque de BB simultáneo. Sin el toque de BB, el RSI en lateral da demasiadas falsas señales.

**Ajuste de umbrales por régimen (práctica documentada):**
- Lateral crypto: usar **75/25** en vez de 70/30 (umbrales más extremos)
- En bull: overbought en 80, oversold en 40
- En bear: overbought en 60, oversold en 10

→ **Gate revisado:** RSI 1h > **70** SHORT / RSI 1h < **30** LONG (más estricto que el 65/35 original).  
Requiere toque de BB simultáneo para tener significancia real.

### 9.5 TP en mean-reversion con BB — respuesta

**Evidencia para crypto:**
- **Mid-band (SMA20) como TP primario:** mayor win rate, mid-band se alcanza más frecuentemente que la banda opuesta
- **Time stop crítico en 15m:** si no llega al mid-band en **10-12 velas**, cerrar la posición — la reversión que no materializa en 2.5-3h raramente materializa después
- **Hybrid approach (documentado):** 50% cerrar en mid-band + 50% trailing — captura ganancia segura + potencial de reversión completa

**Gate adicional derivado:** la distancia precio→mid-band al momento del toque de banda determina el R:R. Si el mid-band está a < 0.3% → no operar (R:R insuficiente).

→ **TP concreto:** SMA20 + time stop 10-12 velas. En producción: TP_PCT = distancia_banda_exterior_a_midband (dinámico) vs el 1% fijo actual. Validar cuál es mayor para el par.

### 9.6 Régimen lateral en crypto — alternativas al CI

**Stack recomendado para crypto 15m:**

| Indicador | Umbral | Ventaja |
|---|---|---|
| CI | > 50 | Simple, universal |
| ATR Percentile | < percentil 50 | Detecta vol elevada dentro del lateral |
| BandWidth | < percentil 30 | Específico para BB, doble confirmación |
| ADX | < 20 | Más estudiado académicamente |

**Combinación más documentada para crypto:**  
`CI > 50` AND `ATRP < percentil 50` → evita rebotes-trampa donde CI dice lateral pero hay spike de vol que rompe la banda con momentum real.

**Integración con el sistema actual:**  
SqueezeService ya calcula el contexto de BB + KC (sqzOn, CI14). Añadir ATRP percentile rolling no requiere nuevo endpoint — se puede calcular en el scanner a partir de los datos de klines que ya fetchea.

---

## 10. Gates actualizados post-investigación

```
GATE ORIGINAL          →  GATE REVISADO (post-investigación)
─────────────────────────────────────────────────────────────
sqzOn = false           →  sin cambio (certeza absoluta)
CI > 50                 →  CI > 50 (validado, Fibonacci 61.8 es muy estricto)
MACD flat               →  abs(MACD-V histogram) < 50 (normalizado por ATR)
RSI 1h > 65 SHORT       →  RSI 1h > 70 SHORT / < 30 LONG (más estricto)
BB touch                →  BB touch + %B > 1.0 / < 0.0 (confirmar con %B)
[nuevo] ATR percentile  →  ATRP < percentil 50 de últimas 50 velas
[nuevo] R:R mínimo      →  distancia precio→mid-band > 0.3% antes de entrar
```

**TP target actualizado:**
```
Primario: SMA20 (mid-band)
Time stop: 10-12 velas 15m (2.5-3h máximo)
```

---

## 11. Síntesis — lo que cambia vs el plan original

| Aspecto | Plan original | Post-investigación |
|---|---|---|
| MACD gate | `abs(histogram) < threshold` arbitrario | MACD-V normalizado, zona ±50 |
| RSI gate | RSI 1h > 65/< 35 | RSI 1h > 70/< 30 (más estricto) |
| Entrada | precio toca bbUpper/bbLower | Confirmado con %B > 1.0 / < 0.0 |
| Gate adicional | no había | ATRP < percentil 50 |
| R:R filtro | no había | distancia al mid-band > 0.3% |
| TP | 1% fijo | SMA20 + time stop 10-12 velas |
| Win rate esperado | ~60% estimado | 58-65% documentado con filtros correctos |

**Sources:**
- Spiroglou, MACD-V: NAAIM 2022
- BB mean-reversion profit factor: CrossTrade, FMZQuant, Vantixs backtest BTC/USDT
- RSI en crypto por régimen: PMC/NIH 2023 (estudio peer-reviewed, 10 activos 2018-2022)
- ATR percentile + régimen: QuantRegime TradingView, Thrive.fi
- BW + CI: LuxAlgo, StockCharts, Unger Academy
- TP mid-band + time stop: múltiples backtests BB mean-reversion crypto
