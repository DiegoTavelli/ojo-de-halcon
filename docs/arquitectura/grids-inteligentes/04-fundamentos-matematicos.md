# Fundamentos Matemáticos del Grid
## Fuente: arXiv 2506.11921 (Junio 2025) + análisis propio

---

## La verdad incómoda: expectativa cero

Un grid estático simétrico bajo random walk tiene **EV exactamente cero** antes de comisiones.

### Demostración formal (arXiv 2506.11921)

```
Estado del autómata finito: posición del precio en la grilla
E_m = valor esperado cuando precio está m pasos del centro

E_i = 2E_{i-1} - E_{i-2} - 2
Condición de borde: E_{n/2} = 0

Solución: E_i = (n/2 - i) × (n/2 + i) = (n²/4) - i²
E_0 = n²/4
```

Cuando el precio se desvía `m` pasos del centro, el EV deteriora **cuadráticamente**:
```
EV(m) = n²/4 - m²
```

A la mitad del rango (m = n/4), el EV ya cayó 75%.

### Consecuencia directa

**El grid no genera alpha. El filtro de régimen genera el alpha.**

El grid es un mecanismo de extracción de profit que funciona si y solo si el precio oscila dentro del rango. La pregunta real no es "¿cómo optimizo el grid?" sino "¿cuándo tengo alta probabilidad de que el precio oscile en lugar de tendenciar?"

---

## Kelly aplicado a grids

### Sin filtro de régimen

```
win_rate histórico en grid round trips: ~80%
profit promedio por round trip: 0.8%
pérdida cuando precio rompe rango: ~4% del capital
```

```
b = reward/risk = 0.8% / 4.0% = 0.20
f* = (b × p - q) / b = (0.20 × 0.80 - 0.20) / 0.20 = 0%
```

**Kelly dice: no juegues.** El grid sin control de riesgo es Kelly-negativo.

### Con exit de régimen (pérdida máxima 1.5%)

```
b = 0.8% / 1.5% = 0.533
f* = (0.533 × 0.80 - 0.20) / 0.533 = 42%
```

Aplicando 25–50% del Kelly completo: **10–21% del capital por grid**.

**Conclusión:** el exit de régimen no es una mejora opcional. Es lo que convierte el grid en Kelly-positivo.

---

## Profit por grid: fórmulas

### Grid aritmético (espaciado fijo en $)
```
Profit_por_nivel = quantity × spacing_absoluto
Profit_total = profit_por_nivel × niveles_completados - comisiones
```

### Grid geométrico (espaciado fijo en %)
```
Profit_por_nivel = quantity × precio_entrada × spacing_pct
```

El geométrico es superior en rangos amplios: el profit como % del precio de entrada es constante en cualquier nivel. A $50 o a $200, siempre captura el mismo porcentaje.

### Ejemplo concreto (aritmético, SOL)
```
Capital: $5,000 | Leverage: 3x | SOL precio: $150
Rango: $130–$170 (27% ancho) | 20 niveles | spacing: $2
Quantity por nivel: $5,000 × 3 / $150 / 20 = 0.5 SOL por nivel
Profit por round trip: 0.5 × $2 = $1.00
Profit en % de capital por round trip: $1 / $5,000 = 0.02%

Para generar $100/mes con 3 oscilaciones/día:
$100 / ($1 × 3 × 30) = 1.11 → necesitamos mínimo 2 grids SOL
```

---

## Dynamic Grid Trading (DGT) — el upgrade clave

Del paper: cuando precio rompe el límite superior → recuperar capital y redeployar grid en nuevo centro (capturas el upside). Cuando precio rompe el límite inferior → stop-loss, cerrar todo.

**Asimetría deliberada:**
- Upside break: grid sigue (rebusca niveles más arriba)
- Downside break: grid se detiene (corta la pérdida)

**Resultado backtest BTC/ETH 2021–2024:**

| Estrategia | IRR anualizado | Max Drawdown |
|---|---|---|
| Grid estático tradicional | ~0% esperado | ~80% (sigue al mercado) |
| DGT (con recycling) | 60–70% | ~50% |
| Buy and Hold BTC | Variable por ciclo | ~80% en 2022 |

---

## El caso SOL de Diego — qué hubiera pasado con DGT

```
Situación: grid SOL con +$30 ganados, luego el mercado cayó → -$80 final
```

Con DGT aplicado:
- Grid genera +$30 en oscilaciones dentro del rango ✓
- Precio rompe límite inferior del grid
- **DGT trigger: cerrar todo inmediatamente**
- Pérdida máxima: el precio en el momento de la ruptura, no el fondo del mercado
- Estimado: -$5 a -$15 dependiendo de cuánto abajo estaba el límite → resultado total: +$15 a +$25 en lugar de -$50

**Esta es la diferencia entre tener control y no tenerlo.**
