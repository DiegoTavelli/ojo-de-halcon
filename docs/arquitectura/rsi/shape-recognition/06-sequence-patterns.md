# 06 — Secuencias de Pivotes como Lenguaje

## La idea central

Los pivotes RSI (picos y valles) forman una secuencia. Cada pivote se puede
clasificar respecto al anterior del mismo tipo:

```
HP = Higher Peak  (pico más alto que el anterior)
LP = Lower Peak   (pico más bajo que el anterior)
HV = Higher Valley (valle más alto que el anterior)
LV = Lower Valley  (valle más bajo que el anterior)
```

Esta secuencia es un **lenguaje** que describe el estado del momentum RSI.
Las combinaciones tienen significados específicos y probabilidades de éxito
para las señales.

## Encoder de secuencia

```typescript
type PivotToken = 'HP' | 'LP' | 'HV' | 'LV';

interface TokenizedPivot {
  token: PivotToken;
  pivot: Pivot;
}

function tokenizePivots(pivots: Pivot[], minDelta: number = 2): TokenizedPivot[] {
  const result: TokenizedPivot[] = [];

  for (let i = 1; i < pivots.length; i++) {
    const curr = pivots[i];
    // Buscar el pivote previo del mismo tipo
    const prevSameType = [...pivots.slice(0, i)]
      .reverse()
      .find(p => p.type === curr.type);

    if (!prevSameType) continue;

    const delta = curr.rsi - prevSameType.rsi;

    let token: PivotToken;
    if (curr.type === 'PEAK') {
      token = delta > minDelta ? 'HP' : delta < -minDelta ? 'LP' : 'HP'; // empate = HP
    } else {
      token = delta > minDelta ? 'HV' : delta < -minDelta ? 'LV' : 'HV';
    }

    result.push({ token, pivot: curr });
  }

  return result;
}
```

## Biblioteca de patrones y su significado

### Bearish (momentum bajista confirmado)

| Secuencia (últimos 3-4 tokens) | Nombre | Confianza SHORT |
|---|---|---|
| `[LP]` | Failure Swing básico | Media |
| `[LP, LV]` | Bearish continuation | Alta |
| `[LP, LP]` | Double failure | Alta |
| `[HP, LP]` | M-Top en tokens | Alta |
| `[LP, LP, LV]` | Distribución clásica | Muy alta |
| `[HP, LP, LV]` | Peak, failure, breakdown | Muy alta |

### Bullish (adverso para SHORT, favorable para LONG)

| Secuencia | Nombre | Contexto |
|---|---|---|
| `[HV]` | Primer rebote fuerte | Posible recovery |
| `[HV, HP]` | Bullish continuation | Momentum alcista |
| `[LV, HV]` | W-Bottom en tokens | Acumulación |
| `[HV, HP, HV]` | Triple bullish | Tendencia alcista RSI |

### Neutro / Ambiguo

| Secuencia | Interpretación |
|---|---|
| `[HP]` solo | Continuación alcista — contexto importa |
| `[LV]` solo | Corrección alcista leve — no necesariamente bearish |
| `[HP, HV]` | Tendencia alcista normal |

## Matcher de patrones

```typescript
const PATTERN_LIBRARY: Record<string, { direction: 'SHORT' | 'LONG'; confidence: number }> = {
  'LP,LV':    { direction: 'SHORT', confidence: 0.80 },
  'LP,LP':    { direction: 'SHORT', confidence: 0.82 },
  'HP,LP':    { direction: 'SHORT', confidence: 0.78 },
  'LP,LP,LV': { direction: 'SHORT', confidence: 0.87 },
  'HP,LP,LV': { direction: 'SHORT', confidence: 0.85 },
  'HV,HP':    { direction: 'LONG',  confidence: 0.75 },
  'LV,HV':    { direction: 'LONG',  confidence: 0.78 },
};

function matchSequencePattern(
  tokenized: TokenizedPivot[],
  lastN: number = 3,
): { pattern: string; direction: 'SHORT' | 'LONG'; confidence: number } | null {

  const recent = tokenized.slice(-lastN);
  const sequence = recent.map(t => t.token).join(',');

  // Buscar match exacto primero, luego sufijos
  for (let len = lastN; len >= 1; len--) {
    const sub = tokenized.slice(-len).map(t => t.token).join(',');
    const match = PATTERN_LIBRARY[sub];
    if (match) return { pattern: sub, ...match };
  }

  return null;
}
```

## Aplicación al IC Matrix — Score contextual

La secuencia de tokens puede contribuir directamente al score Lupa como
un factor adicional. Propuesta de integración:

```
Señal SHORT detectada:
  Si last tokens son [LP, LV] o [LP, LP]  → +1 al score Lupa (confirmación)
  Si last tokens son [HV, HP] o [LV, HV]  → -1 al score Lupa (contexto adverso)
  Si last token es solo [HV]               → -1 para CIMA (probable recovery)
```

La secuencia `[HV]` como último token (el RSI acaba de hacer un valley más alto
que el anterior, y ahora está en un pico CIMA) es exactamente el patrón del
caso ENAUSDT: **recovery bounce confirmado por secuencia**.

## Estadísticas publicadas (Bulkowski, thepatternsite.com)

Para Failure Swing (equivalente a LP en nuestro lenguaje):
- Breakdown confirmado: 63% probabilidad de continuar bajando 5%+ en precio
- M-Top (HP→LP): 72% de continuación bajista cuando se rompe el neckline
- W-Bottom (LV→HV): 78% de continuación alcista

Estos números son en precio, no en RSI puro. Para RSI los números deberían ser
superiores porque el IC Matrix ya tiene múltiples capas de filtros antes de llegar
a la secuencia como factor adicional.

## Notas de implementación

1. **minDelta = 2 puntos RSI** para tokenizar: pivotes con diferencia < 2 puntos
   se tratan como "igual" (HP en ambos casos) para evitar ruido.

2. **Memoria limitada**: mantener solo los últimos 6-8 pivotes en memoria.
   Más antiguo = menos relevante.

3. **Actualización en tiempo real**: el último pivote está "en progreso" hasta
   que el ZigZag lo confirma (igual que en el módulo 01). En producción,
   el penúltimo pivot es el más confiable.
