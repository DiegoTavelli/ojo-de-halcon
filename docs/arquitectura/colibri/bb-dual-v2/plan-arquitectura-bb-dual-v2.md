# BB Dual v2 — Arquitectura

**Estado:** Planificación  
**Contexto:** El BB dual original (colibri-scanner.cjs) funciona bien en mercado lateral pero no tiene
contexto de ciclo de mercado ni de squeeze. Resultado: entra en tendencias donde pierde. Esta versión
usa los servicios del motor (Squeeze, MACD, RSI) como gates de contexto para activarse solo en su
habitat natural: lateralización real sin squeeze activo.

---

## El problema del BB dual original

```
BB dual original:
  Dispara cuando precio toca banda superior o inferior (20 SMA ± 2σ)
  Sin filtro de contexto → entra en tendencias fuertes
  → en trending: el precio "toca la banda" y sigue en la misma dirección → SL
  → en lateral: rebota desde la banda → TP ✅
```

El mercado lateral sin squeeze es exactamente donde T1/ET no genera señales.
Los dos sistemas son complementarios si BB dual se activa solo cuando T1/ET duerme.

---

## Condiciones de activación BB dual v2

### Gates obligatorios (todos deben cumplirse)

```
1. sqzOn = false           → no hay squeeze activo (T1/ET ya cubre eso)
2. CI14 > 50               → mercado lateralizando, no trending
3. MACD 1h flat o débil    → |histogram| < threshold dinámico
4. RSI 1h en zona extrema  → SHORT: RSI1h > 65 | LONG: RSI1h < 35
5. sqzDur == 0 por ≥ N velas → squeeze terminó hace tiempo (no post-release inmediato)
```

### Gate adicional por dirección

```
SHORT:
  precio toca bbUpper (como antes)
  RSI 15m > 60 (sobrecomprado en TF de entrada)
  funding ≥ 0 (no shortar con funding negativo)

LONG:
  precio toca bbLower
  RSI 15m < 40 (sobrevendido en TF de entrada)
```

---

## Diagrama de flujo

```
colibri-scanner-v2.cjs (nuevo)
        │
        ▼
  tick cada 60s
        │
        ├─ GET /squeeze/:symbol   ← SqueezeService (motor)
        │    sqzOn, CI14, sqzDur
        │
        ├─ GET /macd/:symbol/direction   ← MacdService (motor)
        │    isBull, isBear, histogram
        │
        ├─ [GATE 1] sqzOn = false?  → NO → skip
        ├─ [GATE 2] CI14 > 50?      → NO → skip
        ├─ [GATE 3] MACD flat?      → NO → skip
        │
        ├─ precio toca banda? (bbUpper SHORT / bbLower LONG)
        │    usa curHigh/curLow de la respuesta squeeze
        │
        ├─ [GATE 4] RSI 1h extremo?  → GET /rsi/:symbol (motor)
        │
        └─ POST /colibri/signal → motor
             source: 'BB_DUAL_V2'
             bb_pct: calculado real
             mechaPct, funding, obRatio, btcBias (igual que ema-scanner)
```

---

## Diferencias vs BB dual original

| Aspecto | BB dual original | BB dual v2 |
|---------|-----------------|------------|
| Squeeze activo | Entra igual | Gate: skip si sqzOn |
| Trending | Entra (pérdidas) | Gate: skip si CI14 < 50 |
| MACD context | Sin check | Gate: skip si momentum fuerte |
| RSI extremo | Sin check | Gate obligatorio RSI1h |
| Servicios motor | Ninguno | Squeeze + MACD + RSI |
| Fuente en señal | undefined | `'BB_DUAL_V2'` |
| stale favorable | Aplica (precio en banda) | Aplica (igual que ET) |
| SL gate bb_pct | Calculado real | Calculado real (igual que v2 ema-scanner) |

---

## Integración con el motor

El motor ya recibe señales de múltiples fuentes sin cambios:
- `source: undefined` → BB dual legacy (si se reactiva)
- `source: 'T1'` → stale favorable bypass (fix ya deployado)
- `source: 'ET'` → stale favorable aplica
- `source: 'BB_DUAL_V2'` → stale favorable aplica (precio en banda = ancla válida)

El `signal_cooldown` de 90min previene que BB dual v2 y ema-scanner disparen
en el mismo símbolo simultáneamente.

---

## Ecosistema PM2

```javascript
// ecosystem.config.cjs — cuando esté listo:
{
  name: 'bb-scanner-v2',
  script: 'scripts/bb-scanner/dist/main.js',   // nuevo proyecto, misma estructura que ema-scanner
  env: { MOTOR_URL: 'http://localhost:7331' }
}
```

Mismo patrón arquitectónico que ema-scanner-v2:
- Thin scanner PM2 standalone TypeScript
- Llama endpoints del motor para contexto
- POST a `/colibri/signal`
- Sin lógica de filtrado (eso queda en motor)

---

## Símbolos candidatos para BB dual v2

Los mejores para lateralización histórica (según backtest grid Pilar 1):
- SOLUSDT, ADAUSDT, XRPUSDT (ya en Pilar 1 neutral validado)
- De los 17 del ema-scanner: SOL, ATOM, DOT (CI más alto, menos trending)

Validar con `BinanceCustomGridCandidateAnalyzer` (Kaufman ER) antes de activar:
- ER < 0.3 en últimas 4 semanas → lateralizando → candidato BB dual v2
- ER > 0.5 → trending → dejar para T1/ET

---

## Pendientes antes de implementar

1. **Validar mercado lateral** — esperar condiciones reales para backtestear
2. **RSI endpoint en motor** — verificar si ya existe `/rsi/:symbol` o crearlo
3. **Calibrar MACD threshold** — cuánto es "flat" (`|histogram| < X`)
4. **Backtest** — correr en datos históricos del periodo Feb-Mar 2026 (lateral confirmado)
5. **Símbolo piloto** — arrancar con SOL o ATOM, validar 2 semanas, luego escalar

---

## Referencias

- BB dual original: `scripts/monitor/colibri-scanner.cjs`
- Arquitectura ema-scanner: `docs/arquitectura/colibri/ema-pullback/plan-arquitectura-scanner-v2.md`
- Servicios motor disponibles: `docs/api-reference/capacidades-mcp.md`
- Backtest grid lateral: `docs/analisis-mercado/backtest-compounding.md`
