# Configuración Óptima de Grid — Investigación Pilar 1

> Simulación basada en datos reales de Binance Futures (klines 4h, últimos 90 días).
> Objetivo: determinar si ampliar el rango o aumentar la cantidad de grids mejora el rendimiento.
> Capital base: $1,500 | Leverage: 3x | Pares: SOLUSDT y ADAUSDT
> Generado: abril 2026

---

## Pregunta investigada

¿Conviene ampliar el rango del grid (40% → 60-70%) o aumentar la densidad de grids (60 → 100)
en momentos de mayor volatilidad para capturar más ganancia o proteger la posición?

---

## Resultados — Simulación 90 días

Los resultados son prácticamente idénticos para SOL y ADA:

| Configuración | Spacing | $/trade | Ciclos 90d | Ganancia 90d | ROI anual |
|---|---|---|---|---|---|
| **Actual 40% / 60 grids** ⭐ | 0.68% | $0.41 | 1,645 | **$669** | **181%** |
| Amplio 60% / 60 grids | 1.04% | $0.54 | 1,135 | $618 | 167% |
| Amplio 70% / 60 grids | 1.23% | $0.60 | 959 | $573 | 155% |
| Denso 40% / 100 grids | 0.41% | $0.15 | 2,759 | $404 | 109% |
| Híbrido 60% / 100 grids | 0.62% | $0.20 | 1,872 | $366 | 99% |

### Rangos de precio resultantes (referencia SOL @ $85)

| Configuración | Rango mínimo | Rango máximo |
|---|---|---|
| 40% / 60 grids | $68.00 | $102.00 |
| 60% / 60 grids | $59.50 | $110.50 |
| 70% / 60 grids | $55.25 | $114.75 |

---

## Conclusiones

### 1. Más grids = peor rendimiento
100 grids con el mismo rango rinde casi la mitad que 60 grids.
La ganancia por trade cae tanto ($0.41 → $0.15) que no compensan los ciclos extra.
**Conclusión: nunca superar 60-70 grids en este setup.**

### 2. Rango amplio = menos ciclos, no compensa
60% de rango gana $0.13 más por trade pero ejecuta 510 ciclos menos.
El resultado neto es inferior ($618 vs $669). A 70% es aún peor.
**Conclusión: ampliar el rango reduce el rendimiento en mercados laterales.**

### 3. La configuración actual es matemáticamente óptima
40% de rango con 60 grids es la mejor combinación en los últimos 90 días reales.
No por poco — el híbrido de 100 grids rinde casi la mitad.

---

## ¿Cuándo tiene sentido el rango amplio?

**Solo como gestión de riesgo reactiva**, no como estrategia proactiva:

```
Ejemplo: SOL baja a $62 y el rango mínimo actual es $68
→ Ampliar a 60% baja el mínimo a $59.50 → el bot sobrevive sin cerrar

Este es un caso de emergencia, no una configuración base.
```

La estrategia correcta es monitorear el precio y **cerrar el bot antes de que salga del rango**,
usando las señales de ciclo BTC documentadas en `ciclos-btc.md`.

---

## Veredicto final

**Mantener siempre: 40% de rango / 60 grids / 3x leverage.**

Si se quiere más exposición o capturar alta volatilidad, la alternativa correcta es:
- Abrir un **segundo bot en un par diferente** (ej. AVAX) con el mismo setup
- No modificar los parámetros de SOL/ADA

---

## Próxima investigación sugerida

- Comparar rendimiento con leverage 5x vs 3x en el mismo rango
- Analizar AVAX con rango 40-50% como candidato a Pilar 1C
- Evaluar si el spacing óptimo varía según la volatilidad histórica del par (ATR%)
