# Filtros de Tendencia Multi-Timeframe — Investigación y Diseño

> Creado: 2026-05-25
> Contexto: investigación activa post-incidente LINK/AVAX (3-4 SL en tendencia alcista clara)
> Objetivo: diseñar un sistema de filtros robusto, no reactivo, basado en estructura real

---

## El problema que queremos resolver

Colibrí es un sistema de mean-reversion. Su edge existe cuando el precio oscila dentro de
un rango. Cuando hay tendencia sostenida, el sistema genera señales técnicamente válidas
(precio toca BB) que son pullbacks dentro de la tendencia — no reversiones.

**El sistema no está roto. Le falta saber en qué contexto de mercado está operando.**

El incidente del 2026-05-25 (LINK 3 SHORTs perdedores, AVAX re-entradas en cadena) sucedió
porque el motor desconocía que ambas coins venían "walking the upper band" desde las 24h
anteriores, con BOS verde en 15m y 1h activos todo el día.

---

## Lo que ya implementamos (2026-05-25)

### smc1hBias como penalización de score

```
onSignal():
  smc1hBias = SmcService.getSmc({ symbol, interval: '1h' }).swingBias
  → avax.filter: SHORT + BULLISH → score -2
  → link.filter: SHORT + BULLISH → score -1
```

**Es correcto, pero incompleto.** Razones:

1. Usa 1h como timeframe primario. La investigación confirma que 4h debería ser la autoridad macro.
2. Es una penalización binaria. No captura la severidad del bias ni si el precio está en fase de impulso o corrección.
3. No detecta FVGs abiertos ni OBs sin mitigation que son obstáculos institucionales concretos en el camino del SHORT.

---

## Lo que encontró la investigación

### Hallazgo 1: Jerarquía de timeframes es asimétrica

La investigación (ICT / SMC framework) valida que en trading intradiario:

```
4h = tendencia macro (domina todo)
1h = contexto estructural (¿en qué fase estamos?)
15m = timing de entrada (cuándo, nunca qué dirección)
```

**El 4h es el que manda.** El 1h puede mostrar un CHoCH bajista mientras el 4h sigue
con BOS alcista activo — en ese caso, el CHoCH de 1h es una trampa.

Implicación directa: si `smc4hBias == BULLISH`, ningún SHORT en 15m debería tener alta
confianza, sin importar lo que diga el 1h.

### Hallazgo 2: FVG — la razón institucional de los pullbacks

Cuando el precio hace un movimiento impulsivo alcista que deja un Fair Value Gap (gap
entre high de vela i-2 y low de vela i), ese gap atrae al precio de vuelta para llenarlo.

El precio bajando a llenar un FVG parece un SHORT válido. No lo es — es el retroceso
esperado e institucional del movimiento. Los SHORTs en esa zona tienen WR estructuralmente
bajo porque el precio tiene razón institucional para rebotar ahí.

AVAX del 2026-05-25: el impulso de las 08:00 UTC muy probablemente dejó FVGs en 15m/1h.
Nuestras entradas SHORT entre las 09:48 y 14:31 fueron directamente en zonas de reclamación.

### Hallazgo 3: Walking the Band es detectable antes de la señal

El fenómeno de "walking the upper band" tiene una firma estadística clara:

```
closes_above_bb_upper >= 3 en las últimas N velas de 1h → tendencia alcista sostenida
```

Este dato estaba disponible antes de la primera entrada SHORT de LINK. Si lo hubiéramos
calculado a las 09:41 UTC, habríamos visto 6+ cierres en o por encima de BB superior 1h.
Eso es una señal proactiva, no reactiva.

### Hallazgo 4: El bias scoring es mejor que el veto binario

La investigación sobre confluence scoring en SMC sugiere que un scoring ponderado por
severidad es más robusto que vetos on/off:

```
Peso 4h: 60%
Peso 1h: 30%
Peso walking_band: 10%

bias_composite = weighted_sum(smc4hBias, smc1hBias, walking_band_intensity)

Penalidad escalonada:
  composite > 0.7 → -4 pts (casi veto)
  composite 0.5–0.7 → -2 pts
  composite 0.3–0.5 → -1 pt
  composite < 0.3  → sin penalidad adicional
```

---

## Diseño del sistema de filtros — próxima evolución

### Nivel 1 (inmediato): migrar a 4h como primaria

**Cambio mínimo, máximo impacto.**

Actualmente:
```typescript
smc1hBias = SmcService.getSmc({ symbol, interval: '1h' }).swingBias
```

Propuesta:
```typescript
smc4hBias = SmcService.getSmc({ symbol, interval: '4h' }).swingBias
smc1hBias = SmcService.getSmc({ symbol, interval: '1h' }).swingBias
```

Aplicación:
```
smc4hBias BULLISH → -3 pts (domina, es la autoridad macro)
smc1hBias BULLISH (adicional al 4h) → -1 pt extra
smc1hBias BULLISH solo (4h neutral) → -1 pt (señal más débil)
```

**Prerequisito: validar en el analyzer si smc4hBias tiene mayor diferencial de WR que smc1hBias.**
Ya tenemos datos de backtest 365d con smc4hBias. El análisis del 2026-05-25 mostró:
- AVAX: BEARISH 4h → WR 63.9% vs BULLISH → 56.1% (Δ 7.8pp)
- LINK: BEARISH 4h → WR 61.9% vs BULLISH → 56.9% (Δ 5.0pp)

### Nivel 2 (próxima iteración): walking band detection

**Detectar proactivamente que el precio está en fase de continuación, no de reversión.**

```typescript
// En RsiPatternFilter o nuevo WalkingBandFilter
getRecentBbWalks(symbol: string, interval: '1h'): number {
  const candles = this.buffer.get(`${symbol}:1h`);
  if (!candles || candles.length < 20) return 0;
  
  const last20 = candles.slice(-20);
  const bb = calculateBB(last20, period=20, std=2);
  
  // Contar cierres consecutivos encima de BB superior (walking phase)
  let walks = 0;
  for (let i = last20.length - 1; i >= 0; i--) {
    if (last20[i].close >= bb[i].upper) walks++;
    else break; // solo consecutivos desde el final
  }
  return walks;
}

// En el filtro:
if (walks >= 3 && smc1hBias === 'BULLISH') {
  score -= 2; // penalización adicional por walking phase
}
if (walks >= 5) {
  score -= 3; // tendencia fuerte sostenida
}
```

**Importante:** el buffer 1h necesita existir o construirse. Actualmente el buffer de
RsiPatternFilter es 15m. Esto requiere arquitectura nueva o consultar SmcService para
que calcule el bb_walk sobre sus velas internas.

### Nivel 3 (desarrollo significativo): FVG detection

**El cambio de mayor impacto potencial.**

Detectar si hay Fair Value Gaps bullish activos (sin mitigation) entre el precio actual
y el TP del SHORT propuesto. Si los hay, el precio probablemente rebotará antes de llegar.

```typescript
interface FvgZone {
  type: 'BULLISH' | 'BEARISH';
  high: number;       // techo del gap
  low: number;        // piso del gap
  timestamp: string;  // cuándo se formó
  mitigated: boolean; // ¿el precio ya lo tocó?
}

function detectFvgs(candles: Candle[]): FvgZone[] {
  const fvgs: FvgZone[] = [];
  for (let i = 1; i < candles.length - 1; i++) {
    const prev = candles[i - 1];
    const next = candles[i + 1];
    
    if (prev.high < next.low) {
      // Bullish FVG: gap entre high[i-1] y low[i+1]
      fvgs.push({ type: 'BULLISH', high: next.low, low: prev.high,
                  timestamp: candles[i].ts, mitigated: false });
    }
    if (prev.low > next.high) {
      // Bearish FVG: gap entre low[i-1] y high[i+1]
      fvgs.push({ type: 'BEARISH', high: prev.low, low: next.high,
                  timestamp: candles[i].ts, mitigated: false });
    }
  }
  return fvgs;
}
```

**Uso como filtro:**
```
Para un SHORT en precio P con TP en T:
  → Buscar FVGs bullish sin mitigation donde low > T y low < P
  → Si hay ≥1 FVG bullish entre precio y TP:
     → el SHORT tiene un obstáculo institucional en el camino
     → score -= 2 (o bloquear si está muy cerca del precio actual)
```

**Prerequisito:** SmcEngine necesita implementar FVG detection. Se puede agregar como
nuevo método sin romper la interfaz existente.

---

## Qué NO tiene sentido hacer ahora

### ML Classifier

La investigación encontró que XGBoost/LightGBM sobre features SMC puede mejorar WR
significativamente. Sin embargo:

- Necesitamos mínimo 2000-5000 trades para entrenar con features nuevas
- Actualmente tenemos ~400-600 trades por símbolo en backtest
- El ruido en datos pequeños hace que el modelo overfitte

**Decisión: descartar hasta tener ≥2000 trades reales por símbolo.**

### Order Blocks completos

Los Order Blocks requieren:
1. Identificar el último BOS correctamente
2. Encontrar la última vela opuesta antes de ese BOS
3. Validar mitigation en tiempo real

Esto es implementable pero agrega complejidad significativa al SmcEngine.
Necesitamos primero validar FVGs (más simples y con efecto similar) antes de agregar OBs.

### Liquidity sweep detection por k-means

Elegante pero requiere calibración costosa. `mechaPct` ya captura parte del fenómeno
(velas con mechas largas). Refinar mechaPct es más eficiente que construir un detector
nuevo desde cero.

---

## Preguntas abiertas para validar con el analyzer

Antes de implementar Nivel 1 (migración a 4h), correr el analyzer con estas queries:

1. **¿smc4hBias supera a smc1hBias en diferencial de WR?**
   Si Δ WR en 4h > Δ WR en 1h para AVAX/LINK → migrar a 4h como primaria

2. **¿El efecto invertido de NEAR/SOL aplica también en 4h?**
   Si en NEAR el smc4hBias BULLISH sigue mejorando el WR de SHORTs → confirmar que no tocar

3. **¿Cuántos de los SHORTs SL_HIT del 2026-05-25 hubieran sido bloqueados con smc4hBias?**
   Aplicar filtro retroactivamente a los trades del día para validar efectividad

4. **¿walking_band_1h correlaciona con SL_HIT en LINK/AVAX?**
   Si los días con 3+ cierres sobre BB superior 1h tienen WR SHORT < 55% → implementar el filtro

---

## Roadmap de implementación

```
[ ] FASE A (inmediata, 1 sesión):
    Correr analyzer con smc4hBias en lugar de smc1hBias
    Validar diferencial de WR por símbolo
    Decisión: ¿migrar a 4h como primaria o usar ambos?

[ ] FASE B (si A valida): migración a smc4hBias
    Cambio en ColibriService.onSignal(): agregar getSmc interval='4h'
    Cambio en ColibriSignal: agregar campo smc4hBias?
    Actualizar avax.filter.ts y link.filter.ts con nueva lógica de pesos

[ ] FASE C (próxima iteración): walking band detection
    Agregar buffer de velas 1h en SmcService o nuevo servicio
    Implementar getRecentBbWalks() como método de SmcService
    Integrar en filtros per-símbolo

[ ] FASE D (desarrollo significativo): FVG detection
    Agregar detectFvgs() en SmcEngine
    Exponer FVGs activos en SmcResult
    Usar en filtros per-símbolo: bloquear SHORT si FVG bullish entre precio y TP

[ ] FASE E (post 2000+ trades): ML classifier
    Features: bb_pct, smc4hBias, smc1hBias, walking_band, fvg_nearby, mechaPct, volRatio
    Target: SL_HIT vs (TP_HIT + RECONCILER_PROFIT)
    Modelo: LightGBM con cross-validation temporal (no random split)
```

---

## Referencia de código externo estudiado

Librerías Python de SMC open-source que implementan conceptos relevantes:

- [joshyattridge/smart-money-concepts](https://github.com/joshyattridge/smart-money-concepts)
  → BOS/CHoCH, Order Blocks, FVG detection — referencia de implementación
  
- [profittown-sniper-smc](https://github.com/manuelinfosec/profittown-sniper-smc)
  → Sistema que combina BOS + OB + Liquidity Sweep con AND logic (todas las condiciones deben cumplirse)
  → Arquitectura de "multi-condición" que podemos adaptar

- [crypto-liquidity-ai-trading-bot](https://github.com/aitradingbotspro/crypto-liquidity-ai-trading-bot)
  → K-Means clustering para detectar liquidity pools
  → Referencia de implementación de stop-loss clustering detection

---

*Documento creado: 2026-05-25*
*Próxima actualización: después de correr analyzer con smc4hBias*
