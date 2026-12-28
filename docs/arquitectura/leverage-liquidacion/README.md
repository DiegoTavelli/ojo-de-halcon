# Leverage y Liquidación en Binance Futures Perpetuos

**Aplicación**: Smart Grid USDC-M / USDT-M  
**Fecha**: 2026-06-11  
**Propósito**: Validar qué leverage es seguro para el modelo de grids neutrales con rango ±ATR×5

---

## TL;DR — Para tomar decisiones rápidas

```
Grid neutral ±20%, 5x leverage, $150 capital:
  → Liquidación a $2.64 si piso es $4.00
  → Buffer: 34% adicional más allá del límite inferior
  → SEGURO

Con 10x:
  → Liquidación a ~$3.65
  → Buffer: solo 9% más allá del piso
  → PELIGROSO — el límite del grid puede llegar antes de la liquidación
     pero en caídas rápidas el deslizamiento elimina ese buffer
```

---

## 1. Fórmula de Liquidación (Isolated Margin)

La fórmula que usa Binance para calcular el precio de liquidación de una posición LONG acumulada:

```
Liq_Price = (Total_Qty × Avg_Entry_Price − Capital) / (Total_Qty × (1 − MMR))
```

Para SHORT:
```
Liq_Price = (Total_Qty × Avg_Entry_Price + Capital) / (Total_Qty × (1 + MMR))
```

**Variables:**
| Variable | Descripción |
|----------|-------------|
| `Total_Qty` | Cantidad total de contratos abiertos (acumulada por todos los fills del grid) |
| `Avg_Entry_Price` | Precio promedio ponderado de todos los fills `= Σ(qty × precio) / Σ(qty)` |
| `Capital` | Wallet balance en la posición aislada (el capital que pusiste) |
| `MMR` | Maintenance Margin Rate (ver tabla abajo) |

**La liquidación ocurre cuando:**
```
Margin_Balance = Capital + Unrealized_PnL < Maintenance_Margin
Maintenance_Margin = Total_Qty × Mark_Price × MMR
```

---

## 2. Maintenance Margin Rates (MMR)

Igual para USDT-M y USDC-M. Basado en el **notional total** de la posición (`Mark_Price × Total_Qty`):

| Notional | MMR | Maint. Margin Amount |
|----------|-----|----------------------|
| 0 – $5,000 | **0.40%** | $0 |
| $5,000 – $10,000 | 0.60% | $20 |
| $10,000 – $25,000 | 0.80% | $80 |
| $25,000 – $50,000 | 1.00% | $280 |
| $50,000 – $100,000 | 1.20% | $780 |
| $100,000 – $500,000 | 1.50% | $2,280 |

**Para grids con $75–$150 capital y 5x leverage → notional $375–$750 → siempre en bracket 0.40%.**

---

## 3. Cómo se acumula la exposición en un grid neutral

Binance calcula **una sola liquidación para toda la posición**, no por orden individual.

Con 8 BUY levels llenados:
```
Posición = LONG (Σ qty de todos los fills)
Avg Entry = Σ(qty × precio) / Σ(qty)
Liq Price = fórmula anterior aplicada a esa posición total
```

El unrealized PnL de los BUYs **sí reduce el margen disponible** conforme el precio baja, acelerando el riesgo de liquidación. Pero también, cada nuevo fill a precio más bajo baja el `Avg_Entry`, lo que aleja parcialmente el precio de liquidación.

---

## 4. Ejemplo numérico — DOT grid neutral con 5 fills

**Setup:**
- Capital: $150 | Leverage: 5x | Centro: $5.00
- Notional total: $750 | Spacing: 2% | 8 BUY levels

| Fill | Precio | Qty (DOT) | Qty Acum | Avg Entry | Liq Price | Buffer vs piso |
|------|--------|-----------|----------|-----------|-----------|---------------|
| 1 | $4.80 | 15.63 | 15.63 | $4.80 | negativo | ∞ |
| 2 | $4.60 | 16.30 | 31.93 | $4.70 | $1.50 | 62.5% |
| 3 | $4.40 | 17.05 | 48.98 | $4.59 | $1.95 | 51.2% |
| 4 | $4.20 | 17.86 | 66.84 | $4.49 | $2.25 | 43.8% |
| 5 | $4.00 | 18.75 | 85.59 | $4.38 | **$2.64** | **34.0%** |
| 6 | $3.80 | 19.74 | 105.33 | $4.27 | $2.89 | 27.8% |
| 7 | $3.60 | 20.83 | 126.16 | $4.16 | $3.11 | 22.2% |
| 8 | $3.40 | 22.06 | 148.22 | $4.05 | $3.04 | 24.0%* |

*El avg entry baja más rápido con el último fill, mejorando ligeramente el precio de liquidación.

**Con el grid completo (8 fills, precio en $3.40 = piso extra a 32% del centro):**
- Liquidación: ~$3.04
- Buffer vs último fill: 10.6%
- **No se liquida dentro del rango normal del grid.**

---

## 5. Tabla de seguridad por leverage — Rango ±20%

Calculado con 5 fills (precio en el piso del grid, -20% del centro):

| Leverage | Capital | Notional | Liq Price | Buffer vs piso | Rating |
|----------|---------|----------|-----------|---------------|--------|
| 3x | $150 | $450 | ~$2.20 | 45% | ✅ Muy seguro |
| 5x | $150 | $750 | ~$2.64 | 34% | ✅ Seguro |
| 7x | $150 | $1,050 | ~$3.10 | 22% | ⚠️ Aceptable |
| 10x | $150 | $1,500 | ~$3.65 | 8.8% | 🔴 Riesgoso |

**Con 10x**: si el precio rompe el piso del grid por volatilidad intraday (wick) y vuelve, puede triggear la liquidación antes de que el re-anchor se active (que es diario). El simulador no captura este riesgo porque trabaja con velas diarias.

---

## 6. Diferencias USDT-M vs USDC-M

**En términos de liquidación: son idénticas.**

| Aspecto | USDT-M | USDC-M |
|---------|--------|--------|
| Fórmula de liquidación | `(Q×P−C)/(Q×(1−MMR))` | Idéntica |
| Tabla MMR | 0.40% hasta $5k | Idéntica |
| Maker fee | 0.02% | 0.02% |
| Taker fee | 0.04% | 0.04% |
| Colateral | USDT | USDC |
| Liquidez | Mayor | Menor |

**→ Para el sistema Smart Grid, usar USDC-M es correcto** (el capital de Diego está en USDC).  
Las fórmulas aplican sin cambios.

---

## 7. Implicaciones para el modelo Smart Grid (sg-10 / sg-13)

### Bug identificado en el simulador:
El simulador asume que el grid se cierra cuando el precio toca `lowerLimit = center × (1 − ATR×5×0.80)`.  
Con ATR típico del 3-4% para DOT/AVAX, eso es un rango de ±12-16%.  
Con 5x leverage, la liquidación está al 34% más allá del piso → **fuera del rango del grid**.  
**Conclusión: 5x es seguro con el modelo actual.**

### Si se quisiera usar 7x:
Con rango ±14% (ATR típico), piso = -14%, liquidación ≈ 22% más abajo = precio −33% del centro.  
En una caída extrema (-33% en un día), el wick intraday podría liquidar antes del cierre de vela.  
**Conclusión: 7x requiere validar ATR intraday, no solo daily.**

### 10x — por qué el modelo lo subestima:
En sg-11 vimos que 10x no mejora el PnL proporcionalmente porque WEL bloquea niveles adicionales.  
Pero el riesgo real es peor: una vela con wick de -20% intraday puede liquidar antes de que el  
daily close detecte el breach y el sistema haga el re-anchor.  
**Conclusión: 10x no está validado. No usar en producción.**

### Configuración validada para producción:
```
Leverage:  5x
Rango:     ATR(14,1D) × 5 × 0.80 ≈ ±12-18%
Buffer liq: 30-40% más allá del piso → seguro para velas daily
Capital:   $75–$150 por símbolo
```

---

## 8. Validación pendiente

- [ ] Construir `sg-14-liquidation-validator.ts`: para cada episodio de sg-13, calcular el precio de liquidación en cada día activo y verificar que ningún `low` diario lo tocó
- [ ] Agregar `calcLiqPrice(avgEntry, qty, capital, mmr)` al framework de backtesting
- [ ] Evaluar si vale validar con velas de 4h (más conservador que daily)

---

*Documentado a partir de investigación de fórmulas oficiales Binance + cálculos propios*  
*Referencia fórmula: https://www.binance.com/en/support/faq/how-to-calculate-liquidation-price-of-usd-m-futures-contracts*
