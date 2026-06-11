# Grids Direccionales — Long-Only y Short-Only en Tendencia
## Fuente: investigación propia + Passivbot + DGT paper (arXiv 2506.11921)

---

## El cambio de paradigma

Un grid neutral captura oscilación **sin bias direccional**. Un grid direccional apuesta a que el mercado **seguirá moviéndose en una dirección** mientras oscila dentro de esa tendencia.

La diferencia no es cosmética: es matemática.

- Grid neutral: coloca órdenes simétricas arriba y abajo del centro
- Grid long-only: coloca órdenes de compra escalonadas abajo, vende cada spike arriba
- Grid short-only: vende escalonado arriba, cubre cada dip abajo

**Ventaja del direccional en tendencia:** acumula inventario en la dirección correcta mientras captura oscilaciones. Cuando el precio avanza, el P&L del inventario más el profit por round-trips compone en la misma dirección.

**Riesgo del direccional en lateralización:** si el precio no avanza, el inventario acumulado no contribuye — solo los round-trips producen profit. Igual que el neutral.

**Riesgo del direccional en contra-tendencia:** el grid long acumula longs mientras el precio cae → el inventario sangra, los round-trips de profit no compensan → pérdida potencial ilimitada sin stop.

---

## Mecánica del grid long-only

```
Precio actual: $100
Niveles buy: $99, $98, $97, $96, $95 (cada $1 = 1%)
Para cada nivel: cuando llega a $99, compra X contratos
  → coloca sell en $100 (+1%) = round-trip completado
  → coloca nuevo buy en $98 (continúa el escalonamiento)

Si precio cae a $95:
  Tienes 5 posiciones abiertas: compradas en $99, $98, $97, $96, $95
  Inventario acumulado = 5 × X contratos × pérdida de cada nivel
  Unrealized PnL = -5X × promedio de pérdida

Si precio vuelve a $100:
  Cierra todas las posiciones + profit de round-trips = neto positivo
  
Si precio cae a $80:
  Inventario destruye todo el profit de round-trips → -$
```

**La trampa:** el grid long parece resistente a caídas moderadas (acumula y promedia). Pero una caída sostenida lo convierte en un promediador agresivo sin stop — exactamente el patrón que destruyó el caso SOL.

---

## Detección de tendencia: ADX + DI+/DI- (núcleo del filtro)

ADX mide la **fuerza** de la tendencia, sin indicar dirección. DI+ y DI- indican dirección.

```
Condición para grid LONG:
  ADX > 25 (tendencia presente)
  DI+ > DI- (fuerza alcista dominante)
  ADX < 50 (no explosivo — aún hay oscilación aprovechable)

Condición para grid SHORT:
  ADX > 25 (tendencia presente)
  DI- > DI+ (fuerza bajista dominante)

Condición para grid NEUTRAL:
  ADX < 20 (lateralización)

Zona de transición (ADX 20-25):
  Grid neutral tamaño reducido (30% menos capital)
  No abrir grid direccional hasta confirmación > 25
```

### Supertrend como gate adicional

El Supertrend(10, 3) es un indicador de tendencia binario basado en ATR:
- Precio sobre Supertrend = tendencia alcista → confirma grid long
- Precio bajo Supertrend = tendencia bajista → confirma grid short
- Flip del Supertrend = señal de cierre del grid anterior

**Ventaja sobre ADX solo:** el Supertrend da precio de referencia para el stop del grid. ADX dice cuándo hay tendencia; Supertrend dice en qué nivel cerrar si la tendencia se revierte.

```
Grid long se mantiene mientras: ADX > 25 + DI+ > DI- + precio > Supertrend
Grid long se cierra cuando: Supertrend flip O ADX < 20 (dos semanas seguidas)
```

### EMA como filtro de largo plazo

```
EMA 200 (4h) como contexto estructural:
  Precio > EMA200 → sesgo alcista de largo plazo → preferir grid long
  Precio < EMA200 → sesgo bajista → preferir grid short o neutral

No operar grid direccional en contra de EMA200.
```

---

## El problema del martingale — Wallet Exposure Limit (WEL)

El grid direccional tiene un problema estructural: si el precio va en contra, el sistema **sigue abriendo posiciones** en cada nivel (eso es el diseño). Sin un límite, esto es equivalente a un martingale.

**Solución de Passivbot: WEL (wallet_exposure_limit)**

```
WEL = exposición_total_en_símbolo / balance_wallet

WEL ≤ 1.0: nunca exponer más del 100% del wallet en un símbolo
WEL recomendado grid direccional: 0.3–0.5 (30-50% del wallet)
WEL para grid neutral (menos riesgo): 0.5–0.7

Cuando el precio cae y la exposición supera WEL:
  → No abrir más posiciones en ese nivel
  → Mantener las existentes hasta recuperación o stop
```

**El WEL convierte el martingale en exposición acotada.** El riesgo máximo es WEL × balance, no "todo el capital hasta que el precio vuelva".

### Unstucking automático (Passivbot)

Cuando el grid se "stasca" (precio muy abajo del primer nivel, posiciones en pérdida, no hay señal de recuperación):

```
unstuck_threshold = -0.3  ← pérdida del -30% del capital asignado
unstuck_loss_pct = 0.05   ← cerrar el 5% de la posición más en pérdida

Cada candle: si unrealized_pnl < unstuck_threshold × balance:
  → Cerrar 5% del inventario más profundo en pérdida
  → Aceptar pérdida realizada para evitar pérdida catastrófica
```

Esto es el mecanismo que un grid neutral no tiene por defecto y que el caso SOL requería.

---

## Funding rate — el costo oculto del grid direccional

En futuros perpetuos, el funding se paga cada 4-8h. Para un grid long-heavy:

```
Funding positivo (>0): LONGS pagan a SHORTS → costo para grid long
Funding negativo (<0): SHORTS pagan a LONGS → ingreso para grid long

Datos empíricos BTC (2021-2024):
  Funding promedio en bull market: +0.01% por 8h = 0.1% diario = 36% anual
  Funding extremo (Jan 2026): +0.051% = 0.51% en 8h = 96% anual (destruye el grid)
  Funding en neutral/lateral: cerca de 0%
```

**Regla de funding para grid long:**

```
funding_8h > 0.02% → costo anualizado > 15% → monitorear
funding_8h > 0.03% → costo > 27% → pausar nuevas órdenes long
funding_8h > 0.05% → costo > 54% → exit completo o switch a neutral
```

### Funding como señal de régimen

Funding muy positivo en BTC → mercado apalancado al alza → rally insostenible → probable corrección.
Esta señal fue mencionada en el análisis del ciclo 2026: cuando el funding de BTC superó 0.05% sostenido, siguió una corrección de -20%.

**Para el grid:** no solo es un costo — es información sobre el estado del mercado.

---

## Cálculo de liquidación — nunca ignorar

En futuros con leverage, el precio de liquidación es:

```
Grid LONG con leverage N, entry promedio E:
  Liquidación ≈ E × (1 - 1/N) = E × (N-1)/N

Con 3x leverage: liquidación ≈ entry × 0.667 = -33% desde entry
Con 5x leverage: liquidación ≈ entry × 0.800 = -20% desde entry
Con 10x leverage: liquidación ≈ entry × 0.900 = -10% desde entry
```

**El leverage amplifica el grid pero acorta el espacio disponible para que el precio "rebote".**

En el caso SOL del contexto:
- Leverage 3x
- Grid con inventario acumulado en múltiples niveles
- Cada nuevo nivel aumenta el entry promedio → sube el precio de liquidación
- Una caída del 30% desde el entry promedio (>33% del capital en riesgo) = liquidación total

**Regla práctica:** con 3x leverage, el rango total del grid + inventario acumulado no puede superar el 25% del precio de entry (margen de seguridad antes de la zona de liquidación).

---

## Trailing grids — capturar tendencias largas

El grid estático tiene rango fijo. El trailing grid **mueve el rango** cuando el precio avanza en la dirección esperada.

```
Grid long con trailing:
  Rango inicial: $95–$105
  Precio alcanza $105 (límite superior):
    → Grid estático: halt + redeploy manual (DGT)
    → Grid trailing: sube el rango a $100–$110 automáticamente
    → Profit de los round-trips dentro de $95–$105 se realizan
    → Nuevo grid captura la siguiente oscilación en $100–$110

Trail speed: no mover más de 1 nivel por cada X% de movimiento
Trail threshold: solo mover si precio cierra >5% sobre el límite superior
```

**Riesgo del trailing:** si el precio sube rápido y el grid no puede capturar round-trips antes del trail, pierde el beneficio del grid y termina como si fuera una posición long normal (sin grid benefit).

---

## Gestión de órdenes en mercados reales

### Gap protection

Si una vela cierra con body > 2× ATR (gap o movimiento brusco):
```
→ No colocar nuevas órdenes por 2-3 velas
→ Evaluar si el precio está en zona válida del grid o rompió el rango
→ Si rompió: evaluar exit, no esperar rebote automático
```

### Fill rate en grid directions

Los grids direccionales tienen asimetría en fill rate:
- Grid long: las orders de buy se llenan rápido en caídas, las de sell tardan en subidas lentas
- Grid short: inverso

El profit realizado viene de los sells. En tendencias alcistas moderadas, el long grid realiza profit rápido. En laterales perfectos, realiza profit en ambas direcciones. En tendencias bajistas, solo acumula inventario sin cerrar.

---

## Resultados empíricos — DGT vs grid estático

Del paper arXiv 2506.11921, backtest BTC/ETH 2021–2024:

| Condición de mercado | Grid estático | Grid long con DGT |
|---|---|---|
| Bull run 2021 | +80–120% | +120–180% (captura tendencia) |
| Bear market 2022 | -60–80% (sigue mercado) | -15–25% (DGT cut downside) |
| Lateral 2023 | +5–15% | +8–20% (trailing captura breakouts) |
| Recovery 2024 | +30–50% | +45–70% |

**Conclusión clave:** la asimetría DGT (captura upside, corta downside) multiplica el edge del grid long sin cambiar la mecánica básica. El resultado mejora porque se captura más del bull run (trailing) y se corta la exposición en el bear market (DGT stop).

---

## Síntesis: cuándo usar cada tipo de grid

| Condición | Grid recomendado |
|---|---|
| ADX < 20 + CI > 61.8 | NEUTRAL — máxima eficiencia en lateral |
| ADX 20–25 | NEUTRAL reducido (30% menos capital) |
| ADX > 25 + DI+ > DI- + S1=BULL | LONG — capturas tendencia + oscilación |
| ADX > 25 + DI- > DI+ + S1=BEAR | SHORT — capturas bajada + oscilación |
| ADX > 40 (tendencia explosiva) | PAUSA — sin grid hasta que modere |
| Funding > 0.05% (grid long) | NEUTRAL o EXIT — funding destruye edge |
| BTC mensual > +8% + S1=BULL | Confirmar grid long (señal estructural) |
| BTC mensual < -10% + S1=BEAR | Confirmar grid short |

---

*Investigación: Diego Tavelli + Claude | 2026-06-11*
*Base: arXiv 2506.11921, Passivbot (github.com/enarjord/passivbot), Jesse framework*
