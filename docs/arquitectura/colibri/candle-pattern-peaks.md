# Patrones de Vela en Techos — Análisis AVAX 15m

**Origen**: Análisis visual de 8 picos recientes de AVAX en 15m (mayo 2026).
**Objetivo**: Identificar patrones algorítmicamente detectables en la estructura de velas al momento del techo para mejorar la precisión de entrada SHORT.
**Estado**: Documentación / pre-investigación. No implementado.

---

## Contexto en el sistema actual

El sistema detecta el techo a través del RSI Failure Swing (peak1 ≥ 60, pullback 7pts, peak2, ruptura del pivot).
Los patrones aquí documentados operan en el **espacio de precio** (OHLCV, CLV, volumen relativo, posición en BB) y son **complementarios** al RSI — no lo reemplazan.

El punto de integración natural sería como socket adicional evaluado al momento de detectar `PEAK1_FOUND` o `PULLBACK_FOUND`, alimentando el score de calidad o el `requirePeak2` flag.

---

## Patrones Identificados

### Patrón A — "Vela Proporcional + Ruptura de Piso"
**Observado en**: Imágenes 1, 5

**Descripción**:
La vela que llega al techo tiene rango *comparable* a las que venían subiendo — no es un spike desproporcionado.
La siguiente vela roja rompe el low de la vela techo → movimiento limpio y directo.

**Por qué funciona**:
No hay climax de compra. Los compradores no se "agotaron" en una vela explosiva — la distribución fue gradual.
Cuando la siguiente vela rompe el piso, no hay demanda que defienda el nivel.

**Señal algorítmica propuesta**:
```
ratio_cap = rango_velaTecho / promedio_rango_3_anteriores
→ si ratio entre 0.8 y 1.3 = "proporcional" (sin climax)
→ siguiente vela rompe low de vela techo = confirmación directa
→ CLV vela techo: neutral (-0.3 a +0.1)
```

**Certeza**: Alta
**Preguntas pendientes**: ¿El rango óptimo de ratio es 0.8-1.3 o más amplio? Backtest necesario.

---

### Patrón B — "Wick Rejection + BB Touch"
**Observado en**: Imágenes 4, 8 (parcial)

**Descripción**:
Vela con mecha larga hacia arriba que toca o supera la banda BB exterior.
CLV negativo (cierra en la mitad inferior o menos).
No necesariamente la siguiente vela confirma inmediato — puede haber 1-2 velas de transición antes del movimiento.

**Por qué funciona**:
El precio intentó continuar, los vendedores rechazaron con fuerza.
El cierre bajo demuestra que los compradores no pudieron sostener el nivel.
Patrón clásico "Upthrust" en VSA / "Shooting Star" en candlestick japonés.

**Señal algorítmica propuesta**:
```
wick_ratio   = mecha_superior / rango_total → si > 0.40 = mecha significativa
bb_touch     = high > BB_upper
clv_check    = CLV < -0.20
→ combinación wick_ratio > 0.40 + bb_touch + CLV < -0.20 = señal fuerte
```

**Certeza**: Alta para la señal inicial. La confirmación puede retrasarse 1-2 velas.
**Preguntas pendientes**: ¿El volumen de la vela wick importa? (hipótesis: vol alto + wick = más confiable).

---

### Patrón C — "Cobertura de Vela Verde Grande"
**Observado en**: Imágenes 4, 6

**Descripción**:
Después del pico, una vela roja que cubre ≥ 70-80% del cuerpo de la última vela verde grande = distribución confirmada.
Una cobertura < 50% = señal débil, posible re-test o fallo del SHORT.

**Por qué funciona**:
La magnitud de cobertura mide cuánta de la ganancia reciente fue eliminada en una vela — proxy directo de la presión vendedora.

**Señal algorítmica propuesta**:
```
cobertura = (high_roja - low_roja) / (high_verde - low_verde)
→ cobertura ≥ 0.70 = entrada directa
→ cobertura 0.40-0.70 = esperar vela siguiente como filtro adicional
→ cobertura < 0.40 = señal débil, no entrar
```

**Certeza**: Media-alta.
**Preguntas pendientes**: ¿El criterio es sobre el rango total (high-low) o solo el cuerpo (open-close) de la verde? El rango total podría ser más robusto.

---

### Patrón D — "Vela de Lucha + Confirmación"
**Observado en**: Imágenes 6, 7

**Descripción**:
Después del pico aparece una vela con rango amplio pero cuerpo pequeño (recorrió todo el rango pero cerró en el medio).
No es señal directa de SHORT — es señal de **indecisión con sesgo bajista**.
La señal real es la vela SIGUIENTE que no recupera el high de la vela de lucha.

En imagen 7: la vela verde fue tan grande que necesitó 4 velas rojas consecutivas para romper. La vela de lucha post-green fue el aviso.

**Por qué funciona**:
La vela de lucha muestra que los compradores intentaron defender pero los vendedores los igualaron.
Si el precio no recupera el high → los compradores agotaron su munición.

**Señal algorítmica propuesta**:
```
es_lucha = rango_total > 1.5x promedio_rango_20
         AND |cuerpo| < 0.40 × rango_total   (cuerpo chico, mechas grandes)
→ si vela post-lucha NOT supera el high de la vela de lucha = SHORT confirmado
```

**Certeza**: Media.
**Preguntas pendientes**: ¿Cuántas veces la "vela de lucha" es re-accumulation vs distribución? Requiere contexto RSI y BB para distinguir.

---

### Patrón E — "Absorción con CLV Engañoso"
**Observado en**: Imagen 2

**Descripción**:
Dos o más velas consecutivas en el techo con volumen similar y CLV positivo (cierran arriba), pero el precio NO avanza — rango comprimido.
Parece alcista pero es absorción: los compradores siguen comprando y los vendedores absorben toda la demanda sin mover el precio.

**Por qué funciona**:
El precio necesita menos vendedores que compradores para no subir cuando hay absorción activa.
El colapso es más violento porque cuando los compradores se agotan no hay soporte.

**Señal algorítmica propuesta**:
```
vol_ratio_12   = vol_vela2 / vol_vela1 → entre 0.8 y 1.2 (volumen similar)
clv_ambas      = CLV_v1 > 0.20 AND CLV_v2 > 0.20 (cierran arriba)
no_new_high    = high_v2 ≤ high_v1 × 1.002 (precio no avanza)
→ combinación = absorción activa → requirePeak2 = true
```

**Nota**: El sistema actual ya penaliza CLV > 0.3 en peak1 con `requirePeak2` via `scDetectedFromClv`. Este patrón extiende esa lógica a 2 velas.

**Certeza**: Media.
**Preguntas pendientes**: ¿Cómo distinguir absorción de distribución genuinamente bullish con corrección lateral? El contexto macro (RSI 1h, BTC bias) importa.

---

### Patrón F — "Spike Aislado"
**Observado en**: Imagen 8

**Descripción**:
Una vela verde muy larga (spike) que rompe visualmente el rango previo, toca el exterior de la BB, y la siguiente ya es roja.
Las 4-5 velas previas eran todas verdes consecutivas (momentum acumulado).
El spike en sí no es la entrada — puede continuar. La entrada óptima es el **peak1 → pivot después del spike**.

**Por qué funciona**:
El spike "invita" a compradores tardíos (FOMO). Los vendedores aprovechan la liquidez para distribuir. La vela roja siguiente es los vendedores cubriéndose contra esa liquidez.

**Señal algorítmica propuesta**:
```
spike_ratio     = rango_vela / promedio_rango_20 → si > 2.5 = spike
bb_touch        = high > BB_upper
prev_consecutive = N velas previas en misma dirección ≥ 4
→ combinación = no entrar en spike, esperar RSI pattern (peak1 confirmado)
→ usar spike como contexto para elevar confianza de la señal RSI posterior
```

**Certeza**: Alta para identificar el spike. Media para la entrada óptima.
**Preguntas pendientes**: ¿Cuántas velas previas consecutivas es el umbral correcto? ¿4, 5, 3?

---

## Tabla Resumen

| Patrón | Certeza | Detectable hoy | Requiere desarrollo |
|--------|---------|----------------|---------------------|
| A — Proporcional + ruptura low | Alta | Parcial (CLV) | `rangoRatio` de vela techo |
| B — Wick rejection + BB | Alta | Parcial (CLV) | `wickRatio + bb_touch` |
| C — Cobertura verde grande | Media-alta | No | `coberturaRatio` post-peak |
| D — Vela de lucha | Media | No | Multi-vela: `rango vs cuerpo` |
| E — Absorción CLV engañoso | Media | Parcial (peak1 CLV) | Extender a 2 velas |
| F — Spike aislado | Alta | No | `spikeRatio + consecutivas` |

---

## Dudas Abiertas / Hipótesis a Validar

1. **¿El ratio de proporcionalidad tiene un rango óptimo universal o es específico por par?**
   AVAX es más volátil que SOL/ADA. Los ratios de rango podrían necesitar calibración por símbolo.

2. **¿El volumen de la vela techo es determinante por patrón?**
   Hipótesis: Patrón B (wick) es más confiable con vol alto. Patrón A (proporcional) con vol normal o bajo.

3. **¿La vela de lucha es señal confiable sin contexto?**
   Puede ser re-accumulation en tendencia alcista fuerte. El RSI 1h y la posición en BB son probablemente necesarios para distinguir.

4. **¿Estos patrones son simétricos para LONG?**
   Teóricamente sí (espejados). Pero en crypto el comportamiento bajista es más explosivo — los patrones de suelo pueden tener ratios distintos.

5. **¿El ancho de banda BB afecta la confiabilidad?**
   Hipótesis: En banda ancha (alta volatilidad) los patrones son más limpios. En banda comprimida pueden ser falsos positivos.

6. **¿Cuántas velas previas consecutivas marcan la diferencia en Patrón F?**
   4 pareció el umbral visual, pero 3 o 5 podrían funcionar mejor según el timeframe y el par.

---

## Integración con Sistema Actual — Opciones

### Opción 1 — Socket adicional en `peak1-quality`
Agregar un evaluador `candle-pattern.condition.ts` que recibe las últimas 4 velas cerradas y la posición en BB al momento de `PEAK1_FOUND`. Retorna `patternType` y ajusta score o `requirePeak2`.

```typescript
interface CandlePatternInput {
  last4Candles: { open: number; high: number; low: number; close: number; volume: number }[];
  bbUpper: number;
  vol20avg: number;
  direction: 'SHORT' | 'LONG';
}
interface CandlePatternResult {
  patternType: 'PROPORTIONAL_CAP' | 'WICK_REJECTION' | 'SPIKE' | 'ABSORPTION' | 'STRUGGLE' | 'COVERAGE' | 'NONE';
  confidence: number; // 0-1
  score: number;      // delta a sumar en peak1Quality
  requirePeak2: boolean;
}
```

### Opción 2 — Contexto extra en `forming-candle.worker`
Usar los patrones como ponderador del threshold de confirmación del worker.
- Patrón A o B detectado → CONFIRM_THRESHOLD baja de 2 a 1 (setup más limpio)
- Patrón E detectado (absorción) → CONFIRM_THRESHOLD sube a 3 (más dudoso)

### Opción 3 — Filtro pre-peak1 (scanner)
Detectar los patrones antes de que el RSI forme el failure swing completo, como alerta temprana.
Útil para Patrón F (spike): el spike avisa que el RSI pattern viene, da más tiempo para preparar.

---

## Próximos Pasos

1. **Investigar VSA (Volume Spread Analysis)** — todos los patrones tienen nombre en VSA:
   - Patrón A → "No Supply" / "Test after distribution"
   - Patrón B → "Upthrust" / "Supply Coming In"
   - Patrón D → "No Demand" / "Effort vs Result"
   - Patrón E → "Absorption" / "Composite Man distributing"
   - Patrón F → "Climax" / "Buying Climax"

2. **Investigar "Wide Spread Candle" detection algorítmica** — Patrón F especialmente.

3. **Backtest manual**: tomar 60 días de AVAX 15m e identificar cuántos techos caen en cada categoría de patrón. Estimar win rate por patrón.

4. **Validar simetría LONG** — ¿los mismos patrones espejados aplican a suelos?

---

*Creado: 2026-05-30 | Próxima revisión: post-investigación VSA + backtest*
