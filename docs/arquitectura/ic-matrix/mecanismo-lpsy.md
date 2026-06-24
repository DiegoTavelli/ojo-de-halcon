# Mecanismo LPSY — Last Point of Supply (Distribución Activa)

> Estado: DISEÑO — pendiente de backtest. NO implementado.
> Autores: Diego Tavelli + Claude. Sesión: 2026-06-21.

---

## Contexto — por qué M1A y CIMA no cubren este caso

### El problema de RENDERUSDT (ejemplo real, 2026-06-21)

```
RSI máximo visto:  ~70 (formó M1A → entró distribución activa)
RSI al momento:    28.7 (cayó agresivo, precio cayó -3.37%)
Motor esperando:   RSI ≥52 para detectar próximo M1A/CIMA
Resultado:         RSI nunca recuperó → ventana consumida por RSI_ZONE_EXIT (2h)
```

Lo que el gráfico mostraba visualmente:
- 3+ Order Blocks bajistas (rojo) APILADOS arriba del precio actual
- CHoCH bajistas consecutivos — estructura confirmada a la baja
- Precio haciendo Lower Lows en cada intento de recuperación
- Volumen decreciente en los rebotes (No Demand VSA)

**El ojo ve distribución activa. El motor espera un RSI ≥52 que puede no llegar nunca.**

M1A requiere RSI en zona extrema (≥60 SHORT). CIMA requiere Cardwell en zona media [48,62).
Ninguno captura la situación donde el RSI ya pasó el extremo y el precio está en la fase
de distribución lenta post-pico: rallies débiles (RSI 38-50) que fallan con bajo volumen.
Eso es exactamente el LPSY de Wyckoff.

---

## ¿Qué es LPSY? (Wyckoff Distribution Phase D)

**Last Point of Supply:** el último rally débil antes de la caída principal.

```
Distribución Wyckoff — Fase D:
  BC (Buying Climax)    → pico con vol alto, RSI extremo   ← M1A captura esto
  AR (Automatic Rally)  → rebote automático post-BC
  ST (Secondary Test)   → re-test del rango superior
  UTAD (Upthrust After) → falso breakout trampa             ← CIMA puede capturar
  SOW (Sign of Weakness)→ primer quiebre serio
  LPSY                  → último rebote débil antes de caída ← este mecanismo
  ↓ cascada bajista
```

LPSY tiene 3 características cuantificables:
1. RSI en zona media-baja [35-52]: no llega a extremos como M1A
2. Volumen decreciente en el rebote (No Demand): sin compradores
3. Estructura bajista confirmada: múltiples OBs arriba o CHoCH reciente

---

## Diseño del mecanismo

### Premisa fundamental

LPSY NO reemplaza M1A ni CIMA. Opera en un **contexto diferente**:

```
M1A:  RSI llega a ≥60 (extremo) → peak fresco → declina
CIMA: RSI en zona media [48,62) con patrón Cardwell
LPSY: RSI llegó a extremo en el pasado → bajó fuerte → rebota débil a [38-52]
      + evidencia acumulativa de distribución (OBs, vol, CHoCH)
```

La ventana temporal es distinta: LPSY detecta el rally débil DESPUÉS que el sistema
ya procesó (y consumió) el pico M1A principal.

---

## Criterios de activación — 4 condiciones

### Condición 1 — Contexto macro (obligatorio)
Idéntico a M1A/CIMA. Sin esto no hay LPSY válido.
```
S1 4h = BEAR (SHORT) / BULL (LONG)
FreshGate ✓ (2+ velas 1h alineadas dentro del 4h)
H3 veto ✗ (no estamos en la última hora de la ventana 4h)
```

### Condición 2 — Historial de extremo previo (obligatorio)
Que el RSI haya llegado a zona extrema en las últimas N velas 15m y haya bajado.
```typescript
// SHORT:
const hadExtreme = rsi15m.slice(-32).some(r => r >= 62);  // extremo en últimas 8h
const nowLow = rsi15m_current < 52;                        // bajó desde el extremo
const swingDown = extremeRsi - rsi15m_current >= 12;       // cayó ≥12pp desde el pico
```
Si M1A ya procesó el pico y el motor entró → esta condición también se cumple por estado.
Si M1A procesó pero no entró (PRICE_BREACH/CHOCH/RSI_ZONE_EXIT) → igual vale.

### Condición 3 — RSI en zona LPSY (obligatorio)
El rally débil actual está en el rango medio-bajo, no llegó al extremo anterior.
```typescript
// SHORT:
const inLpsyZone = rsi15m_current >= 38 && rsi15m_current < 53;
// No llegó a ≥60 (M1A) ni a ≥48 sostenido por Cardwell (CIMA puro)
// Está rebotando de forma débil en la zona "muerta"
```

### Condición 4 — Evidencia de distribución activa (mínimo 2 de 3)

Estas son las señales que distinguen distribución de simple corrección:

#### 4A — OB Clustering (señal más fuerte)
```typescript
// ≥2 Order Blocks bajistas dentro del 3% arriba del precio actual
const obsAboveCount = smcResult.bearishOBs.filter(ob =>
  ob.high > currentPrice &&
  ob.high <= currentPrice * 1.03
).length;
const obCluster = obsAboveCount >= 2;  // el ejemplo de RENDER tenía 3+
```
**Por qué:** cuando hay 2+ OBs apilados arriba, la resistencia es institucional y múltiple.
Cada OB representa una zona donde el Smart Money vendió. LPSY trata de recuperar esas zonas
y falla — la distribución fue activa en esos niveles.

#### 4B — No Demand Volume (rally débil)
```typescript
// Vol promedio de las últimas 3 velas 15m < 0.75× promedio de 20 velas
const recentVols = bars15m.slice(-3).map(b => b.v);
const avgRecentVol = recentVols.reduce((a, b) => a + b, 0) / 3;
const vol20avg = bars15m.slice(-20).map(b => b.v).reduce((a, b) => a + b, 0) / 20;
const noDemand = avgRecentVol / vol20avg < 0.75;
```
**Por qué:** si el precio está rebotando sin volumen, no hay compradores genuinos.
El rally es un squeeze de shorts o simple rebote técnico — no tiene fuerza para romper OBs.

#### 4C — CHoCH bajista reciente
```typescript
// SMC detectó CHoCH BEARISH en las últimas 8 velas 15m (últimas 2h)
const smcResult = calcSmc(recentBars15m, 50, 5);
const recentBearishChoch = smcResult.lastChoch?.bias === 'BEARISH' &&
  smcResult.lastChoch.time >= bars15m.slice(-8)[0].ts;
```
**Por qué:** un CHoCH bajista reciente confirma que la estructura de mercado ya giró.
El LPSY es el retest de esa nueva estructura bajista.

---

## Score LPSY (0-5)

```
Condiciones 1+2+3 obligatorias → score base habilitado
Cond 4A (OB cluster ≥2):     +2
Cond 4A (OB cluster ≥3):     +3 (máximo)
Cond 4B (No Demand vol):      +1
Cond 4C (CHoCH reciente):     +1

Score mínimo para entrada: ≥3 (ej: OB cluster + uno más)
Score alto para entrada:   ≥4 (OB cluster fuerte o 3 señales)
```

---

## Diferencias respecto a M1A/CIMA

| Dimensión | M1A | CIMA | LPSY |
|---|---|---|---|
| RSI zona de entrada | ≥60 (extremo) | [48,62) Cardwell | [38,53) débil |
| RSI histórico | fresco, primer pico | zona media con patrón | extremo YA pasado |
| Volumen | no evalúa | no evalúa | **condición central** |
| OBs | gate en Trigger (obHistory) | gate en Trigger | **condición de entrada** |
| CHoCH | gate post-m1Ts | gate post-m1Ts | **condición de entrada** |
| Timing | fresco en el pico | Cardwell confirmado | rally débil después del swing |
| Lupa | score 4-8 | score 5-11 | score OB+Vol+CHoCH 3-5 |
| Estado motor | WAITING_M1 → activa | WAITING_M1 → activa | nueva fase: WATCHING_LPSY |

---

## Qué NO es LPSY

- **No es un entry en oversold:** el RSI en 28 no es LPSY. LPSY es cuando el RSI rebotó
  débilmente desde oversold a 38-52 y esa recuperación falla. El timing es el rebote, no el piso.

- **No ignora S1 4h:** si S1 4h es BULL, no hay LPSY SHORT. El contexto macro manda.

- **No opera sin OB cluster:** un CHoCH + vol bajo sin OBs arriba puede ser acumulación.
  El OB cluster es la firma de que el Smart Money distribuyó en niveles específicos y ahora
  defiende esas zonas contra la recuperación.

- **No reemplaza M1A después del pico:** si el RSI llegó a ≥60 y hay un pico M1A activo,
  el motor ya debería estar en M1A/CIMA. LPSY activa cuando RSI_ZONE_EXIT consumió la ventana
  o cuando el pico M1A no llegó a activarse (RSI bajó sin formar el pico clásico).

---

## Casos de validación visual

### RENDERUSDT 2026-06-21 (caso motivador)
```
Historial: RSI llegó a ~70 → bajó a 28.7 (swingDown = 41pp >> 12pp ✓)
RSI actual: 28.7 → debería esperar que suba a [38-52] para activar LPSY
OBs visibles en chart: 3+ OBs rojos apilados arriba ✓
CHoCH: múltiples CHoCH bajistas confirmados en la bajada ✓
Resultado esperado: cuando RSI llegue a ~42-48 con vol bajo → señal LPSY

Nota: el motor consumió la ventana (RSI_ZONE_EXIT a las 2h).
Con LPSY habilitado: el motor reactivaría tracking solo en [38,53)
con al menos 2 OBs confirmados arriba.
```

---

## Preguntas para el backtest

Antes de implementar, validar con backtesting:

1. **¿Cuántas señales LPSY existen históricamente?** (SOL, ADA, XRP, NEAR, RENDER)
   Si hay < 50 señales → estadística insuficiente para validar.

2. **¿Cuál es el WR sin ningún filtro de Vol/OB/CHoCH?**
   Baseline: entrar cuando RSI está en [38,53) después de un extremo previo ≥62.

3. **¿Cuánto aporta cada condición 4A/4B/4C?**
   Estimar el uplift de WR de cada condición individualmente.

4. **¿El ATR×0.20 sigue funcionando para LPSY?**
   En distribución avanzada el ATR puede ser más amplio (más volatilidad) o más estrecho
   (precio consolidando). Verificar si el SL/TP ratio 1:1 es adecuado.

5. **¿Cuál es el overlap con M1A?** 
   Un M1A podría disparar en la misma vela que habría disparado LPSY si RSI llega a ≥60.
   Definir prioridad: si M1A activa, LPSY no debe duplicar.

---

## Próximos pasos

```
[ ] Backtest baseline: RSI [38,53) post-extremo ≥62, sin filtros
[ ] Backtest + condición 4A (OB cluster ≥2)
[ ] Backtest + condición 4B (vol < 0.75)
[ ] Backtest + condición 4C (CHoCH reciente)
[ ] Backtest score combinado ≥3 y ≥4
[ ] Comparar WR con M1A OOS (baseline ≥85%)
[ ] Si WR ≥78% con ≥30 señales → implementar en motor
```

---

## Implementación futura (boceto)

```typescript
// En FailureSwingEntryService — nueva fase WATCHING_LPSY
// Activa cuando: RSI_ZONE_EXIT disparó Y había extremo previo

type SwingPhase = 
  | 'WAITING_M1'
  | 'WATCHING_FRESH_DROP'
  | 'WAITING_M1_CONFIRMATION'
  | 'WATCHING_LPSY'    // ← nueva
  | 'TRIGGER_ACTIVE';

// Transición: RSI_ZONE_EXIT → si hadExtreme → WATCHING_LPSY en lugar de invalidar
// En WATCHING_LPSY: checkSwing() evalúa condiciones LPSY cada 60s
// Si score ≥3 → lanzar Trigger 1m con contexto LPSY (diferente scoring en Bloque A)
```
