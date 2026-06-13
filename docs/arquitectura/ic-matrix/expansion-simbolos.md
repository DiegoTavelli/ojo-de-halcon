# IC Matrix — Protocolo de expansión de símbolos

## Cuándo usar este documento

Cada vez que querés agregar nuevos símbolos al motor IC Matrix en producción.
Seguir los pasos en orden. No saltear ninguno.

---

## Paso 1 — Filtrado de candidatos

Criterios de exclusión inmediata:
- Tokens distributivos (team unlock, vesting continuo)
- Tokens meme / colapsados / sin liquidez real
- Menos de 2-3 años de historia en Binance Futures

Criterios de inclusión:
- Listado en Binance Futures con historia ≥ 2 años
- Activo y con volumen real en 2024-2026
- Preferir T1/T2 del ranking de capitalización

---

## Paso 2 — Backtesting WR (h4x-expansion)

Correr el modelo M1A + CIMA sobre los candidatos.
Usar como plantilla cualquier archivo `tests/test-profit/h40-expansion-batch1.ts` o `h41-expansion-batch2.ts`.

```bash
cd scripts/backtesting-matrix
../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/hXX-expansion-batchN.ts
```

**Criterios de aprobación:**
- OOS WR% ≥ 84% (combinado M1A + CIMA)
- Stab = ✓ (no ~)
- N OOS ≥ 900 por símbolo

Símbolos que no pasen algún criterio → no incorporar.

---

## Paso 3 — Generar tablas IC (h4x-ic-tables)

Usar como plantilla `tests/test-symbol/h42-ic-tables-batch.ts`.
Agregar los nuevos símbolos al array `SYMBOLS_BATCH` y sus fechas de inicio en `START_BY_SYMBOL`.

Las fechas de inicio se encuentran en Binance Futures — buscar el par y ver la fecha de listing.

```bash
cd scripts/backtesting-matrix
../motor/node_modules/.bin/ts-node --transpile-only tests/test-symbol/hXX-ic-tables-batch.ts
```

El output imprime bloques TypeScript listos para copiar.

---

## Paso 4 — Agregar tablas a ic-matrix.config.ts

**Archivo:** `scripts/motor/src/ic-matrix/ic-matrix.config.ts`

Dos lugares a editar:

**4a — Insertar el bloque `const XXX_IC_TABLE`** antes del comentario
`// ─── Registro global por símbolo`:

```typescript
const XXX_IC_TABLE: IcLookupEntry[] = [
  // ... (pegar output de h4x-ic-tables)
];
```

**4b — Registrar en `IC_TABLES`** dentro del objeto exportado:

```typescript
export const IC_TABLES: Record<string, IcLookupEntry[]> = {
  // ... símbolos existentes ...
  // Expansión [fecha] — [descripción]
  XXXUSDT: XXX_IC_TABLE,
};
```

---

## Paso 5 — Agregar a matrix-params.json

**Archivo:** `scripts/motor/data/matrix-params.json`

Agregar entrada en el objeto `"symbols"`. Recordar la coma en la línea anterior:

```json
"XXXUSDT": { "enabled": true, "max_capital_usd": 150 }
```

Validar JSON antes de continuar:
```powershell
Get-Content "scripts/motor/data/matrix-params.json" -Raw | ConvertFrom-Json
```

---

## Paso 6 — Build y restart

```bash
cd scripts/motor
npm run build
```

Si el build pasa sin errores TypeScript:

```bash
pm2 restart motor
```

Verificar en logs que el nuevo símbolo aparece en la línea de inicio:
```
IcMatrixService iniciado — símbolos: ..., XXXUSDT
```

---

## Notas de arquitectura

- El motor deriva el universo activo de `Object.keys(IC_TABLES)` y de las keys en `matrix-params.json` (intersección)
- Si un símbolo está en `IC_TABLES` pero no en `matrix-params.json` → el executor lanza un Error al intentar ejecutar
- Si está en `matrix-params.json` pero no en `IC_TABLES` → el scanner lo ignora silenciosamente
- Los cambios en `matrix-params.json` (ej. cambiar `max_capital_usd`) NO requieren rebuild, solo `pm2 restart`
- Los cambios en `ic-matrix.config.ts` siempre requieren `npm run build` + `pm2 restart`

---

## Historial de expansiones

| Fecha | Batch | Símbolos | OOS WR% rango | Archivo backtesting |
|-------|-------|----------|---------------|---------------------|
| 2026-06-13 | Batch 1 | ADA, DOGE, BCH, LTC, UNI, GRT, VET, ALGO, SAND, MANA | 84.6%–88.8% | h40-expansion-batch1.ts |
| 2026-06-13 | Batch 2 | AXS, ETC, COMP, SUSHI, EGLD, DASH, XMR, ZEC, KSM, FIL | 84.1%–92.3% | h41-expansion-batch2.ts |
