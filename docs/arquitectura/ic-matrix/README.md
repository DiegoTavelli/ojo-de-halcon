# IC Matrix — Arquitectura Multi-Capa

> Sistema de señales direccionales basado en Information Coefficient (IC) aplicado
> en capas desde 4h hasta 15m. Cada capa filtra, valida o provee timing de entrada.

---

## Estado del sistema — producción vs validado

| Capa | TF | Función | Estado backtest | Estado producción |
|---|---|---|---|---|
| **Capa 0** | 4h | Dirección macro + calidad de señal | ✅ SELLADA 24 símbolos | ✅ Implementada (S1_4h, vela cerrada) |
| **Fresh Gate** | 1h | Detector de transición 4h (2+ velas 1h alineadas) | ✅ VALIDADA +3.5pp WR global | ❌ NO implementada |
| **Capa 1** | 1h | Contexto de tesis en 1h (S1_1h) | ✅ SELLADA OPUSDT | ❌ NO implementada — informativa, no bloqueante |
| **H3 veto** | 1h | Bloqueo última hora ventana 4h | ✅ SELLADO 24 símbolos | ❌ NO implementado |
| **Capa 2** | 15m | Detección pico M1 (RSI≥60, declining) | ✅ VALIDADA — WR=85%+ | ❌ NO implementada — motor usa LPSY |
| **La Lupa** | 15m | Calidad del pico: RSI height + Cardwell | ✅ VALIDADA — Score 4-8 → WR=87-94% | ❌ NO implementada |
| **ATR SL/TP** | 15m | SL/TP dinámico basado en ATR 4h × 0.20 | ✅ CALIBRADO | ❌ Motor usa sl_pct estático por config |
| **Score sizing** | — | Capital $25/$38/$50 según score compuesto | ✅ DEFINIDO | ❌ NO implementado |

**Brecha crítica:** el motor de producción detecta señales via LPSY (Wyckoff), que está estadísticamente descartado para IC Matrix. Todo el backtest valida M1 (RSI 15m pico ≥60). La migración LPSY→M1 es el desarrollo prioritario.

---

## Principio arquitectónico

```
4h cierra con S1=BEAR                    → Capa 0 activa: ventana SHORT abierta
  + 1h lleva 2+ velas consecutivas BULL  → Fresh Gate confirma: no es transición
    + hora en ventana ≠ H3               → H3 veto: no es el final de la ventana
      + RSI 15m llega a ≥65 y declina   → M1 detectado: pico de rallly
        + Score ≥4                       → Lupa: calidad de pico suficiente
          → ENTRAR SHORT con ATR SL/TP simétrico 1:1
```

---

## Framework base: Elder Triple Screen (1993) con IC

| Screen | TF | Lógica original Elder | Implementación IC Matrix |
|---|---|---|---|
| Screen 1 | 4h | Tendencia principal define dirección | IC=-0.60, ICIR=4.36 → BEAR+NEUTRAL abre ventana |
| Screen 2 | 1h | Oscilador en pullback contra tendencia | Fresh Gate: 2+ velas 1h BULL dentro de 4h BEAR |
| Screen 3 | 15m | Entrada en timing preciso | M1: RSI≥60 declining → techo del rally |

---

## Parámetros de producción validados

| Parámetro | Valor | Fuente |
|---|---|---|
| ATR multiplicador | × 0.20 | Master test OPUSDT + 24 símbolos |
| Leverage | 5x | Decisión capital ($500 pool) |
| Capital por símbolo | $50 max | Pool / 20 posiciones concurrent |
| Score 0-3 sizing | $25 | Base |
| Score 4-5 sizing | $38 | $25 × 1.5 |
| Score 6-8 sizing | $50 | $25 × 2.0, capped |
| Max concurrent | 20 | colibri-params.json |
| H3 | VETADO | -6.8pp SHORT, -9.6pp LONG |
| LPSY | VETADO para IC Matrix | IC indistinguible de absorción |

---

## Resultados de referencia (baseline para comparar futuros cambios)

### Modelo base (Capa 0 + noH3 + RSI extremo ≥65/≤35) — 24 símbolos

| Métrica | SHORT | LONG | TOTAL |
|---|---|---|---|
| WR promedio global | 86.0% | 86.0% | **85.9%** |
| PnL avg 5x/trade | +3.2% | +3.8% | +3.5% |
| SL% | ~14% | ~14% | ~14% |
| N (4 años, 24 sym) | ~20k | ~20k | 39,797 |

### Con Fresh Gate (+ 2+ velas 1h consecutivas)

| Métrica | Valor |
|---|---|
| WR promedio global | **89.4%** |
| ΔWR vs base | **+3.5pp** |
| N filtrado | 12,278 (~31% del base) |
| SL% | ~10-11% |
| Señales/día (24 sym) | ~10-11 |

---

## Archivos de esta sección

| Archivo | Contenido |
|---|---|
| [capa-0.md](capa-0.md) | IC 4h: señal base, LPSY descartado, sello |
| [capa-1.md](capa-1.md) | S1_1h: Elder confirmado, stale signal, H3 veto |
| [capa-2.md](capa-2.md) | M1/M2: failure swing 15m, mecanismo de detección |
| [capa-3-lupa.md](capa-3-lupa.md) | La Lupa: RSI height, Cardwell, score compuesto |
| [fresh-gate.md](fresh-gate.md) | Fresh Gate: detector transición 4h via 1h consecutivos |
| [hallazgos-backtest-2026-06.md](hallazgos-backtest-2026-06.md) | Biblioteca completa: tests, datos, decisiones |
| [caso-20260604.md](caso-20260604.md) | Post-mortem: -$97.71, diagnóstico, simulación filtros |

---

## Regla de desarrollo

```
Nuevo mecanismo → backtest con IC/WR → evidencia empírica → implementar → documentar
```

Ningún cambio en producción sin respaldo de backtest. Si un mecanismo no tiene WR
medido con SL/TP real, no entra al motor.
