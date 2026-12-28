# IC Matrix — Arquitectura Multi-Capa

> Sistema de señales direccionales basado en Information Coefficient (IC) aplicado
> en capas desde 4h hasta 15m. Cada capa filtra, valida o provee timing de entrada.

---

## Estado del sistema — producción vs validado

| Capa | TF | Función | Estado backtest | Estado producción |
|---|---|---|---|---|
| **Capa 0** | 4h | Dirección macro + calidad de señal | ✅ SELLADA 24 símbolos | ✅ Implementada (S1_4h, vela cerrada) |
| **~~Fresh Gate~~** | ~~1h~~ | ~~Detector de transición 4h (2+ velas 1h alineadas)~~ | ~~✅ VALIDADA~~ | ❌ **REMOVIDO 2026-06-22** — sin edge real (ver abajo) |
| **Capa 1** | 1h | Contexto de tesis en 1h (S1_1h) | ✅ SELLADA OPUSDT | ✅ Implementada — informativa, no bloqueante |
| **~~H3 veto~~** | ~~1h~~ | ~~Bloqueo última hora ventana 4h~~ | ~~✅ SELLADO~~ | ❌ **REMOVIDO** — WR igual o mejor en H3 con Lupa v3 |
| **Capa 2** | 15m | Detección pico M1 (RSI≥60, declining) | ✅ VALIDADA — WR=85%+ | ✅ Implementada (FailureSwingEntryService) |
| **Capa 3 — La Lupa** | 15m | Calidad del pico: RSI height + Cardwell + score | ✅ VALIDADA — Score 4-8 → WR=87-94% | ✅ Implementada (IcMatrixLupaService) |
| **ATR SL/TP** | 15m | SL/TP dinámico basado en ATR 4h × 0.20 | ✅ CALIBRADO | ✅ Implementado (FailureSwingEntryService) |
| **SL Dinámico** | — | Trailing lock T70→L60: garantiza 60% del TP al viajar 70% | ✅ N=7,802 +0.061R/trade | ✅ Implementado (IcMatrixGuardService) |
| **Score sizing** | — | Capital $25/$38/$50 según score Lupa | ✅ DEFINIDO | ✅ Implementado (via capitalRatio en Lupa) |
| **Capa 4 — Trigger** | 1m | Precisión de entrada: timing exacto dentro de M1 | 🔲 Pendiente de backtest | 🔲 Pendiente de implementación |

**Estado actual:** capas 0→3 + SL Dinámico implementados en producción. El flujo es señal o pre-señal — sin vetos intermedios. Failure Swing + Lupa score discriminan la calidad sin necesitar H3 ni FG.

→ Diseño completo de Capa 4: [capa-4-trigger.md](capa-4-trigger.md)

---

## Principio arquitectónico

```
4h cierra con S1=BEAR                    → Capa 0 activa: ventana SHORT abierta
  + RSI 15m llega a ≥60 y declina       → M1 detectado: pico de rally
    + Score ≥4                           → Lupa: calidad de pico suficiente
      + Score 1m ≥7                      → Trigger: microestructura confirma timing (pendiente)
        → ENTRAR SHORT con ATR SL/TP simétrico 1:1
          → IcMatrixGuard activo: si precio viaja 70% → SL se mueve al 60% del dist

Data flows DOWN:  Capa 0 aprueba → Capa 1 aprueba → Capa 2 detecta → Capa 3 califica → Capa 4 afina
Invalidation DOWN: S1_FLIP → EntryExecutorService → stopTracking() en Capa 2+4 simultáneamente
Ejecución: siempre a través de IcMatrixExecutorService (nunca desde Capa 4 directamente)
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

### Modelo productivo actual — sin H3, sin FG, con SL dinámico T70→L60

| Métrica | Valor |
|---|---|
| WR | 85.3% |
| E(R) | 0.706R por trade |
| E(R) neta (−comisión ~0.04R) | ~0.67R |
| N validación (4 sym, 2024-06→2026-06) | 7,802 |
| Ganancia del lock vs sin lock | +0.061R/trade |

> **H3 y FG removidos 2026-06-22.** Failure Swing + Lupa score discriminan sin necesitarlos.
> El framework de backtest refleja esta config desde la misma fecha.

---

## Archivos de esta sección

| Archivo | Contenido |
|---|---|
| [capa-0.md](capa-0.md) | IC 4h: señal base, LPSY descartado, sello |
| [capa-1.md](capa-1.md) | S1_1h: Elder confirmado, stale signal, H3 veto |
| [capa-2.md](capa-2.md) | M1/M2: failure swing 15m, mecanismo de detección |
| [capa-3-lupa.md](capa-3-lupa.md) | La Lupa: RSI height, Cardwell, score compuesto |
| [capa-4-trigger.md](capa-4-trigger.md) | **Trigger 1m: motor de precisión de entrada (Capa 4)** |
| [fresh-gate.md](fresh-gate.md) | Fresh Gate: histórico — removido 2026-06-22 (sin edge real) |
| [sl-dinamico-lock.md](sl-dinamico-lock.md) | SL Dinámico T70→L60: trailing lock post-entrada |
| [arquitectura-servicios.md](arquitectura-servicios.md) | Diagrama de servicios, flujos de datos, estados |
| [hallazgos-backtest-2026-06.md](hallazgos-backtest-2026-06.md) | Biblioteca completa: tests, datos, decisiones |
| [caso-20260604.md](caso-20260604.md) | Post-mortem: -$97.71, diagnóstico, simulación filtros |

---

## Regla de desarrollo

```
Nuevo mecanismo → backtest con IC/WR → evidencia empírica → implementar → documentar
```

Ningún cambio en producción sin respaldo de backtest. Si un mecanismo no tiene WR
medido con SL/TP real, no entra al motor.
