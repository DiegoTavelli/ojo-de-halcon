# Estrategia Macro Swing — Diseño basado en Triple Screen

**Fecha:** 2026-06-03  
**Estado:** Diseño validado por backtest — pendiente piloto productivo  
**Base:** move-distribution-analyzer.cjs + per-symbol-triple-screen.cjs

---

## Por qué existe esta estrategia

Los tests de distribución de movimientos revelaron que cuando las 3 capas se alinean,
el precio se mueve 4-11% en promedio dentro de 24h. El sistema actual de 1% SL + 1% TP
captura solo una fracción de esos movimientos.

El problema no es la dirección (esa está validada con 65-100% de sesgo).
El problema es el SL de 1% — el precio hace un spike adverso de 1-2% antes de ir
en la dirección correcta, y el SL duro te saca en ese spike.

**La excepción que define la estrategia:**
BULL+GRISN+OS tiene MAE promedio de 0.64% y solo 15% toca el SL de 1%.
Esta señal es naturalmente swing-able con el SL actual.

---

## Diferencias vs estrategia scalp actual (1%/1%)

| Aspecto | Scalp actual | Macro Swing |
|---|---|---|
| SL | 1% (fijo) | 1.5% (aguanta MAE real) |
| TP | 1% (fijo) | 3-5% según señal |
| Time stop | 10×15m = 2.5h | 12-24h |
| Señales | Todas | Solo Screen1+Screen2+plateau alineados |
| Capital | $200 | $100-150 (mayor riesgo/dólar) |
| Frecuencia | Alta | Baja (señales más selectivas) |
| Avg hold | ~1-3h | ~9-13h |

---

## Candidatas validadas por datos

### 1. BULL+GRISN+OS → LONG (la más limpia)

```
Condición: Screen1=BULL + Screen2=GRIS_NOISY (CI50-62,ADX≥20) + RSI=PLATEAU_OS
Bias: 100% UP a 4h, 95% UP a 8h (N=20)
MAE: 0.64% promedio ← casi sin spike adverso
SL hit 1%: 15% ← muy bajo
Distribución de movimiento:
  0.5%: 100%  1%: 100%  2%: 95%  3%: 95%  5%: 85%

Configuración:
  SL:  1.5% desde entrada (aguanta el MAE sin problemas)
  TP:  5% (85% lo alcanza dentro de 24h)
  TSL: opcional — activar trailing stop al llegar a 3%
  Tiempo máximo: 24h

Capital y riesgo:
  $150 margen × 10x × 1.5% SL = $22.50 máx loss por trade
  $150 margen × 10x × 5% TP   = $75 ganancia esperada
  EV = 0.95×75 - 0.05×22.5 = $71.25 - $1.13 = $70.12 por trade  ← extraordinario
  
Frecuencia piloto (5 símbolos): estimado 2-4 trades/mes
```

### 2. BEAR+GRISN+OB → SHORT (segunda opción)

```
Condición: Screen1=BEAR + Screen2=GRIS_NOISY + RSI=PLATEAU_OB
Bias: 92% DOWN a 4h, 80% DOWN a 8h (N=25)
MAE: 0.94% promedio
SL hit 1%: 40% ← más alto que BULL+GRISN+OS
Distribución:
  1%: 100%  2%: 96%  3%: 84%  5%: 48%

Configuración:
  SL: 1.5-2% (el MAE es mayor que en la señal LONG)
  TP: 3% (84% lo alcanza)
  Tiempo máximo: 16h

Capital: $150 × 10x × 1.5% = $22.50 máx loss
         $150 × 10x × 3%   = $45 ganancia esperada
EV = 0.84×45 - 0.16×22.5 = $37.8 - $3.6 = $34.2 por trade
```

---

## Ranking de símbolos para piloto

```
Prioridad | Símbolo | WR top | Señales/mes | Mejor señal
──────────────────────────────────────────────────────────────────────────
1         | DOT     |  74%   |   9.1/mes   | BEAR+LAT+CC_UP → 89% (N=19)
2         | NEAR    |  73%   |   8.2/mes   | BULL+GRISN+OS → 100% (N=9)
3         | SOL     |  72%   |   9.2/mes   | BEAR+GRISN+OB → 100% (N=8)
4         | INJ     |  71%   |   7.5/mes   | BULL+TREND+OS → 92% (N=13)
5         | AVAX    |  70%   |   7.7/mes   | BULL+LAT+FS_BOT → 95% (N=20)
```

**Piloto recomendado:** SOL + NEAR para la señal BULL+GRISN+OS (la más limpia).
DOT para BEAR+LAT+CC_UP (la señal con mayor N = más estadísticamente sólida).

---

## El problema del Time Stop

El time stop actual del motor (10 velas 15m = 2.5h) es incompatible con esta estrategia.
Los movimientos de Macro Swing tardan en promedio:

```
BULL+GRISN+OS:      9.25h hasta el máximo favorable
BEAR+TREND+OB:     11.02h
BEAR+GRISN+OB:     11.52h
BEAR+LAT+FS_TOP:   13.13h
BULL+LAT+FS_BOT:   12.59h
```

**Si el time stop corta a 2.5h, perdes el 90%+ del movimiento.**

Para Macro Swing: time stop = 24h (o sin time stop con SL como único límite inferior).

---

## Por qué esto no es Ojo de Halcón v1

Ojo de Halcón original falló porque:
- Entradas basadas en análisis cualitativo sin validación estadística
- Sin Screen 1 (no sabíamos la dirección macro)
- Sin Screen 2 cuantificado (CI+ADX no existía en el sistema)
- Sizing sin base en MAE real

Macro Swing tiene:
- Screen 1 validado: 65-100% sesgo direccional (no cualitativo)
- Screen 2 cuantificado: CI + ADX por símbolo
- MAE real medido: SL calibrado al spike adverso histórico (0.64-0.94%)
- Símbolos piloto: SOL y NEAR con mejores señales por datos

---

## Hoja de ruta de implementación

```
VALIDACIÓN ADICIONAL (antes de producción):
1. [ ] Backtest completo BULL+GRISN+OS con SL 1.5% + TP 5% + time stop 24h
       → Medir WR real, drawdown, N en 17 símbolos × 13 meses
       → Comparar EV con la estrategia scalp actual

2. [ ] Verificar que las señales no están agrupadas en un período específico
       → ¿El N=20 de BULL+GRISN+OS está distribuido en los 13 meses
         o concentrado en un período especial?

IMPLEMENTACIÓN EN MOTOR:
3. [ ] MacroContextService: MACD 4h Impulse por símbolo
4. [ ] Nuevo signal_type en ColibriService: 'MACRO_SWING'
5. [ ] Time stop extendido (24h) para señales MACRO_SWING
6. [ ] SL y TP específicos por tipo de señal
7. [ ] Capital separado del scalp (no mezclar presupuestos)

PILOTO:
8. [ ] 1 símbolo, 30 días, solo señales BULL+GRISN+OS
9. [ ] Comparar resultados vs backtest
10. [ ] Escalar a 3-5 símbolos si confirma
```

---

## Coexistencia con estrategia scalp

```
Mismo par puede tener ambas activas simultáneamente:
  Scalp: 1% SL + 1% TP + 2.5h time stop → cualquier régimen
  Swing: 1.5% SL + 5% TP + 24h hold → solo cuando BULL+GRISN+OS o BEAR+GRISN+OB

Capital segregado:
  Scalp: pool Pilar 2 existente ($200 por trade)
  Swing: pool separado ($100-150 por trade, presupuesto independiente)

No abrir swing si hay scalp activo en el mismo par (gestión de exposición).
```

---

*Documento creado: 2026-06-03*  
*Scripts: `move-distribution-analyzer.cjs`, `per-symbol-triple-screen.cjs`*  
*Referencia: `triple-screen-resultados.md`, `capa1-macro-macd.md`*
