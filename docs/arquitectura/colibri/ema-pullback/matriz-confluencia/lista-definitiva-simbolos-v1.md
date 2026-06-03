# Lista Definitiva de Símbolos — Modelo T1+ET
*Fecha: 2026-06-02 | Branch: feat/new-perspective*
*Base: 13 meses 15m | $300 × 10x leverage | SL 1% / TP 1%*

---

## Tabla maestra

| Símbolo | Tier | Modelo | N/mes | WR% | $/mes | Filtros activos (nuevo modelo) |
|---|---|---|---|---|---|---|
| **APT** | 1 | BOTH | 4.8 | 62.5% | **$36** | NO h9/h17 SHORT \| mecha≥50% SHORT |
| **SUI** | 1 | BOTH | 5.6 | 60.8% | **$36** | NO h4/h17/h19/h22 SHORT \| mecha≥50% SHORT |
| **OP** | 1 | BOTH | 4.9 | 61.5% | **$34** | — |
| **ATOM** | 1 | BOTH | 3.9 | 64.7% | **$34** | — |
| **INJ** | 1 | T1 | 3.3 | 65.1% | **$30** | — |
| NEAR | 2 | BOTH | 4.1 | 61.1% | $27 | NO h≥21 (ambas dirs) \| mecha≥60% |
| WLD | 2 | T1 | 4.5 | 60.0% | $27 | — |
| SOL | 2 | BOTH | 5.9 | 56.4% | $23 | NO SHORT h≥21 |
| RUNE | 2 | ET | 1.4 | 73.7% | $20 | — |
| LINK | 2 | BOTH | 4.9 | 56.3% | $18 | — |
| ARB | 2 | BOTH | 5.3 | 55.7% | $18 | — |
| LDO | 2 | BOTH | 6.4 | 54.8% | $18 | — |
| PENDLE | 2 | BOTH | 3.9 | 56.9% | $16 | — |
| SEI | 3 | T1 | 3.2 | 57.1% | $14 | — |
| DOT | 3 | T1 | 5.4 | 53.5% | $11 | NO SHORT h18/h19 \| mecha≥60% SHORT |
| AVAX | 3 | T1 | 3.9 | 54.9% | $11 | mecha≥60% SHORT |
| TIA | WATCH | ET | 0.5 | 83.3% | $9 | — N=6, insuficiente |

**TOTAL: 948 señales | 71.8/mes | $382/mes estimado**

---

## Filtros — qué cambió vs scanner anterior

Los filtros del scanner viejo (BB dual) fueron calibrados con datos de ese modelo.
Con el nuevo modelo (MACD 1h + squeeze), algunos vetos ya no aplican:

| Filtro anterior | Estado en nuevo modelo | Razón |
|---|---|---|
| APT SHORT h23 | ❌ ELIMINADO | 2/2 TP con nuevo modelo — MACD 1h ya filtra calidad nocturna |
| DOT vol<0.5x | ❌ ELIMINADO | 1/1 TP con nuevo modelo — squeeze + MACD 1h sustituye el filtro de vol |
| APT SHORT h9/h17 | ✅ MANTENER | 0% WR — válido en ambos modelos |
| SUI SHORT h4/h17/h19/h22 | ✅ MANTENER | 0% WR en todos |
| NEAR h≥21 | ✅ MANTENER | 33% WR, -$30 neto |
| SOL SHORT h≥21 | ✅ MANTENER | 0% WR |
| DOT SHORT h18/h19 | ✅ MANTENER | 0% WR |
| Mechas extremas (≥50-60%) | ✅ MANTENER | 0-33% WR según símbolo |

---

## Clasificación por tier

### Tier 1 — operar siempre ($30+/mes)
**APT · SUI · OP · ATOM · INJ**
- WR ≥ 60.8% en todos
- N ≥ 3.3/mes — frecuencia operativa real
- INJ: solo T1, sin ET edge

### Tier 2 — operar con capital normal ($15-29/mes)
**NEAR · WLD · SOL · RUNE · LINK · ARB · LDO · PENDLE**
- RUNE: solo ET, T1 pierde — nunca mezclar
- LINK: LONG bias (SHORT perde históricamente)
- LDO: mayor frecuencia del portfolio (6.4/mes) pero WR más bajo

### Tier 3 — operar con capital reducido ($10-14/mes)
**SEI · DOT · AVAX**
- DOT: CI estricto (<45 es el límite, con <42 era mejor — monitorear)
- AVAX: funciona bien en T1, malo en ET

### WATCH — no operar aún
**TIA**: WR 83.3% pero N=6 en 13 meses = estadísticamente inválido.
Acumular más datos antes de operar con capital real.

---

## scanner.config.ts — MODEL_MAP definitivo

```typescript
export const MODEL_MAP: Record<string, ModelType> = {
  // Tier 1
  APTUSDT:    'BOTH',
  SUIUSDT:    'BOTH',
  OPUSDT:     'BOTH',
  ATOMUSDT:   'BOTH',
  INJUSDT:    'T1',
  // Tier 2
  NEARUSDT:   'BOTH',
  WLDUSDT:    'T1',
  SOLUSDT:    'BOTH',
  RUNEUSDT:   'ET',
  LINKUSDT:   'BOTH',
  ARBUSDT:    'BOTH',
  LDOUSDT:    'BOTH',
  PENDLEUSDT: 'BOTH',
  // Tier 3
  SEIUSDT:    'T1',
  DOTUSDT:    'T1',
  AVAXUSDT:   'T1',
  // WATCH — activar cuando N >= 40
  // TIAUSDT: 'ET',
};
```

---

## Filtros por símbolo — implementación en scanner

```typescript
// Filtros a mantener en el nuevo scanner
// Retorna string (razón del veto) o null (pasar)
export function applySymbolFilter(
  symbol: string,
  direction: 'LONG' | 'SHORT',
  hourUTC: number,
  volRatio: number,
  mechaPct: number,
): string | null {
  switch (symbol) {
    case 'APTUSDT':
      if (direction === 'SHORT' && [9, 17].includes(hourUTC))
        return `APT SHORT h${hourUTC} — veto (0% WR)`;
      if (direction === 'SHORT' && mechaPct >= 50)
        return `APT SHORT mecha ${mechaPct.toFixed(0)}% >= 50%`;
      break;
    case 'SUIUSDT':
      if (direction === 'SHORT' && [4, 17, 19, 22].includes(hourUTC))
        return `SUI SHORT h${hourUTC} — veto (0% WR)`;
      if (direction === 'SHORT' && mechaPct >= 50)
        return `SUI SHORT mecha ${mechaPct.toFixed(0)}% >= 50%`;
      break;
    case 'NEARUSDT':
      if (hourUTC >= 21)
        return `NEAR h${hourUTC} >= 21 — veto ambas dirs`;
      if (mechaPct >= 60)
        return `NEAR mecha ${mechaPct.toFixed(0)}% >= 60%`;
      break;
    case 'SOLUSDT':
      if (direction === 'SHORT' && hourUTC >= 21)
        return `SOL SHORT h${hourUTC} >= 21`;
      break;
    case 'DOTUSDT':
      if (direction === 'SHORT' && [18, 19].includes(hourUTC))
        return `DOT SHORT h${hourUTC} — veto`;
      if (direction === 'SHORT' && mechaPct >= 60)
        return `DOT SHORT mecha ${mechaPct.toFixed(0)}% >= 60%`;
      break;
    case 'AVAXUSDT':
      if (direction === 'SHORT' && mechaPct >= 60)
        return `AVAX SHORT mecha ${mechaPct.toFixed(0)}% >= 60%`;
      break;
  }
  return null;
}
```

---

*Dataset: `ema-bb-integrated-configs-2026-06.cjs` + `analyze-vetados.cjs`*
*Próximo paso: integrar `applySymbolFilter` en el scanner TS + smoke test*
