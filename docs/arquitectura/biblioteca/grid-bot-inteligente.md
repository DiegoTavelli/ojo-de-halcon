# Grid Bot Inteligente — Investigación y Diseño Base
## Creado: 2026-06-11 | Estado: investigación pre-diseño

---

## El problema que queremos resolver

El grid de Binance es simple y funciona en lateral. Pero tiene fallas estructurales:
- No puede cerrar órdenes individuales ni parcialmente
- No detecta cambio de régimen → grid sigue corriendo durante tendencias
- No tiene stop de drawdown → grids ganadores se convierten en pérdidas
- No monitorea funding → en mercados bajistas el funding drain destruye el P&L

**Caso real:** SOL grid generó +$30, mercado cayó, no se pudo salir → -$80 = -$50 neto.
La causa no fue el análisis — fue la falta de control sobre el capital.

**Solución:** un grid propio, construido sobre la infraestructura que ya tenemos.

---

## Fundamento matemático (arXiv 2506.11921 — Junio 2025)

Un grid simétrico sin filtros de régimen tiene **expectativa exactamente cero** antes de comisiones.

La fórmula del valor esperado bajo random walk:
```
E_i = 2E_{i-1} - E_{i-2} - 2
```
Cuando el precio se desvía `m` pasos del centro, el EV deteriora **cuadráticamente**.

**Conclusión clave del paper:** los exits de régimen no son "mejoras" — son lo que hace al grid Kelly-positivo. Sin ellos, Kelly dice: no juegues (f* = 0% o negativo).

**Con exit de régimen (pérdida máxima acotada a 1.5%):**
```
b = profit_avg / loss_max = 0.8% / 1.5% = 0.53
f* = (0.53 × 0.80 - 0.20) / 0.53 = 42%  → 10-21% capital útil por grid
```

---

## Cómo funciona un grid (conceptos base)

### Tipos
- **Neutral (hedge mode):** LONG abajo del centro, SHORT arriba. Captura oscilación sin bias direccional. Ideal para lateralización.
- **Long-bias:** Solo compra/vende. Acumula inventario largo al caer. Requiere confianza alcista.
- **Short-bias:** Vende primero, compra a la baja. Para tendencias bajistas confirmadas.

### Fórmula de profit
```
Geométrico: profit_por_nivel = quantity × precio_entrada × spacing%
Aritmético: profit_por_nivel = quantity × spacing_absoluto
```
El **geométrico es superior** en precio: el profit por trade es un % constante del precio, no un dólar fijo.

### Fallas clásicas
| Falla | Causa | Solución |
|---|---|---|
| Tendencia sostenida | Precio sale del rango | Exit de régimen (ADX/EMA) |
| Gap brusco | Todas las órdenes se llenan a la vez | Candle body > 2x ATR → halt |
| Funding drain | Funding negativo > profit por nivel | Monitor funding cada 4h |
| Fee erosion | Fee (0.04% taker) > profit si spacing < 0.5% | Spacing mínimo 1.0% |

---

## Régimen y espaciado adaptativo (el corazón del sistema)

### Espaciado basado en ATR
```
ATR_pct = ATR(14, 4h) / precio_actual × 100
spacing = clamp(ATR_pct × 0.6, 1.0%, 4.0%)
rebuild_threshold = 0.3%  ← reconstruir grid solo si spacing cambia ≥0.3%
```

| ATR% | Régimen | Espaciado derivado |
|---|---|---|
| < 1.0% | Volatilidad baja | 1.0% (floor) |
| 1.0–2.0% | Normal | 1.0–1.2% |
| 2.0–3.0% | Alto | 1.2–1.8% |
| > 3.3% | Extremo | hasta 4.0% (cap) |

Recalcular cada hora. No reconstruir si el cambio es < 0.3% (evita thrashing).

### Filtro de régimen — ADX
| ADX | Señal | Acción grid |
|---|---|---|
| < 20 | Lateral confirmado | Grid óptimo, tamaño completo |
| 20–25 | Borderline | Reducir tamaño 30% |
| > 25 | Tendencia | Pausar nuevas órdenes |
| > 40 | Tendencia fuerte | Exit completo |

ADX no indica dirección, solo fuerza. Combinar con DI+/DI- para bias.

### Filtro RSI (capa de contexto)
- RSI 4h entre 40–60 → zona óptima para grid neutral
- RSI 4h > 70 → no abrir grid long-bias (riesgo reversión)
- RSI 4h < 30 → no abrir grid short-bias
- RSI 1h cruzando de extremo de vuelta al centro → señal de reset de grid (nuevo centro)

### Bollinger Bands para límites
- Límite superior = BB(20,2) upper
- Límite inferior = BB(20,2) lower
- BB squeeze (bandas convergiendo) → tightener spacing
- BB expansion → widening spacing (mismo resultado que ATR adaptativo)

---

## Controles de riesgo (lo que Binance no da)

### 1. Stop de drawdown rolling
- Definir `max_drawdown_pct` desde el peak de balance del grid (sugerido: 15%)
- Si balance_grid < peak × (1 - 0.15) → cerrar todo y halt

### 2. Unwinding gradual del inventario
Si precio cae X% por debajo del límite inferior del grid:
```
-10% del límite: cerrar 25% del inventario
-20% del límite: cerrar 50%
-30% del límite: cerrar 100% y halt
```

### 3. Monitor de funding
- Si funding rate > 0.02% per 8h en grid long-bias → pausar nuevas órdenes long
- Si funding > 0.05% → considerar switch a neutral o exit
- Binance paga funding cada 4h → monitorear antes de cada periodo

### 4. Capital máximo por símbolo
- Max 20% del capital Pilar 1 en un solo grid
- 30–40% del capital total en reserva sin asignar (buffer de margin call)
- Correlación BTC: no correr grids simultáneos en >3 alts sin check de correlación

### 5. Protección de gap
- Si una vela cierra con body > 2x ATR → halt temporario, no abrir nuevas órdenes hasta confirmación

---

## Conexión con nuestra arquitectura actual

### Lo que ya tenemos y sirve directamente

| Componente IC Matrix | Uso en Grid |
|---|---|
| `S1` (MACD 4h = BULL/BEAR/NEUTRAL) | Capa 0 del grid: ¿abrir grid long, short o neutral? |
| `ADX14` (ya calculado en 1h) | Filtro de régimen: ADX < 25 = grid-friendly |
| `CI14` (Choppiness Index) | CI > 61.8 = lateral confirmado → grid ideal |
| `RSI 1h` | Gate de bias: RSI 40-60 = neutral; extremos = evitar bias |
| `ATR 4h` | Espaciado dinámico del grid |
| `FetcherService` | Ya consume klines de Binance — reutilizable |
| `BinanceCustomFuturesNewOrder` | Coloca órdenes LIMIT — base del grid |

### Arquitectura en capas (propuesta, al estilo Triple Screen)

```
Capa 0 — 4h (qué tipo de grid):
  S1 = BULL + ADX < 25 + CI > 61.8 → grid long-bias o neutral
  S1 = BEAR + ADX < 25 + CI > 61.8 → grid short-bias o neutral
  S1 = BEAR/BULL + ADX > 25        → NO grid (tendencia activa)

Capa 1 — 1h (parámetros del grid):
  RSI 1h 40-60       → neutral, spacing normal
  RSI 1h < 40        → zone oversold → aumentar bias long si capa 0 = BULL
  ATR 4h             → calcular spacing = clamp(ATR_pct × 0.6, 1%, 4%)
  BB(20,2)           → límites superior e inferior del grid

Capa 2 — ejecución continua (15m o 5m):
  Monitor de inventario: ¿cuántos niveles llenados?
  Monitor de funding: ¿costo actual por hora?
  Monitor de ADX: ¿cambió régimen?
  Unwinding gradual si precio rompe límites
  Reconstruir grid si ATR cambió > 0.3%
```

### Dynamic Grid Trading (DGT) — la idea más valiosa

El paper arXiv 2506.11921 propone: cuando precio rompe el límite **superior** → recuperar capital y redeployar grid en nuevo centro. Cuando precio rompe el límite **inferior** → stop-loss, cerrar todo.

Asimetría intencional: **capturas las tendencias alcistas, cortás las bajistas.**
Resultado en BTC/ETH 2021-2024: 60-70% IRR anualizado.

Esto resuelve el problema de Diego con SOL: el grid se hubiera detenido cuando el precio cruzó el límite inferior, no hubiera seguido acumulando pérdidas.

---

## Referencias open-source

| Proyecto | Lenguaje | Relevante |
|---|---|---|
| **Passivbot** (github.com/enarjord/passivbot) | Python + Rust | Más completo. Soporta Binance, tiene unstucking automático y TWEL enforcer |
| **jordantete/grid_trading_bot** | Python | Más simple, con Grafana monitoring. Buena arquitectura modular |
| **Jesse** (jesse.trade) | Python | 300+ indicadores, backtesting robusto para grids con régimen |
| **Freqtrade** | Python | adjust_trade_position() hooks para simular grid, pero no nativo |

---

## Próximos pasos de investigación (antes de implementar)

1. **H-Grid-1:** Backtest de un grid neutral ATR-adaptativo en SOL/ADA (nuestros activos Pilar 1) con y sin exit de régimen — ¿cuánto hubiera cambiado el resultado histórico?
2. **H-Grid-2:** Sensibilidad al ATR multiplier para spacing (similar a H20 de IC Matrix)
3. **H-Grid-3:** Impacto del funding rate en el P&L histórico (¿cuándo el funding destruye el edge?)
4. **Arquitectura:** Diseñar el GridExecutorService reutilizando FetcherService + BinanceCustomFuturesNewOrder

---

## Principios que guían el diseño

- **Wyckoff:** el mercado alterna entre acumulación/distribución y tendencia. Un grid neutral funciona en acumulación/distribución, no en tendencia. S1 BEAR + ADX > 25 = salir del grid.
- **Kelly:** sin exit de régimen, Kelly = 0. El control de riesgo es lo que convierte el grid en edge real.
- **Taleb:** el riesgo no es la pérdida ordinaria — es la pérdida de inventario durante una tendencia sostenida. El unwinding gradual es la barbell de Kelly aplicada al grid.
- **Feynman:** la regla tiene que ser simple: "si ADX > 25, no hay grid". Una regla que requiere interpretación no es una regla.

---

*Investigación: Diego Tavelli + Claude | 2026-06-11*
*Base: arXiv 2506.11921, Passivbot, jordantete/grid_trading_bot, Jesse framework*
