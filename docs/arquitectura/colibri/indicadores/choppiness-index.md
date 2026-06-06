# Choppiness Index (CI) — Índice de Choppiness

**Autor:** Bill Dreiss (trader australiano de commodities)  
**Base teórica:** Chaos theory + fractal mathematics  
**Período estándar:** 14 velas  
**Relevancia en nuestro sistema:** selector de régimen primario (CI < 50 → T1+ET, CI > 62 → BB_DUAL)

---

## Qué mide

El CI mide qué tan "eficiente" fue el movimiento del precio en N períodos.

**Pregunta que responde:** ¿El precio usó su energía (volatilidad) para avanzar en una dirección,
o la desperdició en zigzag sin llegar a ningún lado?

```
CI → 100 (máximo lateral):
  El precio se movió mucho (ATR acumulado alto) pero no llegó a ningún lado
  (rango total alto - bajo pequeño). Toda la energía fue en zigzag.
  
CI → 0 (máximo trending):
  Toda la volatilidad fue en una dirección. El camino del precio fue directo.
  ATR acumulado ≈ High14 - Low14
```

---

## Fórmula

```
CI = 100 × log₁₀(ΣATRᵢ / (Max₁₄_High - Min₁₄_Low)) / log₁₀(14)

Donde:
  ΣATRᵢ           = suma de los ATR individuales de las últimas 14 velas (camino total)
  Max₁₄_High      = máximo high de las últimas 14 velas
  Min₁₄_Low       = mínimo low de las últimas 14 velas
  (Max-Min)        = rango neto del período (distancia real avanzada)
  
  División: ΣATRᵢ / (Max-Min) = cuántas veces el camino fue mayor al progreso neto
  log₁₀ / log₁₀(14): normalización para que el resultado quede entre 0 y 100
```

**Interpretación geométrica:**
Si el precio fue de A a B en línea recta: ΣATRᵢ ≈ (Max-Min) → CI ≈ 0 (trending).
Si el precio fue de A al mismo A pero zigzagueando: ΣATRᵢ >> (Max-Min) → CI → 100 (lateral).

---

## Thresholds — Fibonacci y los nuestros

Dreiss eligió los umbrales basándose en las proporciones de Fibonacci:

```
Dreiss (original, commodities/acciones):
  CI > 61.8 (= 100 × 0.618): ranging/lateral
  CI < 38.2 (= 100 × 0.382): trending
  CI entre 38.2-61.8: zona gris / transición

Nuestros thresholds (calibrados empíricamente en backtest 13.2 meses, crypto futuros):
  CI > 62:    BB_DUAL activo (coincide con Dreiss)
  CI 50-62:   Zona gris — habilitar con ADX < 20 como gate adicional
  CI < 50:    T1+ET activo (más conservador que Dreiss)
```

**Por qué 50 en vez de 38.2 para T1+ET:**
En crypto mid-cap, un CI de 45 puede ser un trend real o un lateral ruidoso.
El backtest mostró que T1+ET tiene WR > 60% solo cuando CI < 50 con claridad.
Usar 38.2 como Dreiss deja demasiadas señales falsas en la zona 38-50.

---

## CI en el tiempo — señales de transición

El CI no solo importa como valor puntual sino como trayectoria:

```
CI bajando desde zona alta (65 → 55 → 45):
  → El mercado está ganando dirección
  → Si venía de BB_DUAL zone: preparar cierre, T1+ET puede estar cerca
  → CI velocity = CI[ahora] - CI[hace 5 velas] (negativo = cayendo)

CI subiendo desde zona baja (40 → 50 → 62):
  → El mercado está perdiendo dirección (se consolida)
  → T1+ET pierde edge, BB_DUAL puede estar cerca
  → Oportunidad de esperar el plateau para BB_DUAL entrada

CI estable > 62 por 10+ velas:
  → Lateral confirmado y sostenido → BB_DUAL con máxima confianza
  
CI oscilando 55-65 sin confirmar dirección:
  → Zona ambigua → esperar ADX < 20 para confirmar lateral genuino
```

---

## Limitaciones del CI solo

**Lo que CI no distingue:**

```
Caso A: CI = 58, precio haciendo higher highs cada hora
  → El precio tiene dirección, BB_DUAL sería incorrecto
  
Caso B: CI = 58, precio oscilando sin estructura
  → Lateral genuino, BB_DUAL podría funcionar

El CI ve ambos casos igual. El ADX los distingue:
  Caso A: ADX sube (hay dominancia direccional)
  Caso B: ADX bajo (no hay dominancia)
```

→ Por eso CI + ADX es más robusto que CI solo para definir "lateral" en zona gris.

---

## CI en nuestro código

```typescript
// Ya implementado en SqueezeService (scripts/motor/src/squeeze/)
// y en los scripts de backtest

export function calcCI(highs: number[], lows: number[], closes: number[], period = 14): number[] {
  const ci = new Array(closes.length).fill(50);
  for (let i = period; i < closes.length; i++) {
    let atrSum = 0, maxHigh = -Infinity, minLow = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      const prevC = j === 0 ? closes[j] : closes[j - 1];
      atrSum += Math.max(highs[j] - lows[j], Math.abs(highs[j] - prevC), Math.abs(lows[j] - prevC));
      if (highs[j] > maxHigh) maxHigh = highs[j];
      if (lows[j] < minLow) minLow = lows[j];
    }
    const range = maxHigh - minLow;
    ci[i] = range > 0
      ? Math.max(0, Math.min(100, 100 * Math.log10(atrSum / range) / Math.log10(period)))
      : 50;
  }
  return ci;
}
```

---

## Distribución en nuestros datos (17 símbolos, 13.2 meses)

```
CI < 45  (trending claro):  ~15% del tiempo
CI 45-50 (trending leve):   ~12% del tiempo → T1+ET WR ≈ 60-63%
CI 50-56 (zona gris baja):  ~28% del tiempo → BBdual WR ≈ 59-61%
CI 56-62 (zona gris alta):  ~42% del tiempo → BBdual WR ≈ 65-70%
CI > 62  (lateral puro):     ~3% del tiempo → BBdual WR ≈ 71-72%

El lateral "puro" (CI>62) es raro. La zona gris (50-62) es el 70% del tiempo.
→ Si CI+ADX expande el universo en esa zona, el upside es enorme.
```

---

*Documento creado: 2026-06-03*  
*Referencia: `docs/arquitectura/colibri/indicadores/adx.md`*  
*Referencia: `docs/arquitectura/colibri/indicadores/rsi-cardwell.md`*
