# BTC RSI Regime como Contexto de Calidad de Señal — IC Matrix

**Investigación:** Junio 2026  
**Motivación:** Incidente 2026-06-24 — 3 SLs simultáneas (OP/PEPE/XRP) durante push BTC.  
**Dataset:** 51,506 trades validados | 16 símbolos | Jun 2024 → Jun 2026 | OOS incluido.

---

## Hipótesis central

El RSI 15m de BTC actúa como **régimen macro** que condiciona la calidad de los peaks de los altcoins.  
Un peak de RSI en un alt mientras BTC empuja no es exhaustion propia — es arrastre de BTC.

---

## Clasificación de regímenes BTC

RSI 15m de BTC, ajustado por dirección (`rsiDir = btcRsi` para SHORTs, `100 - btcRsi` para LONGs):

| Régimen   | rsiDir      | Descripción |
|-----------|-------------|-------------|
| OVERSOLD  | < 45        | BTC oversold / cayendo |
| NEUTRAL   | 45 – 60     | BTC en zona equilibrada |
| ELEVATED  | 60 – 70     | BTC elevado, momentum alcista |
| BEAR_OB   | > 70        | BTC genuinamente sobrecomprado |

---

## Resultados: Matriz completa (51,506 trades)

### Mecanismo × Régimen BTC

| Mecanismo | OVERSOLD | NEUTRAL | ELEVATED | BEAR_OB |
|-----------|----------|---------|----------|---------|
| **CIMA**  | 97.9% n=5,475 | 96.9% n=19,105 | 96.3% n=4,570 | **94.7% n=476** ◄ |
| **M1A**   | 92.5% n=796 ◄◄ | 94.0% n=8,049 ◄ | 93.7% n=8,421 ◄ | **91.5% n=4,614** ◄◄ |

**Insight clave:** CIMA supera a M1A en todos los regímenes. La creencia de que "esperar M1A es más seguro" está invertida en los datos. CIMA en BTC NEUTRAL tiene WR 96.9% vs M1A en BTC NEUTRAL 94.0%.

---

### Peak RSI del altcoin × Régimen BTC

| Peak RSI  | OVERSOLD | NEUTRAL | ELEVATED | BEAR_OB |
|-----------|----------|---------|----------|---------|
| **< 52**  | 97.5% | 96.0% | 93.5% ◄ | **91.0%** ◄◄ |
| **52–60** | 97.5% | 96.6% | 96.4% | **95.9%** ← robusto |
| **60–70** | 94.1% | 96.2% | 95.7% | 92.3% ◄◄ |
| **70–80** | 89.0% ◄◄ | 92.3% ◄◄ | 94.4% ◄ | 92.5% ◄◄ |
| **> 80**  | 75.0% ◄◄ | 84.8% ◄◄ | 92.2% ◄◄ | 90.9% ◄◄ |

**Insights:**
- **Peak < 52 es el caso más sensible al régimen BTC.** Va de 97.5% (OVERSOLD) a 91.0% (BEAR_OB).
- **Peak 52–60 es robusto.** Mantiene WR ≥ 95.9% incluso con BTC sobrecomprado. No requiere filtro.
- **Peak > 70 en BTC OVERSOLD es paradójicamente malo** (89%): alt sobreextendido sin BTC que lo sostenga.

---

### Concurrencia simultánea × Régimen BTC

*(# alts con señal activa en la misma dirección en ±30 minutos)*

| Concurrencia | OVERSOLD | NEUTRAL | ELEVATED | BEAR_OB |
|--------------|----------|---------|----------|---------|
| **1 alt**    | 95.9% | 94.4% ◄ | 92.7% ◄◄ | **90.7%** ◄◄ |
| **2–3 alts** | 96.7% | 95.6% | 92.7% ◄◄ | **91.0%** ◄◄ |
| **4–5 alts** | 97.4% | 94.5% ◄ | 94.9% ◄ | **93.8%** ◄ |
| **6+ alts**  | 98.1% | **97.1%** | 95.3% | **91.5%** ◄◄ |

**Insight contraintuitivo:** Alta concurrencia (6+ alts) en BTC NEUTRAL tiene la mejor WR del sistema (97.1%). Indica un macro-peak genuino del mercado. En BTC BEAR_OB, la concurrencia alta (91.5%) es tan mala como baja (90.7%). **El régimen BTC es el factor dominante, no la concurrencia per se.**

---

### Combinaciones extremas

**Peores (n ≥ 20):**

| Mecanismo | Peak RSI | BTC Régimen | WR% | n |
|-----------|----------|-------------|-----|---|
| M1A | < 52 | BEAR_OB | 90.6% | 2,254 |
| M1A | < 52 | ELEVATED | 91.9% | 4,037 |
| M1A | > 80 | NEUTRAL | 84.8% | 79 |

**Mejores:**

| Mecanismo | Peak RSI | BTC Régimen | WR% | n |
|-----------|----------|-------------|-----|---|
| CIMA | < 52 | OVERSOLD | 97.9% | 4,386 |
| CIMA | < 52 | NEUTRAL | 97.0% | 13,303 |
| CIMA | 52–60 | NEUTRAL | 96.6% | 5,802 |
| M1A | 60–70 | NEUTRAL | 96.2% | 3,434 |

---

## Caso crítico validado: incidente 2026-06-24

Las 3 SLs del incidente:

| Trade | Mecanismo | m1_rsi | BTC RSI 15m | WR esperada del grupo |
|-------|-----------|--------|-------------|----------------------|
| PEPE  | CIMA      | 51.6   | ~78         | 91.0% (CIMA <52 + BEAR_OB) |
| XRP   | CIMA      | 53.6   | ~78         | 95.9% (CIMA 52-60 + BEAR_OB) |
| OP    | M1A       | 73.5   | ~78         | 91.5% (M1A + BEAR_OB) |

PEPE cayó exactamente en la peor combinación del sistema. XRP (52-60) y OP (M1A) también en zonas de riesgo elevado pero no crítico.

---

## Filtro quirúrgico propuesto

### Condición

```
VETO cuando: sig.mechanism === 'CIMA' AND sig.m1Rsi < 52 AND btcRsiDir > 70
```

Donde `btcRsiDir = btcRsi15m` para SHORTs, `100 - btcRsi15m` para LONGs.

### Justificación

- Aplica solo a **280 trades históricos** (0.54% del total)
- WR del grupo vetado: **91.0%** (vs 96.9% baseline CIMA)
- SL rate: **6.1%** (2× el baseline)
- CIMA 52–60 + BEAR_OB: WR 95.9% → **no se toca** (robusto)
- M1A en BEAR_OB (WR 91.5%): **fuera del scope** — afecta 4,614 trades, WR similar pero cambiar M1A requiere análisis aparte

### Impacto esperado

- Trades removidos: ~18/mes (280 en 24 meses / 16 símbolos)
- SLs evitados: ~17 históricos
- TPs/LOCKs skipeados: ~263 históricos
- **No es un filtro de PnL** — es un filtro de riesgo correlacionado

### Por qué el m1Rsi < 52 y no < 56

La zona 52–60 es robusta incluso en BEAR_OB (WR 95.9%). Solo el bucket < 52 muestra degradación severa (91.0%). Usar < 56 incluiría trades que no tienen el problema.

---

## Sobre "esperar M1A en lugar de CIMA durante BTC push"

Analizado y descartado con datos:
- Solo el **22% de las CIMAs vetadas** tienen un M1A posterior en ≤6h
- El WR del M1A posterior es **91.9%** — peor que la CIMA vetada (94.1%)
- El **78%** de las CIMAs vetadas no tendrían ningún trade sustituto

La estrategia "esperar M1A" no mejora el sistema — reduce drásticamente el volumen sin ganar calidad.

---

## Lo que NO se puede filtrar a nivel señal

El análisis de **10+ variantes de filtros BTC** (level, slope, delay, swing) mostró que:

1. **Filtro de nivel (BTC RSI > 65):** +0.6% WR pero elimina 45% de trades. Ratio 19:1 ganadores perdidos vs SLs evitados.
2. **Filtro de delay (esperar RSI < 65):** -5.7% WR. Destroys 1,934 TPs para salvar 5 SLs.
3. **Filtro de swing (caída ≥5pts + hold):** -3.2% a -5.8% WR en todas las variantes.

**Conclusión:** El riesgo del evento correlacionado (múltiples alts con SL simultáneo) es de **naturaleza de portfolio**, no de señal individual. El filtro CIMA <52 + BEAR_OB es el único quirúrgico con base estadística real.

---

## Recomendación de implementación

### Fase 1 — Filtro CIMA<52 + BEAR_OB (conservador, listo para integrar)

En `entry-executor.service.ts`, antes de ejecutar una señal CIMA:

```typescript
// Gate: CIMA peak muy bajo durante BTC sobrecomprado
if (signal.lupa_mechanism === 'CIMA' && signal.m1_rsi < 52) {
  const btcRsi15m = await this.getBtcRsi15m();
  const btcRsiDir = signal.direction === 'SHORT' ? btcRsi15m : (100 - btcRsi15m);
  if (btcRsiDir > 70) {
    this.logger.warn(`[CIMA_BTC_GATE] Vetando ${signal.symbol}: m1_rsi=${signal.m1_rsi} btcRsiDir=${btcRsiDir}`);
    return; // no ejecutar
  }
}
```

Se necesita un método `getBtcRsi15m()` que retorne el RSI Wilder 14 sobre las últimas velas 15m cerradas de BTCUSDT. Usar velas cerradas (no la vela en formación) para evitar lookahead.

### Fase 2 — Monitoreo en producción

Agregar al trade log:
- `btc_rsi15m_at_signal`: RSI 15m de BTC en el momento del peak del alt
- `btc_regime`: OVERSOLD/NEUTRAL/ELEVATED/BEAR_OB

Esto permite validar en OOS real si la distribución de outcomes sigue el patrón histórico.

---

## Archivos de test relacionados

```
scripts/backtesting-matrix/tests/
├── btc-slope-gate.ts       — Gate por slope BTC 1h (descartado)
├── btc-slope-gate-15m.ts   — Gate por slope/level BTC 15m (descartado)
├── btc-gate-delay.ts       — Delay hasta BTC RSI < 65 (descartado)
├── btc-gate-swing.ts       — Mini-swing BTC RSI (descartado)
├── mechanism-wr.ts         — Comparativa M1A vs CIMA general
├── cima-btc-cross.ts       — Tabla cruzada CIMA peak × BTC RSI
├── cima-to-m1a.ts          — ¿CIMA vetada precede a M1A? (22% sí, descartado)
└── btc-regime-matrix.ts    — Matriz completa (este documento)
```
