# Pilar 2 — Grid de Volatilidad

> Estrategia de grid neutral sobre activos lateralizando con alto volumen intradiario.
> El grid captura oscilaciones repetidas dentro de un rango — no importa si el precio sube
> o baja, cada ciclo completo genera ganancia.
>
> **Modelo validado: V7** — ver sección "Config V7 (modelo activo)" más abajo.
> Scripts: `scripts/backtesting/pilar2-grid-volatilidad/experiments/pilar2-grid-volatilidad-v7-2026-04.cjs`

---

## Concepto

Busca activos que "se mueven mucho pero no van a ningún lado" — alta volatilidad
dentro de un rango definido, sin tendencia direccional.

**Cómo funciona el grid neutral en futuros:**
- Precio sube → ejecuta shorts → cuando baja los cierra con ganancia ✅
- Precio baja → ejecuta longs → cuando sube los cierra con ganancia ✅
- Cada oscilación completa (en cualquier dirección) = un ciclo de ganancia
- Si el precio rompe el rango en cualquier dirección → posiciones acumuladas pierden → SL actúa

Diferencia clave con Pilar 1:
- Pilar 1: lateral de semanas/meses, baja volatilidad, capital principal, compounding
- Grid de Volatilidad: lateral de horas/días, alta volatilidad intradiaria, capital limitado

---

## Indicadores — qué son y para qué sirven

### ER — Efficiency Ratio (Ratio de Eficiencia de Kaufman)

Mide qué tan "directo" es el movimiento del precio comparando la distancia neta recorrida
vs el camino total que hizo.

```
ER = distancia neta (punto A → punto B)
     ────────────────────────────────────
     suma de todos los movimientos individuales
```

Ejemplos:
- Precio va de $100 → $108 en línea recta → ER ≈ 1.0 (tendencial, NO entrar)
- Precio zigzaguea $100→$102→$99→$103→$101→$104 → ER ≈ 0.04 (lateral, IDEAL)

| ER | Interpretación |
|---|---|
| 0.00 – 0.08 | Lateralización fuerte → operación larga posible |
| 0.08 – 0.15 | Lateral confirmado → entrada válida |
| 0.15 – 0.30 | Tendencia leve → evitar |
| > 0.30 | Tendencia clara → no operar |

---

### CHG24 — Cambio porcentual en 24 horas

Cuánto cambió el precio en las últimas 24 horas (96 velas de 15m).

```
CHG24 = |precio ahora - precio hace 24h| / precio hace 24h
```

- CHG24 < 5% → sin tendencia fuerte en el día → condición de entrada ✅
- CHG24 > 5% → el precio tuvo dirección hoy → descartar ❌

---

### CHG7d — Cambio porcentual en 7 días

Lo mismo pero mirando una semana completa. Indicador clave para detectar
lateralizaciones prolongadas — si lleva 7 días sin moverse, probablemente continúe.

```
CHG7d = |precio hoy - precio hace 7 días| / precio hace 7 días
```

- CHG7d < 3% → lleva una semana sin tendencia → candidato a operación larga ✅
- CHG7d > 5% → tuvo movimiento esta semana → solo operación corta si el resto aplica

---

### RSI — Relative Strength Index (14 períodos)

Mide la velocidad y magnitud de los movimientos recientes. Escala 0–100.

- RSI 35–65 → zona neutral, sin momentum → ideal para grid
- RSI streak ≥ 8 velas seguidas en zona neutral → confirma 2h de lateralización real
- RSI < 35 o > 65 → momentum activo → no entrar

---

### ATR — Average True Range (como % del precio)

Mide la amplitud promedio de cada vela. Con leverage, un ATR más alto = más ciclos por hora.

- ATR > 0.3% por vela 15m → volatilidad suficiente para que el grid genere ciclos
- No es filtro de entrada, pero sube el score del candidato

---

## Dos tipos de operación según el perfil del par

### ⚡ CORTO — 48h máximo (Config B recomendada)

Para cuando el par cumple los filtros básicos pero no tiene historial lateral prolongado.
El bot corre hasta SL, TP o cierre manual a las 48h.

**Señales de entrada:**
- ER < 0.15
- CHG24 < 5%
- RSI streak ≥ 8 velas

**Config recomendada:** Config B (12x / SL$10 / TP$30)

---

### 🕐 LARGO — sin límite de tiempo (Config A recomendada)

Para cuando el par muestra lateralización prolongada confirmada. El bot corre hasta
SL o TP sin límite — puede durar días o semanas. Requiere menos monitoreo.

**Señales de entrada (todas deben cumplirse):**
- ER < 0.08 (muy lateral, no solo moderado)
- CHG7d < 3% (lleva una semana sin moverse)
- CHG24 < 3% (tampoco se movió hoy)
- Funding ≈ 0 varios días seguidos (nadie apuesta a ninguna dirección)
- RSI streak ≥ 8 velas en zona neutral

**Config recomendada:** Config A (7x / SL$10 / TP$50+)
Mayor TP porque el grid tiene tiempo de acumular muchos más ciclos.

---

## Configuraciones consolidadas

> Script validado: `scripts/backtesting/pilar2-grid-volatilidad/pilar2-grid-volatilidad-v6-2026-04.cjs`
> Datos: SOLUSDT 15m | ago 2022 → abr 2026 (3.75 años)

### Parámetros fijos (ambas configs)

| Parámetro | Valor |
|---|---|
| Capital por bot | $200 — Isolated |
| Rango | 15% (±7.5% desde entrada) |
| Grids | 30 — spacing 0.50% |
| Rango inferior | entrada × 0.925 |
| Rango superior | entrada × 1.075 |

---

### Config A — Conservadora ⭐ (inicio / operaciones largas)

| Parámetro | Valor |
|---|---|
| Apalancamiento | **7x** |
| Notional | $1.400 |
| Stop Loss PnL | **-$10** |
| Take Profit PnL | **+$15** (corto) / **+$50+** (largo) |
| Liquidación | **-13.8%** desde entrada |
| Duración | Hasta SL/TP — sin límite en operaciones largas |

**Rendimiento (config corto, backtest):**
- **+$152/mes** con 1 par — **+$760/mes** con 5 pares ($1.000 capital)
- 70% win rate | +$6.62/trade | ratio 1.40x
- Salidas: 54% TP | 29% SL | 17% manual (avg +$13 cuando se cierra manual)

---

### Config B — Agresiva ⭐ (mejor ratio validado, operaciones cortas)

| Parámetro | Valor |
|---|---|
| Apalancamiento | **12x** |
| Notional | $2.400 |
| Stop Loss PnL | **-$10** |
| Take Profit PnL | **+$30** |
| Liquidación | **-7.8%** desde entrada |
| Duración | 48h → cerrar manual si no tocó SL/TP |

**Rendimiento (backtest):**
- **+$295/mes** con 1 par — **+$1.475/mes** con 5 pares ($1.000 capital)
- 63% win rate | +$12.84/trade | ratio 2.65x
- Salidas: 42% TP | 37% SL | 21% manual (98% positivos, avg +$18.64)

> ⚠️ Con 12x y -7.8% de colchón, monitorear eventos macro durante las 48h del bot.
> El SL actúa antes de la liquidación pero un flash crash puede comprimir los tiempos.

---

### Comparativa rápida

| | Config A (7x) | Config B (12x) |
|---|---|---|
| PnL/mes (1 par) | +$152 | **+$295** |
| PnL/mes (5 pares) | +$760 | **+$1.475** |
| Win rate | 70% | 63% |
| Ratio | 1.40x | **2.65x** |
| Liquidación | Bajo (-13.8%) | Medio (-7.8%) |
| Tipo operación | Corto y largo | Solo corto (48h) |
| Para cuándo | Inicio / mercado volátil / operaciones largas | Mercado lateral confirmado |

---

## Filtros de detección — timeframe 15m

### Filtros base (obligatorios para ambos tipos)

| # | Indicador | Umbral | Qué confirma |
|---|---|---|---|
| 1 | RSI 14p | 35–65 | Sin momentum activo |
| 2 | RSI streak | ≥ 8 velas seguidas | 2h mínimo de lateralización real |
| 3 | ER | < 0.15 | Precio lateral confirmado |
| 4 | CHG24 | < 5% | Sin tendencia hoy |

### Filtros adicionales para operación LARGA

| # | Indicador | Umbral | Qué confirma |
|---|---|---|---|
| 5 | ER | < 0.08 | Lateralización fuerte |
| 6 | CHG7d | < 3% | Una semana sin tendencia |
| 7 | Funding | ≈ 0% varios días | Sin sesgo direccional del mercado |

### Sistema de scoring (0–100)

Ranking cuando hay varios candidatos. No es requisito, es priorización.

| Componente | Peso | Cómo se puntúa |
|---|---|---|
| ER bajo | 40 pts | ER=0 → 40pts, ER=0.15 → 0pts |
| RSI cerca de 50 | 30 pts | RSI=50 → 30pts, RSI=35/65 → 0pts |
| CHG24 cerca de 0% | 20 pts | CHG24=0% → 20pts, CHG24=5% → 0pts |
| ATR alto | 10 pts | ATR≥4% → 10pts, escala lineal |

Score ≥ 61 = candidato de alta calidad. Máximo 5 bots simultáneos.

---

## Señales de veto — no operar aunque pase los filtros

- CHG24 > 5% → tiene tendencia
- Funding > +0.05% o < -0.05% → mercado tomando dirección
- RSI 4h > 70 o < 30 → momentum real activo
- Catalizador de noticias próximo (listing, upgrade, anuncio macro)
- Volumen en spike único y luego cayendo → pump/dump, no lateral

---

## Flujo diario de detección

```
Cuando el usuario pide "analizá candidatos para grid de volatilidad":

1. Bash: GET fapi.binance.com/fapi/v1/ticker/24hr
   → Filtrar: volumen > $300M, CHG24 < 5%, excluir stables
   → Tomar top candidatos por volumen

2. Por cada candidato: descargar 120–480 velas 15m
   → Calcular RSI, ER, CHG24, CHG7d, ATR, streak
   → Aplicar filtros base (todos deben pasar)
   → Verificar filtros adicionales para clasificar tipo

3. Clasificar y reportar:

   ⚡ CORTO (Config B 12x/TP$30/48h)
      ER < 0.15 | CHG24 < 5% | RSI neutral
      → Entrar, dejar correr, gestión mínima

   🕐 LARGO (Config A 7x/TP$50+/sin límite)
      ER < 0.08 | CHG7d < 3% | CHG24 < 3% | funding ≈ 0
      → Mayor potencial, menos frecuencia, más paciencia

   ❌ NO OPERAR
      Cualquier filtro base falla

4. Para los que pasan: calcular config exacta (rango, grids, SL/TP)
   → El usuario abre el bot en Binance UI
```

---

## Configuración en Binance UI

```
1. Futuros → [PAR] → Bot → Grid
2. Modo: Neutral
3. Rango inferior: precio_entrada × 0.925   (-7.5%)
4. Rango superior: precio_entrada × 1.075   (+7.5%)
5. Grids: 30
6. Capital: $200 | Leverage: según config | Isolated
7. Stop por PnL:
   → Config A corto:  Pérdida $10  | Ganancia $15
   → Config A largo:  Pérdida $10  | Ganancia $50+
   → Config B:        Pérdida $10  | Ganancia $30
```

El SL/TP se configura como "Stop por PnL" al crear el bot — cierra automáticamente
cuando el PnL total (realizado + no realizado) toca cualquiera de los dos límites.

---

## Gestión del capital

- Capital fijo separado de Pilar 1: $200 por bot, no mezclar
- Si el bot cierra con ganancia → acumular en fondo Pilar 2
- Máximo 3–5 bots simultáneos (cada uno $200 independiente)
- Config B (12x) solo en mercado lateral confirmado, no en alta volatilidad macro

---

---

## ⭐ Config V7 — Modelo activo validado (2026-04)

> Investigación completa: sesión 2026-04-26. Todos los modelos anteriores con SL/TP por PnL fueron descartados.
> V7 es el único modelo con resultado positivo histórico.

### Por qué los modelos PnL-based no funcionan

Con leverage alto (7x–20x), el PnL total = realized + unrealized. El unrealized oscila violentamente dentro del rango — una vela adversa genera unrealized negativo grande antes de que el realized lo compense. Resultado: el SL por PnL se dispara en falso constantemente.

Modelos descartados (todos negativos en 3.7 años de backtest):

| Config | $/mes | WR | Problema |
|---|---|---|---|
| 20x SL-$20 TP+$50 PnL | -$164 | 19% | Unrealized liquida antes de acumular |
| 7x SL-$30 TP+$50 PnL | -$52 | 27% | Mismo problema a menor escala |
| Híbrido 20x (SL precio + TP PnL) | -$122 | 60% | SL precio correcto, pero con 20x el unrealized al romper = -$100+ |
| Híbrido 12x (SL precio + TP PnL) | -$60 | 59% | Mejor, pero ratio avg_win/avg_loss = 0.44x — insuficiente |

**Limitación de la UI de Binance:** el bot de grid permite elegir un tipo de trigger (Price, PnL, o ROI%) que se aplica igual a SL y TP. No es posible combinar SL por precio con TP por PnL en el mismo bot.

### Cómo funciona V7

- **SL: por precio** — cuando la vela cierra fuera del rango ±1% buffer → bot para
- **TP: ninguno automático** — el usuario cierra manualmente a las ~48h
- El bot solo acumula **realized PnL** de ciclos completados dentro del rango
- Sin TP, el bot no interrumpe el compounding de realized en momentos temporalmente malos de unrealized

### Resultados V7 por leverage (BNBUSDT, 3.7 años, $200 capital)

| Leverage | Notional | WR | $/mes | Liq. distancia |
|---|---|---|---|---|
| 7x | $1,400 | 80% | +$45 | -13.8% |
| 10x | $2,000 | 80% | +$65 | -9.5% ✅ recomendado |
| 12x | $2,400 | 80% | +$78 | -7.8% (límite) |

El 80% de win rate se mantiene igual en todos — el leverage no afecta cuántas veces el precio rompe el rango, solo la magnitud de ganancia/pérdida.

**10x es el punto óptimo:** colchón de liquidación razonable (-9.5%) sin sacrificar demasiado retorno vs 12x.

### Parámetros del bot activo (BNB 2026-04-26)

| Parámetro | Valor |
|---|---|
| Capital | $475 — Isolated |
| Leverage | 10x |
| Notional | $4,750 |
| Tipo | Geométrico |
| Grids | 30 (0.46% spacing) |
| Rango | $596 – $694 (~16.4%) |
| SL inferior | $590 (Price trigger — Last Price) |
| SL superior | $701 (Price trigger — Last Price) |
| TP | Sin automático — cierre manual ~48h |
| Cerrar posiciones en stop | ✅ Activado |

### Configuración en Binance UI (V7)

```
1. Futuros → BNBUSDT → Bot → Grid de Contratos
2. Modo: Neutral
3. Tipo: Geométrico
4. Rango inferior: entrada × 0.925
5. Rango superior: entrada × 1.075  (ajustar ±2% según sesgo BTC)
6. Grids: 30
7. Capital: según config | Leverage: 10x | Isolated
8. Avanzado → Stop trigger: PRECIO (no PnL)
   → Precio inferior de stop: rango_min × 0.99
   → Precio superior de stop: rango_max × 1.01
   → Cerrar todas las posiciones en stop: ✅ ACTIVADO
   → Sin TP automático
9. Cerrar manualmente a las ~48h desde la apertura
```

### Por qué el SL superior también es necesario

En un grid neutral, cuando el precio supera el techo el bot ejecutó todas las órdenes de venta y acumula posiciones short descubiertas si sigue subiendo. El riesgo es simétrico — tanto por abajo como por arriba. El backtest muestra ~25 sl_high y ~32 sl_low en 3.7 años: prácticamente iguales.

### Nota sobre trigger en la UI vs backtest

El backtest usa cierre de vela 15m para detectar ruptura (más conservador). La UI de Binance usa Last Price en tiempo real (más reactivo). Esto puede hacer que el SL se dispare ligeramente antes en la UI real. En la práctica la diferencia es mínima.

---

## Diferencia con el Grid Bajista (pendiente)

| | Grid de Volatilidad | Grid Bajista |
|---|---|---|
| Sesgo | Neutral | Bajista |
| RSI | 35–65 (oscilando) | 35–65 con precio cerca del techo |
| Funding | ~0 | Positivo alto (longs atrapados) |
| Posición inicial | Precio en centro del rango | Precio cerca del techo del rango |
| Catalizador | Lateral puro | Asset pumpeado que "pelea" al bajar |
| Riesgo principal | Ruptura de rango | Caída libre sin rebote |
