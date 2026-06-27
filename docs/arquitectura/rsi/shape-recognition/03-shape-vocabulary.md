# 03 — Vocabulario de Formas del RSI

## Por qué un vocabulario

El RSI no es un punto, es una curva. La misma lectura puntual (RSI=55) puede
pertenecer a un pico de distribución, un rebote de recovery, una acumulación,
o el medio de una tendencia. El vocabulario de formas permite nombrar y detectar
la estructura completa.

Todas las formas se derivan de la secuencia de pivotes (picos y valles)
producida por el ZigZag del módulo 01.

---

## Las 7 formas fundamentales

### 1. V-Bottom (Rebote en V)

```
RSI:  \  /
       \/
```

**Definición:** Valle único profundo con recuperación rápida.
- Mínimo RSI < 30 (oversold)
- Recuperación ≥ 15 puntos en ≤ 5 velas 15m (75 min)
- Solo un valle, sin valle previo cercano

**Significado:** pánico de corto plazo, recuperación violenta. No confiable para SHORT.
**Para el IC Matrix:** si la última forma fue V-Bottom y el RSI rebotó a la zona CIMA,
es un recovery bounce clásico → trayectoria FROM_BELOW → veto SHORT CIMA.

```typescript
function isVBottom(pivots: Pivot[], valleyIdx: number, rsiSeries: number[]): boolean {
  const v = pivots[valleyIdx];
  if (v.type !== 'VALLEY' || v.rsi > 32) return false;
  // Buscar el siguiente pico
  const nextPeak = pivots.slice(valleyIdx + 1).find(p => p.type === 'PEAK');
  if (!nextPeak) return false;
  const barsToRecover = nextPeak.bar - v.bar;
  const rsiRecover = nextPeak.rsi - v.rsi;
  return barsToRecover <= 5 && rsiRecover >= 15;
}
```

---

### 2. U-Bottom (Base plana)

```
RSI:  \____/
```

**Definición:** Descenso gradual, período extenso en zona baja, recuperación gradual.
- RSI < 40 durante ≥ 6 velas consecutivas
- Sin picos significativos en la zona baja (rango < 4 puntos en ese período)
- Recuperación gradual (< 5 pts/vela)

**Significado:** agotamiento de la caída, acumulación de demanda en zona baja.
**Para el IC Matrix:** base U → siguientes picos en zona CIMA pueden ser primera
distribución genuina si viene acompañada de sesgo bajista 4h. Requiere análisis.

---

### 3. W-Bottom (Doble mínimo)

```
RSI:  \ /\ /
       V  V
```

**Definición:** Dos valles con un pico intermedio, el segundo valle igual o superior al primero.
- valle1 → pico_medio → valle2
- valle2.rsi >= valle1.rsi - 3 (no hace nuevo mínimo significativo)
- El pico medio supera a valle1 en ≥ 5 puntos

**Significado:** señal de acumulación / soporte doble en RSI. El quiebre del pico medio
hacia arriba confirma W-bottom. Correlaciona con inversión alcista.

```typescript
function isWBottom(p1: Pivot, mid: Pivot, p2: Pivot): boolean {
  return (
    p1.type === 'VALLEY' &&
    mid.type === 'PEAK' &&
    p2.type === 'VALLEY' &&
    p2.rsi >= p1.rsi - 3 &&
    mid.rsi >= p1.rsi + 5
  );
}
```

---

### 4. M-Top (Doble pico)

```
RSI:  /\  /\
     /  \/  \
```

**Definición:** Dos picos con un valle intermedio, el segundo pico igual o inferior al primero.
- peak1 → valle_medio → peak2
- peak2.rsi <= peak1.rsi + 3 (no hace nuevo máximo significativo)
- El valle medio desciende ≥ 5 puntos desde peak1

**Significado:** señal de distribución / resistencia doble en RSI. El quiebre del valle medio
hacia abajo confirma M-top. Es el patrón más buscado por el IC Matrix para SHORT.

```typescript
function isMTop(p1: Pivot, mid: Pivot, p2: Pivot): boolean {
  return (
    p1.type === 'PEAK' &&
    mid.type === 'VALLEY' &&
    p2.type === 'PEAK' &&
    p2.rsi <= p1.rsi + 3 &&
    mid.rsi <= p1.rsi - 5
  );
}
```

> **Nota:** El Failure Swing del IC Matrix es una variante de M-Top donde
> el segundo pico (M1A) explícitamente NO supera al primero y luego rompe el neckline.

---

### 5. Descending Peaks (Picos descendentes)

```
RSI:  /\
        /\
           /\
```

**Definición:** Serie de picos donde cada pico es más bajo que el anterior.
- ≥ 3 picos consecutivos con peak[i].rsi < peak[i-1].rsi - 2

**Significado:** momentum bajista. Cada rebote es más débil que el anterior.
El Failure Swing clásico es el caso de 2 picos (el segundo más bajo).
Con 3+ picos es una tendencia bajista establecida en RSI.

**Para el IC Matrix:** si el pico actual es el segundo o tercer pico descendente,
la señal tiene alto valor estructural (genuina distribución).

---

### 6. Ascending Valleys (Valles ascendentes)

```
RSI:     /
       /
     /
```

**Definición:** Serie de valles donde cada valle es más alto que el anterior.
- ≥ 3 valles consecutivos con valley[i].rsi > valley[i-1].rsi + 2

**Significado:** momentum alcista. Cada corrección es menos profunda.
**Para el IC Matrix:** si el sistema intenta SHORT pero los valles recientes son
ascendentes, el momentum subyacente es alcista → contexto adverso para SHORT.

---

### 7. Failure Swing (ya implementado — referencia)

```
RSI:    /\
       /  \  /\
      /    \/  \
```

**Definición:** Peak1 alto → valley → Peak2 < Peak1 → rompe el valley.
La ruptura del valley (neckline) confirma el failure swing.

**Ya implementado** en el IC Matrix como mecanismo de entrada M1A y CIMA.
El resto de formas son el CONTEXTO en el que ocurre el failure swing.

---

## Clasificador de forma por secuencia de pivotes

```typescript
type ShapeType = 'V_BOTTOM' | 'U_BOTTOM' | 'W_BOTTOM' | 'M_TOP'
               | 'DESCENDING_PEAKS' | 'ASCENDING_VALLEYS'
               | 'FAILURE_SWING' | 'UNDEFINED';

function classifyShape(pivots: Pivot[], lastN: number = 4): ShapeType {
  const recent = pivots.slice(-lastN);

  if (recent.length >= 3) {
    const [p1, p2, p3] = recent.slice(-3);

    // M-Top: peak → valley → peak (second peak ≤ first)
    if (isMTop(p1, p2, p3)) return 'M_TOP';

    // W-Bottom: valley → peak → valley (second valley ≥ first)
    if (isWBottom(p1, p2, p3)) return 'W_BOTTOM';
  }

  if (recent.length >= 4) {
    const peaks = recent.filter(p => p.type === 'PEAK');
    const valleys = recent.filter(p => p.type === 'VALLEY');

    // Descending peaks: 2+ peaks decrecientes
    if (peaks.length >= 2 && peaks.every((p, i) => i === 0 || p.rsi < peaks[i-1].rsi - 2)) {
      return 'DESCENDING_PEAKS';
    }

    // Ascending valleys: 2+ valles crecientes
    if (valleys.length >= 2 && valleys.every((v, i) => i === 0 || v.rsi > valleys[i-1].rsi + 2)) {
      return 'ASCENDING_VALLEYS';
    }
  }

  return 'UNDEFINED';
}
```

---

## Tabla de impacto para SHORT

| Forma detectada | Señal SHORT CIMA/M1A | Recomendación |
|---|---|---|
| M_TOP | ✅ Alta confianza | Mantener — esto es lo que buscamos |
| DESCENDING_PEAKS | ✅ Alta confianza | Mantener — momentum bajista confirmado |
| FAILURE_SWING | ✅ Alta confianza | Implementado — continuar |
| UNDEFINED | ⚠️ Media | Evaluar otros filtros (trajectory, velocity) |
| ASCENDING_VALLEYS | ❌ Adverso | Penalizar score o vetar |
| W_BOTTOM | ❌ Adverso | Veto — setup de reversión alcista |
| V_BOTTOM reciente | ❌ Trampa | Veto — recovery bounce, no distribución |
| U_BOTTOM reciente | ⚠️ Depende | Evaluar si el RSI ya salió de la zona baja |
