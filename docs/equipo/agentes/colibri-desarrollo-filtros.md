# Colibrí — Desarrollo y validación de filtros

## Arquitectura de filtros

- Filtros por símbolo: `scripts/motor/src/colibri/filters/[symbol].filter.ts`
- Cada filtro tiene rama `_short` (validada, no tocar) y `_long` (laboratorio)
- Filtros globales pre-entrada: `entry-filters/` — BtcMomentumFilter (1°), MicroMomentumFilter (2°)
- La función pública `filterSOL(s)` enruta a `filterSOL_short` o `filterSOL_long` según `s.direction`

## Pipeline de pruebas — orden obligatorio

### PASO 1 — Descarga de trades mecánicos (CJS)

```bash
node scripts/backtesting/pilar2-direccional/experiments/colibri-smcbb-backtest.cjs \
  --symbol=SOLUSDT --months=12 [--direction=long]
```

- Genera: `binance-front/public/pilar2/colibri-smcbb-SOLUSDT-trades.json`
- **REUTILIZAR** si el archivo tiene menos de 1 semana — no re-descargar por cada iteración de filtro
- El CJS llama a Binance directamente (mismos datos que producción)
- Solo re-descargar si cambiaron parámetros del backtest (TP/SL/período) o pasó demasiado tiempo

### PASO 2 — Validar filtro TypeScript con populate (iterar aquí)

```bash
npx tsx scripts/backtesting/pilar2-direccional/colibri/populate.ts \
  --symbol=SOLUSDT --simulate
```

- Aplica **directamente** los filtros `.ts` del motor — sin duplicación de lógica, sin CJS
- `--simulate`: solo muestra resultado, no sobreescribe el JSON
- Omitir `--simulate` para escribir `claudeDecision` en el JSON (para la UI frontend)
- También simula MicroMomentum 1m contra datos históricos de Binance

**Flujo de iteración:**
1. Modificar `filterSOL_long` (o el símbolo que sea)
2. Correr `populate --simulate`
3. Ver resultado → ajustar → repetir
4. Sin build, sin restart del motor durante la iteración
5. Solo buildear y reiniciar cuando el filtro esté validado y listo para producción

## Cómo interpretar resultados de populate

```
MECÁNICO      → baseline sin ningún filtro (todo lo que detecta el scanner)
CLAUDE        → después del filtro por símbolo (filterSOL_long / filterSOL_short)
MICRO-MOMENTUM → después de ambos filtros — resultado final equivalente a producción

VETOS por tipo:
  PnL evitado negativo → veto funciona, evita pérdidas ✅
  PnL evitado positivo → veto filtra ganadores — revisar si vale la pena ⚠️

Ganadores salteados %:
  <35% → filtro razonable
  35-50% → algo estricto, evaluar bajar threshold
  >50% → demasiado estricto, se está perdiendo demasiado upside
```

## Análisis de trades para calibrar filtros

Cuando el populate no es suficiente para entender por qué algo falla, analizar el JSON directamente:

```js
// Leer trades y agrupar por hora, RSI, vol, BTC bias, mecha
const data = JSON.parse(fs.readFileSync('...colibri-smcbb-SOLUSDT-trades.json'));
const longs = data.trades.filter(t => t.direction === 'LONG');
// → bucketing por hourUTC, rsi15m, volRatio, btcBias, mechaPct
```

Esto revela señales reales con N suficiente para calibrar pesos y vetos.

## Filtros por símbolo — estado actual (2026-05-20)

| Símbolo | Short | Long |
|---------|-------|------|
| SOL | validado v2 | v1 calibrado (análisis 161 trades) |
| NEAR | validado v3 | copy-short (pendiente calibrar) |
| AVAX | validado v1 | laboratorio básico |
| DOT | validado v1 | laboratorio básico |
| LINK | validado v3 | laboratorio básico |

## Filtros globales — BTC RSI 1h (asimétrico)

- Solo veta SHORTs cuando btcRsi1h > 57
- LONGs siempre pasan (no hay sesgo bajista en el filtro global)
- Impacto validado: NEAR/DOT mejoran, SOL/AVAX/LINK sin cambio (correlación BTC)

## Regla de separación SHORT/LONG

**No mezclar lógica short y long en la misma función.**
El año de calibración (2025-2026) fue más bajista → los shorts tienen más señal histórica.
Los longs necesitan calibración independiente, idealmente en períodos con más estructura alcista.
Para longs SOL, las señales más fuertes encontradas:
- BTC BULLISH es dominante (WR 61% vs 38% neutral) → veto BTC NEUTRAL
- RSI 50-60 es la zona premium (WR 80%) — no la zona oversold <40
- Horas 07-08h UTC son las peores para longs SOL (WR 42-45%)
- Mecha 20-40% es mejor que <20% para longs (distinto a shorts)
