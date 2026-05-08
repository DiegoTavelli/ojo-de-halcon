# Pilar 1 LONG Standalone

> Estrategia independiente del grid neutral. Cuando se detecta inicio de bull run,
> se asigna capital separado a una posición LONG sobre el mismo par.
> El grid neutral **sigue corriendo** — no se cierra ni interrumpe.

---

## La idea

El modelo integrado (V3) cierra el grid y redirige todo el capital al LONG.
Esta variante opera diferente:

- El grid neutral sigue generando ciclos sin interrupciones
- Se asigna **30% del capital del bot** a una entrada LONG al precio de señal
- Opcionalmente se agrega hasta un **20% más** si hay dip en los primeros días
- Capital máximo en LONG: **50% del bot** — el otro 50% queda como margen de seguridad

```
Grid neutral:  $1,765  → sigue corriendo, genera ciclos, no se toca
LONG entrada:  $530    → entra al precio de señal (30%)
LONG extra:    $353    → solo si hay dip de 3–5% en los primeros días (20%)
               ─────
Total max:     $882    → 50% del bot
```

---

## Señal de entrada — igual que el modelo integrado

Se evalúa al cierre de cada mes:

| Condición | Valor |
|---|---|
| Shifts ↑ ese mes | ≥ 1 (y más ↑ que ↓) |
| BTC mensual | > +8% |

Si ambas se cumplen → `señal pendiente`

**Primera vela del mes siguiente:**
- Verificar: **BTC 7d > 0%** en ese instante
- Si pasa → entrar LONG con el 30% al precio actual
- Si no pasa → cancelar señal, seguir solo en grid neutral

---

## Estructura de la operación

### Entrada base (obligatoria)

```
Instrumento: LONG MARKET (o BUY LIMIT muy cerca del precio)
Capital:     30% del bot — ej. $530 para SOL / $529 para ADA
Leverage:    3x (igual que el grid)
Margin:      ISOLATED
```

### Entrada adicional (opcional — solo si hay dip)

Después de entrar, si el precio baja 3–5% en los **primeros 3 días**:

```
Condición:   precio cae ≥ 3% desde la entrada base
Capital:     20% adicional del bot — ej. $353 para SOL / $353 para ADA
Tipo:        BUY LIMIT en el nivel de dip (-3% o -5% desde entrada)
Tiempo max:  solo durante los primeros 3 días — si no se llena, cancelar
```

Si el precio sube inmediatamente → no agregar. El 30% ya está trabajando.

### Protecciones (colocar al abrir la posición)

```
Stop Loss:       precio entrada × 0.90  (-10% desde entrada)
Trailing Stop:   activar después de 7 días — callback 20% desde el pico
                 (si el precio sube +20%, el TS se activa en ese pico)
Stop emergencia: si PnL < -30% del capital desplegado → cerrar manual
```

---

## Salidas

| # | Mecanismo | Condición | Activa desde |
|---|---|---|---|
| ① | BTC 7d reversal | BTC 7d < -5% | Día 1 |
| ② | Stop emergencia | PnL < -30% del capital LONG | Día 1 |
| ③ | Trailing Stop | Precio cae >20% desde el pico | Día 7 |

Al salir del LONG → **no hacer nada con el grid** — ya está corriendo.

---

## Resultados del backtest (ago 2022 – abr 2026)

Capital base: $882 por bot | leverage 3x

### SOLUSDT

| Variante | PnL total | Retorno | W/L |
|---|---|---|---|
| **1 entrada al precio señal** | **+$1.71K** | **+194%** | 2/1 |
| 3 entradas 3% spacing | +$1.29K | +147% | 2/1 |
| 4 entradas 3% spacing | +$1.32K | +149% | 2/1 |

### ADAUSDT

| Variante | PnL total | Retorno | W/L |
|---|---|---|---|
| **1 entrada al precio señal** | **+$2.39K** | **+271%** | 1/2 |
| 3 entradas 3% spacing | +$753 | +85% | 2/1 |
| 4 entradas 3% spacing | +$612 | +69% | 2/1 |

**¿Por qué 1 entrada gana más?**
El bull run de nov 2023 (el más importante — 90% del PnL total de ADA) subió sin dip.
Las entradas escalonadas dejaron 2/3 del capital sin deployar en la operación que más valía.

**Transiciones en 44 meses:**

| Fecha | Par | Días | Mov% | Resultado | Motivo salida |
|---|---|---|---|---|---|
| Nov 2023 | SOL | 21 | +34.5% | **+$912** | Trail -20% desde pico |
| Nov 2023 | ADA | 42 | +101% | **+$2.68K** | BTC 7d=-5.3% |
| Mar 2024 | SOL | 16 | +37.8% | **+$999** | BTC 7d=-5.1% |
| Mar 2024 | ADA | 16 | -2.8% | -$74 | BTC 7d=-5.1% |
| Oct 2024 | SOL | 1 | -7.5% | -$197 | BTC 7d=-5.4% |
| Oct 2024 | ADA | 1 | -8.3% | -$221 | BTC 7d=-5.4% |

El falso positivo de oct 2024 (pérdida el mismo día) ocurrió una vez en 44 meses.
La pérdida máxima ($221) representa el -25% del capital LONG — asumible con el 30% del bot.

---

## Números concretos (capital actual)

| Bot | Capital total | Entrada base (30%) | Extra si dip (20%) | Tope LONG (50%) |
|---|---|---|---|---|
| SOLUSDT | $1,765 | **$530** | $353 | $882 |
| ADAUSDT | $1,763 | **$529** | $353 | $882 |

El 50% restante ($882 por bot) permanece como margen del grid neutral.
No hay riesgo de liquidación del grid — el grid opera en isolated con su propio margen.

---

## Flujo operativo — cuándo y cómo ejecutar

### 1. Detectar la señal

Claude verifica al inicio de cada mes (o cuando se lo pedís):
- BTC mensual > +8% el mes anterior
- ¿Hubo ≥ 1 shift ↑ ese mes?
- BTC 7d > 0% ahora

Si todo pasa → señal activa.

### 2. Ejecutar entrada base

```
Acción: BUY MARKET (o BUY LIMIT al precio actual)
Cantidad: $530 SOL / $529 ADA
Leverage: 3x | Margin: ISOLATED
Protecciones inmediatas:
  → Stop Loss: precio × 0.90
  → Trailing Stop: activar después de 7 días, callback 20%
```

### 3. Monitorear los primeros 3 días

Si el precio baja ≥ 3% desde la entrada:
```
Acción: BUY LIMIT en el nivel de dip
Cantidad: $353 adicional (el 20%)
Tiempo máx: 3 días — si no se llena, cancelar la orden
```

Si el precio sube → no agregar, dejar correr.

### 4. Gestión continua

Revisar BTC 7d cada vez que Claude reporta el clima:
- BTC 7d < -5% → cerrar LONG manual (o el SL lo hace)
- Trailing activo después del día 7 → dejar que corra
- Sin novedades → no hacer nada

### 5. Al salir

El grid sigue corriendo. No requiere ninguna acción adicional.
Registrar el resultado en la watchlist.

---

## Señal activa actualmente (abr 2026)

```
BTC mensual abr 2026: +14.1% ✅  (> +8%)
Shifts ↑ en abr:      pendiente de confirmación al cierre del mes
BTC 7d hoy:           +1.1%  ✅  (> 0%)

Estado: señal a confirmar al cierre de abril.
Si hay ≥ 1 shift ↑ en abril → ejecutar entrada base el 1 de mayo.
```

---

## Script de backtest

```bash
# SOL
node scripts/backtesting/pilar1-long/experiments/pilar1-long-standalone-v1-2026-04.cjs --symbol=SOLUSDT --capital=882

# ADA
node scripts/backtesting/pilar1-long/experiments/pilar1-long-standalone-v1-2026-04.cjs --symbol=ADAUSDT --capital=882

# Probar variantes de entradas escalonadas
node scripts/backtesting/pilar1-long/experiments/pilar1-long-standalone-v1-2026-04.cjs --symbol=SOLUSDT --capital=882 --entries=3 --spacing=3
```
