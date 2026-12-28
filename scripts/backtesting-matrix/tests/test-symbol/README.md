# Procedimiento — Incorporar un símbolo nuevo al IC Matrix

Dos pasos obligatorios en orden. No saltear ninguno.

---

## Paso 1 — Validación OOS (`validate-symbol.ts`)

Confirma que el modelo de producción genera WR ≥ 72% con N ≥ 30 trades cerrados.

```bash
cd scripts/backtesting-matrix

# Un símbolo
SYMBOL=FETUSDT ../motor/node_modules/.bin/ts-node --transpile-only tests/test-symbol/validate-symbol.ts

# Varios a la vez
SYMBOL=FETUSDT,AAVEUSDT,CRVUSDT ../motor/node_modules/.bin/ts-node --transpile-only tests/test-symbol/validate-symbol.ts

# Todos los del motor (sin SYMBOL) — útil para auditoría periódica
../motor/node_modules/.bin/ts-node --transpile-only tests/test-symbol/validate-symbol.ts
```

**Criterio de paso:** WR ≥ 72% y N ≥ 30. Si no cumple, no continuar.

El modelo validado es el de producción exacto:
- Mecanismo A: pico RSI15m ≥60/≤40, C0 BEAR|NEUTRAL, threshold Ajuste 1A
- Mecanismo B: pico [55-60)/(40-45], C0 estricto, gate rsi1h, threshold Ajuste 1A

**Si el modelo cambia en producción, actualizar `validate-symbol.ts` — no crear otro archivo.**

---

## Paso 2 — IC Lifetime (`compute-ic-lifetime.ts`)

Calcula los valores estadísticos IC (ic4h, icir, n, magWin, magLoss) desde la historia completa
del símbolo. Genera las entradas TypeScript listas para pegar en `ic-matrix.config.ts`.

```bash
cd scripts/backtesting-matrix

SYMBOL=FETUSDT ../motor/node_modules/.bin/ts-node --transpile-only tests/test-symbol/compute-ic-lifetime.ts
```

**Primera ejecución:** descarga datos desde Binance y los guarda en `.cache/` — tarda ~2-5 min.  
**Ejecuciones siguientes:** instantáneo (usa cache).

### Fechas de inicio por símbolo

Están definidas en `START_BY_SYMBOL` dentro del script. Para símbolos nuevos, agregar la fecha
en que el par estuvo disponible en Binance Futures:

```typescript
const START_BY_SYMBOL: Record<string, string> = {
  FETUSDT:  '2021-06-01',
  AAVEUSDT: '2020-10-01',
  CRVUSDT:  '2020-08-01',
  // NUEVOSYMBOL: 'YYYY-MM-DD',
};
```

Si el símbolo no está en el mapa, usa `DEFAULT_START = '2021-01-01'`.

---

## Paso 3 — Agregar al motor

Una vez que el símbolo pasó ambos pasos, tocar exactamente **dos archivos**:

### `scripts/motor/src/ic-matrix/ic-matrix.config.ts`

1. Pegar el bloque `const XXX_IC_TABLE` generado por `compute-ic-lifetime.ts`
   (antes del comentario `// ─── Registro global`)
2. Registrar en `IC_TABLES` al final:
   ```typescript
   XXXUSDT: XXX_IC_TABLE,
   ```

### `scripts/motor/data/matrix-params.json`

Agregar en `symbols`:
```json
"XXXUSDT": { "enabled": true, "max_capital_usd": 100 }
```

### Deploy

```bash
cd scripts/motor
yarn build
pm2 reload motor
```

---

## Notas

- El cache del framework está en `scripts/backtesting-matrix/.cache/`
- Los datos históricos (IS) nunca expiran en cache; los OOS se renuevan cada 6h
- LTC fue evaluado y **no incorporado** (WR=69.9%, bajo el criterio)
- Símbolos activos al 2026-06-09: 29 (26 originales + FET, AAVE, CRV)
