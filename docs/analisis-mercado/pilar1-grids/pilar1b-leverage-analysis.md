# Pilar 1 Aumentado — Análisis de Leverage 6x–9x

> Extensión del Pilar 1 conservador (3x) hacia leverages más altos.
> Objetivo: más profit por ciclo manteniendo liquidación a distancia segura.
> Capital base: $500 USDT | Par: SOLUSDT | 60 grids | Aritmético
> Generado: mayo 2026 — precios referencia SOL $83.5

---

## Contexto — Por qué revisar leverage

El backtest validado de Pilar 1 usa 3x sobre $1,500–$4,500 de capital.
Con **$500 de capital**, la misma configuración produce menos profit absoluto por ciclo.
La pregunta concreta: ¿se puede subir el leverage a 6x–9x manteniendo liquidación segura?

---

## Cómo funciona el grid neutral en Binance (exacto)

### Mecánica de órdenes

1. Se definen N grids → (N-1) líneas de precio, N intervalos de spacing.
2. **Aritmético**: spacing fijo en USD.
   - `spacing_$ = (upper - lower) / grids`
   - `spacing_% = spacing_$ / center_price`
3. Al activar el bot, con precio en el centro:
   - ~30 órdenes BUY LIMIT por debajo (una por nivel)
   - ~30 órdenes SELL LIMIT por encima
4. Cuando una BUY se llena → el bot coloca un SELL en `fill_price + spacing`.
5. Cuando una SELL se llena → el bot coloca un BUY en `fill_price - spacing`.
6. Profit por ciclo BUY→SELL completado:
   ```
   profit = (sell_price - buy_price) × qty = spacing_$ × qty
   qty = notional_per_grid / buy_price
   profit ≈ notional_per_grid × spacing_%
   ```

### Por qué el tool de Binance sobreestima ROI

El tool cuenta P&L **realizado** de ciclos cerrados.
**No cuenta** el P&L no realizado de la posición neta acumulada cuando el precio cae.

Ejemplo: SOL cae de $97 a $83. Cada BUY que se llena acumula una posición LONG
que está en pérdida no realizada. Esa pérdida no aparece en el P&L del tool
hasta que el precio recupera y las órdenes se cierran.

**→ Descuento real vs tool: 20–40% en mercados con tendencia.**
**→ Nuestro backtest tiene la misma limitación.** Sirve para comparar configs
   (cuál es mejor vs peor) pero no para proyectar P&L absoluto con precisión.

Validated real annual ROI (from 44-month backtest, 3x/40%/60grids):
```
Sin compounding: ~130–191% anual
Con compounding $50 trigger: ~7,900% equivalente en 44 meses
```

### Sobre el spacing del 0.89% mencionado en sesiones anteriores

El spacing óptimo documentado es **0.68%** (40% rango / 60 grids / SOL ~$85).
El 0.89% que se experimentó en producción corresponde a un rango más amplio
(~50–55%) que fue configurado en un período anterior — no está documentado
como configuración recomendada. Era subóptimo: menos ciclos, menos profit.

---

## Resultados del análisis de liquidación — tabla resumen

Script: `scripts/utils/grid-liquidation.cjs` | Capital: $500 | MMR SOL: 0.5%

| Leverage | Spacing | Rango | Lower    | Upper    | $/ciclo | Liq price | Liq vs piso | Rating |
|----------|---------|-------|----------|----------|---------|-----------|-------------|--------|
| **3x**   | 0.68%   | 40.8% | $66.47   | $100.53  | $0.17   | $24.92    | **62.5%**   | ✅ SEGURO |
| **6x**   | 0.65%   | 39.0% | $67.22   | $99.78   | $0.33   | $50.11    | **25.4%**   | ✅ SEGURO |
| **6x**   | 0.60%   | 36.0% | $68.47   | $98.53   | $0.30   | $50.58    | **26.1%**   | ✅ SEGURO |
| **7x**   | 0.60%   | 36.0% | $68.47   | $98.53   | $0.35   | $54.19    | **20.9%**   | ⚠️ ACEPTABLE |
| **8x**   | 0.55%   | 33.0% | $69.72   | $97.28   | $0.37   | $57.42    | **17.6%**   | ⚠️ ACEPTABLE |
| **9x**   | 0.55%   | 33.0% | $69.72   | $97.28   | $0.41   | $59.54    | **14.6%**   | 🔴 AJUSTADO |

> "Liq vs piso" = el precio tendría que caer ese % adicional por DEBAJO del límite inferior
> para que ocurra la liquidación. Con monitoreo diario, el escenario relevante
> es el "10% sobre el piso", no el peor caso absoluto.

### Escenario real (cerrás cuando ves 10% de distancia al piso)

| Leverage | Precio alerta | Fills acum. | PnL en ese momento | Capital restante | Buffer liq. |
|----------|--------------|-------------|-------------------|-----------------|-------------|
| 3x       | $73.11        | 18/30       | -$28.2 (-5.6%)    | $471.8          | >100%       |
| 6x 0.65% | $73.94        | 17/30       | -$49.6 (-9.9%)    | $450.4          | 56.1%       |
| 6x 0.60% | $75.32        | 16/30       | -$39.0 (-7.8%)    | $461.0          | 60.4%       |
| 7x 0.60% | $75.32        | 16/30       | -$45.5 (-9.1%)    | $454.5          | 50.9%       |
| 8x 0.55% | $76.69        | 14/30       | -$38.7 (-7.7%)    | $461.3          | 51.3%       |
| 9x 0.55% | $76.69        | 14/30       | -$43.5 (-8.7%)    | $456.5          | 45.1%       |

**Conclusión práctica:** con monitoreo diario, en todos los casos hasta 8x
el capital sobrevive y la liquidación sigue a distancia segura incluso en el
momento de cierre. El daño real al salir con 10% de margen es 6–10% del capital.

---

## Análisis por leverage

### ✅ 6x — el sweet spot claro

- Profit por ciclo: 2× el de 3x (misma mecánica, el doble de notional)
- Liquidación: 25–26% por debajo del piso → comparable a rangos confortables
- Con rango 0.65%: prácticamente el mismo rango que 3x validado
- Con rango 0.60%: piso $1.25 más alto → liq levemente más lejos, menos fills en zona baja
- **Recomendación: 6x con spacing 0.65% es la primera candidata para experimentar**

### ⚠️ 7x — aceptable con compromiso

- Profit: +6% vs 6x por ciclo, pero buffer baja de 25% a 21%
- Con spacing 0.60% el piso sigue en $68.47 → SOL tendría que llegar a $54 para liquidar
- SOL a $54 representaría una caída del 35% desde hoy ($83.5)
- **Aceptable si se monitorea diariamente y se actúa al ver el bot en zona baja**

### ⚠️ 8x — requiere atención activa

- Liquidación a 17.6% bajo el piso → SOL en $57.4 (31% de caída desde hoy)
- Buffer real en el momento de cierre (10% sobre piso): aún 51%, seguro
- **Aceptable solo si el trader monitorea al menos 1 vez cada 4-6 horas**
- No recomendado para overnight sin alertas de precio configuradas

### 🔴 9x — no recomendado en contexto actual

- Buffer solo 14.6% bajo el piso → SOL en $59.5 (28.7% de caída desde hoy)
- En el contexto actual (mayo 2026, mercado bajando, FNG=25/Extreme Fear):
  SOL ya cayó significativamente. Un movimiento adicional del 29% es posible.
- El margen entre "piso del grid" y "liquidación" es demasiado ajustado
  para condiciones de FNG=Extreme Fear con BTC en corrección.

---

## Recomendación de configuración para activación

### Configuración primaria — 6x (experimentar)

```
Par:      SOLUSDT
Capital:  $500 USDT
Leverage: 6x
Margin:   ISOLATED
Rango:    $67.20 – $99.80  (spacing 0.65%, rango 39%)
Grids:    60
Modo:     ARITMÉTICO
Liq est.: $50.11 (25.4% bajo piso)
```

### Alternativa — 7x (segunda opción si se quiere más agresividad)

```
Par:      SOLUSDT
Capital:  $500 USDT
Leverage: 7x
Margin:   ISOLATED
Rango:    $68.47 – $98.53  (spacing 0.60%, rango 36%)
Grids:    60
Modo:     ARITMÉTICO
Liq est.: $54.19 (20.9% bajo piso)
```

**Nota sobre el rango:** los precios exactos deben ajustarse al precio de SOL
al momento de activar. Usar el script:

```bash
node scripts/utils/grid-liquidation.cjs
# Actualizar SOL_PRICE al inicio del script antes de ejecutar
```

---

## Diferencias clave vs Pilar 1 Conservador (3x)

| Dimensión | Pilar 1 — 3x | Pilar 1 Aumentado — 6x |
|-----------|-------------|----------------------|
| Profit/ciclo | $0.17 | $0.33 |
| ROI diario aprox. | igual | ~2× |
| Liquidación buffer | 62.5% | 25.4% |
| Rango | 40.8% | 39.0% |
| Spacing | 0.68% | 0.65% |
| Monitoreo requerido | diario | diario (igual) |
| Contexto óptimo | siempre | mercado lateral confirmado |
| Riesgo en tendencia | bajo | moderado |

**Conclusión:** a 6x, la mecánica es idéntica a 3x (mismos fills, misma frecuencia).
Lo único que cambia es: el doble de notional por grid → el doble de profit → el doble
de pérdida no realizada si el precio cae. El buffer de liquidación sigue siendo confortable.

---

## Sobre la confiabilidad del backtest

El backtest de 44 meses (`pilar1-integrado-v1-2026-04.cjs`) es válido para:
- ✅ Comparar configuraciones entre sí (qué spacing/rango/leverage es mejor)
- ✅ Entender el efecto del compounding
- ✅ Calibrar la frecuencia de shift
- ❌ Proyectar P&L absoluto con precisión (sobreestima 20–40%)
- ❌ Capturar el comportamiento tick-by-tick (usa klines 4h)
- ❌ Modelar el funding rate histórico acumulado

**Para la toma de decisiones de sizing:** usar los números reales observados en
producción como referencia, y el backtest solo como guía ordinal (A > B > C).

---

## Próximos pasos

1. **Activar 6x en SOLUSDT** con $500 → observar comportamiento real 30 días
2. **Comparar profit/ciclo real vs proyectado** → calibrar si el descuento es 20% o 40%
3. Evaluar si escalar a 7x después de observar la frecuencia real de fills
4. AVAX como candidato a segundo par (ver `docs/simbolos/AVAXUSDT.md`)

→ Script de análisis: `scripts/utils/grid-liquidation.cjs`
→ Configuración base validada: `grid-configuracion-optima.md`
→ Estrategia completa: `estrategia-pilar1-validada.md`
