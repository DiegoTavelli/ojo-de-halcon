# IC Matrix — Arquitectura Multi-Capa

> Sistema de señales direccionales basado en Information Coefficient (IC) aplicado
> en capas desde 4h hasta 15m. Cada capa filtra, valida o provee timing de entrada.

---

## Estado del sistema

| Capa | TF | Función | Estado |
|---|---|---|---|
| **Capa 0** | 4h | Dirección + calidad de señal | ✅ SELLADA con datos |
| **Capa 1** | 1h | Validación continua de tesis | ✅ SELLADA con datos (OPUSDT) — pendiente multi-símbolo |
| **Capa 2** | 15m | Mecanismo de entrada (M1 agresivo / M2 confirmado) | 🔄 EN VALIDACIÓN |
| **Capa 3 — "La Lupa"** | 15m | Calidad del pico: RSI height + Cardwell persistence | 🔬 EN INVESTIGACIÓN |

---

## Principio arquitectónico

```
El IC Matrix en 4h define una "ventana de oportunidad SHORT".
Dentro de esa ventana, cada capa inferior valida que la tesis sigue activa
y encuentra el momento preciso de entrada.

Las capas no son filtros independientes — son el mismo framework IC
aplicado en timeframes descendentes.
```

### Framework base: Elder Triple Screen (1993) con IC

| Screen | TF | Lógica original Elder | Implementación IC Matrix |
|---|---|---|---|
| Screen 1 | 4h | Tendencia semanal define dirección | IC=-0.60, ICIR=4.36 → BEAR+NEUTRAL |
| Screen 2 | 1h | Oscilador en pullback contra tendencia | S1_1h=BULL dentro de 4h BEAR → rally a shortear |
| Screen 3 | 15m | Entrada en tick mínimo | M1/M2 failure swing en peak del rally |

**Insight clave (validado con datos):** en 4h BEAR, el mejor momento para SHORT NO es
cuando el 1h también está bajando — eso ya ocurrió. El óptimo es cuando el 1h hace un
rally (S1_1h=BULL), que es el pullback que Elder describe como la ventana de entrada.

---

## Archivos de esta sección

| Archivo | Contenido |
|---|---|
| [capa-0.md](capa-0.md) | IC 4h: señal base, validación estadística, sellos |
| [capa-1.md](capa-1.md) | S1_1h: validación de tesis en 1h, stale signal, WR por estado |
| [capa-2.md](capa-2.md) | M1/M2: failure swing 15m, mecanismo de detección del pico |
| [capa-3-lupa.md](capa-3-lupa.md) | La Lupa: RSI height, Cardwell range shift, H1/H2/H3 hipótesis |
| [caso-20260604.md](caso-20260604.md) | Post-mortem completo: -$97.71, diagnóstico, simulación filtros |

---

## Regla de desarrollo

```
Nuevo mecanismo → backtest con IC/ICIR → evidencia empírica → implementar → documentar
```

Cada capa tiene su número de IC y ICIR medido. Si un mecanismo no tiene IC calculado,
no está validado para producción.
