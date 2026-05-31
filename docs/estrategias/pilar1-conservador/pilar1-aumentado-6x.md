# Pilar 1 Aumentado — Grid 6x (Config C) — Setup Activo

> Activado: mayo 2026 | Capital: $1,000 USDT | Par: SOLUSDT
> Evolución del Pilar 1 conservador (3x) hacia mayor rendimiento con riesgo controlado.

---

## Configuración activa

```
Par:        SOLUSDT Perpetual (USD-M)
Capital:    $1,000 USDT — Isolated Margin
Leverage:   6x  →  Notional $6,000
Lower:      $74.00
Upper:      $103.00
Grids:      60
Modo:       ARITMÉTICO
Tipo:       NEUTRAL
Trailing:   NO

Spacing:    $0.483/grid = ~0.55% entre niveles
$/grid:     $100 notional por nivel
Profit neto estimado/ciclo: ~$0.49 (después de fees ~0.06% RT)
Profit neto estimado/día:   ~$3.28 (basado en ATR diario $3.21)
Liquidación estimada:       ~$39.50  →  46.6% bajo el piso de $74
```

### Niveles de referencia del rango

```
Upper:          $103.00  (10% sobre resistencia $97-98 — captura ruptura)
Resistencia:    $97–98   (doble techo confirmado, rechazó 2 veces)
Precio entrada: $83.73   (27% del rango desde el piso al activar)
Soporte fuerte: $81.40   (semanal confirmado, 5 veces)
Lower:          $74.00   (17% bajo el soporte de $76.70)
Liquidación:    ~$39.50  (46.6% adicional bajo el lower)
```

---

## Racionalidad de la configuración

### ¿Por qué $74–$103?

El rango no se define simétricamente desde el precio actual. Se define desde los niveles que el mercado **ya demostró**:

- **Lower $74**: por debajo del soporte profundo confirmado ($76.70, semana de mínimos en 12 semanas). Si SOL llega a $74, ya rompió el soporte — señal de monitoreo activo.
- **Upper $103**: 5% por encima de la resistencia clave $97–98.41 (doble techo). Si rompe $98, captura el movimiento hasta $103 antes de que el grid se pause.
- **Skewed arriba**: el centro teórico del rango es $88.5, no $83.73 (precio actual al activar). Esto genera más SELLs activas desde el inicio, coherente con RSI diario en zona de oversold que precede rebote.

### ¿Por qué 6x y no 3x?

A 3x con $1,000: notional $3,000, profit/ciclo ~$0.24. 
A 6x con $1,000: notional $6,000, profit/ciclo ~$0.49. El doble con el mismo capital.

La liquidación a 6x sigue siendo cómoda (46.6% bajo el piso) porque el capital mayor absorbe el unrealized PnL de las BUYs acumuladas. Con monitoreo diario y cierre al 10% sobre el piso, el riesgo real es manejable.

### ¿Por qué aritmético y no geométrico?

Aritmético = spacing fijo en USD. Geométrico = spacing fijo en %. 

Para rangos <40% y precio en zona media ($74–$103 con SOL en $84), la diferencia es <5% en profit. Aritmético es más simple, más predecible, y el cálculo de liquidación es exacto.

### ¿Por qué sin trailing?

El trailing desplaza el grid si el precio sale del rango. El backtest de 44 meses validó que **mover lo menos posible es el 99% del resultado**. El rango ya fue diseñado con suficiente margen en ambas direcciones — si el precio lo rompe, se actúa manualmente.

---

## Análisis de fee aplicado

```
Fee estimado por ciclo:
  Maker (LIMIT, ideal):  0.02% × 2 = 0.04% RT = $0.040/ciclo
  Taker (parte real):    0.05% × 2 = 0.10% RT
  Efectivo estimado:     ~0.06% RT = $0.060/ciclo

Gross por ciclo:   spacing% × notional/grid = 0.55% × $100 = $0.550
Fee por ciclo:     0.06% × $100 = $0.060
Net por ciclo:     $0.490

Insight clave (derivado matemáticamente):
  daily_gross = ATR_$ × notional/grid / center_price = $3.21 × $100 / $88.5 = $3.63/día
  daily_fee   = (ATR_$ / spacing_$) × fee_RT × notional/grid
             = (3.21/0.483) × 0.0006 × $100 = $0.398/día
  daily_net   = $3.63 - $0.40 = $3.23/día

→ El profit bruto diario es CONSTANTE independientemente del spacing.
  Las fees escalan inversamente con el spacing (más ciclos = más fees).
  Spacing 0.55% es ~8x el breakeven de fees (0.04% maker RT) — margen amplio.
```

### Impacto del funding rate

```
Funding SOL al activar: -0.0087% por 4h (favorable — recibís funding)
Con posición net LONG (acumulada por BUYs):
  -0.0087% × 6 pagos/día × $6,000 notional = +$3.13/día adicional (favorable)
  
⚠️ El funding fluctúa. Escenarios:
  Neutral (0%):     $0/día — sin impacto
  Bull fuerte (+0.03%/4h): -$10.8/día — supera el profit del grid
  Bear (actual, -0.009%):  +$3.2/día — bonificación
  
→ Monitorear funding si supera +0.01% sostenido por 48h+
```

---

## Escenarios de riesgo — números exactos

### Si el precio cae al 10% sobre el piso ($74 × 1.10 = $81.40)

```
Fills acumulados:     ~5 BUYs (de $83.73 a $81.40)
Posición acumulada:   ~6.2 SOL @ avg entry $82.57
PnL no realizado:     -$7.3 (-0.7% del capital)
Capital restante:     $992.7
Liq en ese momento:  ~$-15 (sin riesgo de liq)
→ Acción: monitorear, no cerrar aún
```

### Si el precio llega al 10% bajo el upper ($103 × 0.90 = $92.70)

```
Fills (SELLs):        ~19 ciclos completados
PnL realizado:        +$9.3 ganancia
→ No hay pérdida — el grid está trabajando bien
```

### Peor caso: todas las BUYs llenas, precio sigue bajando

```
Posición máx: ~38 SOL @ avg entry $78.7
Liquidación:  ~$39.50 (46.6% bajo $74)
→ SOL tendría que caer a $39 para liquidar — caída de 53% desde $83.73
→ Con monitoreo diario: nunca debería llegar ahí
```

---

## Proyección de rendimiento

```
Diario neto:   ~$3.28 (sin funding)
Mensual:       ~$98.4  (+9.8% del capital)
Anual:         ~$1,198 (+119.8% del capital)

Con funding favorable actual:
  +$3.1/día adicional → ~$6.4/día total → ~$193/mes
  
⚠️ El funding es variable. No proyectar con el valor actual.
   Usar $3.28/día como base conservadora.

Compounding — estrategia operativa real (más eficiente que el trigger del doc):
  Threshold: ~$30 de PnL acumulado
  Timing:    esperar momento "frío" del bot — sin órdenes abiertas o con una sola
             con valor residual mínimo ($0.20–$0.89). Costo de cierre negligible.
  Ventaja:   compoundear cada ~9 días vs cada 30 días a $100. La diferencia en
             crecimiento exponencial supera ampliamente el costo de cerrar.
  Acción:    cerrar bot → reabrir con capital + $30 acumulados en el mismo rango.
  Nota:      el backtest validó "cuanto más frecuente el compound, mejor" —
             esperar el cold moment NO retrasa; ocurre múltiples veces por día
             con ATR $3.21 y spacing $0.48.
```

---

## Comparación vs configuraciones anteriores

| Métrica | Legacy 3x (anterior) | **6x Config C (activo)** |
|---------|----------------------|--------------------------|
| Capital | $1,500–4,500 | $1,000 |
| Leverage | 3x | **6x** |
| Rango | 40% simétrico | **31% ($74–$103) basado en mercado** |
| Spacing | 0.68% | **0.55%** |
| Lower actual SOL | ~$67 | **$74** (más alto = más seguro) |
| Upper actual SOL | ~$100 | **$103** (captura ruptura) |
| Profit/ciclo neto | $0.17 | **$0.49** (2.9×) |
| Profit/día estimado | ~$1.64 | **~$3.28** |
| Liq buffer vs piso | 62.5% | **46.6%** |
| Pérdida al 10% del piso | -5.6% | **-0.7%** |
| Monitoreo requerido | Diario | **Diario (igual)** |

**Conclusión del upgrade:**
- 2.9× más profit por ciclo con el mismo monitoreo
- Liq buffer reducido (62% → 47%) pero sigue siendo muy seguro
- Rango mejor calibrado al mercado real vs fórmula simétrica
- El lower más alto ($74 vs $67) paradójicamente hace la config más segura en práctica

---

## Operatoria

**Checklist diario:**
```
□ BinanceCustomFuturesBotStatus → precio actual + % en rango
□ ¿Precio > 85% del rango ($98.7)? + ¿BTC 7d > +5%? → evaluar shift arriba
□ ¿Precio < 15% del rango ($78.4)? + ¿BTC 7d < -5%? → preparar cierre ordenado
□ ¿PnL acumulado ≥ $100? → considerar compounding (cerrar + reabrir con nuevo capital)
□ ¿Funding > +0.01% por 4h sostenido 48h+? → evaluar impacto
```

**Señal de salida (no emergencia):**
Precio en $78–$81 + BTC 7d < -5% → abrir LIMIT en breakeven de posición acumulada, esperar 2 velas 4h, luego cerrar y reabrir con rango ajustado según precio nuevo.

**No usar MARKET para cerrar** — siempre LIMIT en el precio de la posición o mejor.

---

## Referencias

- Análisis de leverage 6x–9x: `docs/analisis-mercado/pilar1-grids/pilar1b-leverage-analysis.md`
- Configuración óptima backtest: `docs/analisis-mercado/pilar1-grids/grid-configuracion-optima.md`
- Estrategia validada 44 meses: `docs/analisis-mercado/pilar1-grids/estrategia-pilar1-validada.md`
- Script de liquidación: `scripts/utils/grid-liquidation.cjs`
- Estrategia legacy 3x: `docs/estrategias/pilar1-conservador/grid-futuros-conservador.md` (legacy)
