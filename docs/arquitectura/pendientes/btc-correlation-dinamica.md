# BTC Correlation Dinámica — Capa de Contexto IC Matrix

## Idea general

Incorporar la correlación en tiempo real entre el símbolo objetivo y BTC como
variable adicional en el análisis IC Matrix, medida en el momento exacto del trade
y no como valor estático. La correlación BTC-altcoin no es constante: varía según
el régimen de mercado (risk-on, risk-off, alt season, dominance alta/baja).

## Motivación

Durante el análisis de 4h → 1h → 15m ya se evalúa el contexto propio del par.
Pero si en ese mismo momento BTC tiene una correlación alta con el par, un movimiento
BTC adverso puede romper el setup antes de que se complete el Failure Swing.
Conocer la correlación actual permite ajustar la confianza del trade o directamente
vetar entradas cuando el par está "pegado" a BTC y BTC tiene estructura contraria.

## Cómo medirla

**Ventana deslizante sobre retornos 1h:** correlación de Pearson entre los retornos
1h del par y los retornos 1h de BTC, calculada sobre las últimas N velas (sugerido: 20-30 velas = 20-30h).

```
corr_actual = pearson(returns_pair[-N:], returns_btc[-N:])
```

Rangos de interpretación:
- corr ≥ 0.80 → par muy pegado a BTC — el setup depende fuertemente del movimiento BTC
- corr 0.50-0.80 → correlación moderada — BTC es un factor pero no dominante  
- corr < 0.50 → par con dinámica propia — setup más independiente (más valioso)

## Cómo usarla en el pipeline

**Opción A — Informativa (más simple, primer paso):**
Mostrar la correlación actual en el log de señal y en el log de Lupa.
El trader/sistema puede verla pero no veta automáticamente.

**Opción B — Factor en Lupa score:**
Agregar un eje de correlación al Lupa v3:
- corr < 0.50 → +1 punto (dinámica propia, setup más sólido)
- corr 0.50-0.80 → 0 puntos
- corr ≥ 0.80 → -1 punto (riesgo de que BTC rompa el setup)

**Opción C — Análisis paralelo BTC:**
Cuando corr ≥ 0.70, correr en paralelo el análisis IC de BTC en el mismo timeframe.
Si BTC tiene S1 contrario al trade → veto o reducción de score.
Si BTC confirma → bonus de confianza.

## Datos necesarios

El fetcher ya descarga klines de Binance por símbolo.
Solo agregar: fetch de BTCUSDT 1h en cada ciclo del scanner y calcular correlación
rolling. Costo computacional bajo (un fetch extra, cálculo O(N) por símbolo).

## Cuándo implementar

Post-30 trades reales productivos. Necesitamos datos reales primero para entender
si la correlación dinámica cambia el outcome de los trades que ya tenemos.
Prioridad: MEDIA. No es bloqueante para el modelo actual.

## Referencia cruzada

- Lupa v3 actual: `scripts/motor/src/ic-matrix/lupa/ic-matrix-lupa.service.ts`
- Fetcher: `scripts/motor/src/fetcher/fetcher.service.ts`
- Tipos IC Matrix: `scripts/motor/src/ic-matrix/ic-matrix.types.ts`
