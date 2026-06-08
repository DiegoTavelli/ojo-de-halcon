# Frontend — Pendientes

> Interfaz gráfica en `binance-front/` (Astro + React + Tailwind).
> Motor API en `http://localhost:7331`.

---

## F1 — Home renovado (2 cards)

**Estado:** ✅ completado 2026-06-07

Home limpio con dos cards:
- IC Matrix Backtesting (deshabilitado, coming soon)
- Live Operations → /matrix

---

## F2 — Página /matrix: Live Motor Operations

**Estado:** ✅ completado 2026-06-07 (layout base + symbol cards)

**Layout:**
- Sidebar izquierdo: Capital + nav
- Área principal: grilla de symbol cards

**Symbol cards** muestran por símbolo:
- Fase actual (WAITING_M1 / M1_DETECTED / TRIGGER / etc.)
- RSI 15m actual + dirección
- Lupa score si está disponible
- Último update

**Endpoints del motor consumidos:**
- `GET /ic-matrix/:symbol` — estado por símbolo
- `GET /ic-matrix/capital` — capital state (a implementar en motor)

---

## F3 — Integración con datos reales del motor (pendiente)

**Pendiente en motor:**
Exponer endpoint REST para consumo del frontend:
```
GET /ic-matrix/status         → estado de todos los símbolos activos
GET /ic-matrix/capital        → capital-state.json
GET /ic-matrix/live-ops       → operaciones activas + historial reciente
```

**Polling:** cada 5s desde el frontend. WebSockets como mejora futura.

---

## F4 — Historial de señales / live-operations en frontend

Mostrar las señales recientes del motor con su cadena de decisiones:
- Qué vio en capa 0 (S1 4h)
- Fresh Gate: bloqueó o pasó
- Si hubo M1: Lupa score breakdown
- Si se ejecutó: entrada, SL, TP, resultado si ya cerró

**Fuente de datos:** los JSONs de `scripts/motor/data/live-operations/` ya existen.
El motor necesita un endpoint que los sirva paginados.
