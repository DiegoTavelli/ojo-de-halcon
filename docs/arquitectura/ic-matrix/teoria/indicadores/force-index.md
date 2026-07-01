# Force Index — S2 Elder Real

**Autor:** Alexander Elder, *Trading for a Living* (1993)
**Período S2:** 2 períodos (timing preciso) + 13 períodos (dirección intermedia)

---

## Qué mide

Force Index combina **precio** y **volumen** en un solo número:

```
Force Index = (close[i] - close[i-1]) × volume[i]

Positivo → los bulls ganaron el día con fuerza (precio subió CON volumen)
Negativo → los bears ganaron el día con fuerza (precio bajó CON volumen)
Cero     → empate o movimiento sin volumen (irrelevante)
```

Luego se suaviza con EMA para reducir ruido:
```
FI(2)  = EMA(2)  de Force Index bruto  → timing fino
FI(13) = EMA(13) de Force Index bruto  → dirección intermedia
```

---

## Por qué Elder lo diseñó para S2

La crítica de Elder a los oscilladores puros (RSI, Stochastic):
> "El precio puede subir en un día sin que nadie esté comprando en serio.
> Si el volumen es bajo, la suba es una mentira."

Force Index resuelve esto: un retroceso **con bajo volumen** (FI(2) cerca de cero)
es el momento ideal de entrada porque las manos débiles están saliendo sin fuerza.
Un retroceso con volumen alto es peligroso — puede ser distribución o capitulación.

---

## Señales S2 en Triple Screen

**Para LONG (tide = BULL):**
```
FI(2) cae a negativo → retroceso activo (precio cae, pero probablemente con poco volumen)
FI(2) vuelve a cero o cruza positivo → ola del retroceso terminó → ENTRAR LONG
```

**Para SHORT (tide = BEAR):**
```
FI(2) sube a positivo → rebote activo (precio sube contra la tendencia)
FI(2) vuelve a cero o cruza negativo → ola del rebote terminó → ENTRAR SHORT
```

**FI(13) como filtro de confirmación:**
```
LONG solo si FI(13) < 0 (presión bajista intermedia — el rebote es contra-tendencia)
SHORT solo si FI(13) > 0 (presión alcista intermedia — la caída es contra-tendencia)
```

---

## Algoritmo — implementación

```typescript
function calcForceIndex(candles: Candle[]): number[] {
  const n = candles.length;
  const raw = new Array<number>(n).fill(NaN);
  
  for (let i = 1; i < n; i++) {
    raw[i] = (candles[i].c - candles[i - 1].c) * candles[i].v;
  }
  return raw;
}

// Luego suavizar con EMA(2) y EMA(13):
// fi2  = ema(raw, 2)
// fi13 = ema(raw, 13)
```

**Importante:** en futuros perpetuos de Binance, el volumen es en contratos (no en USD).
Para comparar entre símbolos habría que normalizar. Para análisis intra-símbolo (nuestro caso) no es necesario.

---

## Estado en el sistema

| Componente | Estado |
|---|---|
| Algoritmo documentado | ✅ |
| Implementado en framework/indicators | ⬜ pendiente |
| En BarContext1h | ⬜ pendiente |
| Capturado en h98 | ⬜ pendiente |
| Backtestado como gate | ⬜ futuro |

**Requisito:** datos de volumen 1h — disponibles en las velas de Binance Futures
(campo `v` ya está en el tipo `Candle`). Solo falta implementar el cálculo.

---

## Relación con variables actuales

| Nuestro sistema | Equivalente Force Index |
|---|---|
| FreshGate (2 velas 1h opuestas) | Aproximación: detecta cambio de S1 1h pero sin volumen |
| rsi1hSlope4h | Detecta tendencia del RSI pero no fuerza del movimiento |
| Force Index(2) | El mecanismo exacto que Elder diseñó — aún no implementado |

Force Index(2) es un sustituto más informativo de FreshGate porque incluye volumen.
Un rebote con FI(2) positivo pero volumen muy bajo → rebote débil → SHORT más seguro.
