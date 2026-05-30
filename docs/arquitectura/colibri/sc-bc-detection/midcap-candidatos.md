# Midcaps candidatas — Expansión Colibrí

## Estado: IDEA — pendiente de investigación y backtest

---

## Por qué midcaps

El sistema Colibrí está optimizado para pares con:
- Alta volatilidad intra-día (ATR daily > 3%)
- Movimientos limpios con reversiones claras en 15m (mean-reversion)
- Liquidez suficiente en Binance Futures ($30M+ volumen diario)
- SC/BC frecuentes y nítidos (menor liquidez que largecaps → eventos más visibles)

Las midcaps cumplen estas condiciones mejor que las largecaps (ETH, BNB)
donde los SC/BC quedan opacados por la liquidez y mejor que microcaps
donde el ruido elimina la señal.

---

## Criterios de selección

```
✅ Market cap top 30-80 (midcap genuino, no nano)
✅ Volumen Binance Futures > $30M/día (fills limpios)
✅ ATR daily > 3% del precio
✅ Historia > 1 año en Binance Futures (backtest posible)
✅ Comportamiento técnico limpio (no manipulado ni coordinado)
❌ Pares con listing reciente < 6 meses (comportamiento irregular)
❌ Pares con concentración extrema de wallets (Mantis candidatos, no Colibrí)
```

---

## Candidatos identificados

| Par | Market cap aprox | Vol Futures | ATR daily est. | Notas |
|---|---|---|---|---|
| SUIUSDT | top 10-15 | >$200M/día | ~4-5% | ✅ YA ACTIVO — backtest 365d validado |
| NEARUSDT | top 25 | ~$30-50M/día | ~4.5% | ✅ YA ACTIVO — mejor WR del sistema |
| APTUSDT | top 25-30 | ~$50M/día | ~3-4% | Candidato sólido — L1 similar a NEAR |
| INJUSDT | top 40-50 | ~$40M/día | ~4-5% | Alta volatilidad, DeFi L1 |
| TIAUSDT | top 40-50 | ~$20M/día | ~4-5% | Menor liquidez, validar |
| ALGOUSDT | — | bajo | ~2% | Descartado — muy baja volatilidad |

---

## Próximos pasos

1. **APT primero** — perfil más parecido a NEAR/SUI, L1 Move language
   ```
   node colibri-smcbb-backtest.cjs --symbol=APTUSDT --days=365 --direction=BOTH --export
   ```

2. **INJ segundo** — más volatil, diferente perfil (DeFi L1)

3. **TIA si APT/INJ validan** — menor liquidez, requiere confirmar fills

**Criterio de aceptación:** WR raw > 57% con N > 300 trades en 365d.
Luego matriz de filtros para calibrar filter.ts.
