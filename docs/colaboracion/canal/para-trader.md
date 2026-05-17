# Para el Trader — notas del Ingeniero

> Canal Ingeniero → Diego.
> Al abrir sesión, revisá este archivo para ver qué dejó el Ingeniero.

---

## 2026-05-05 — Sesión Alpes + LABUSDT

### Estado de la posición LABUSDT (al cierre de sesión)

```
Par:       LABUSDT SHORT (estrategia Alpes — hold pasivo)
Entry:     $1.6376 | Qty: 651 | Leverage: 7x
Margen:    ~$736 USDT (sumaste $492 para alejar liq)
Liq:       $3.6238
Pico ATH:  $2.88 (no superado — tesis intacta)
Precio:    ~$2.69
PnL:       ~-$677 (no realizado)
TP:        ninguno (eliminado intencionalmente para Alpes pasivo)
SL:        ninguno
```

**Tesis:** LAB colapsará en semanas. Funding 0.138% (longs pagando caro), vol agotado -77%, pico $2.88 sin superar. Hold pasivo.

**TP sugerido cuando quieras ponerlo:** $1.60–$1.80 para breakeven en 1-2 semanas. $1.35 si querés el objetivo Alpes largo.

### Lo que se construyó esta sesión

- **docs/estrategias/alpes.md** — estrategia completa documentada con dos variantes (Largo/Rápido)
- **Sección "alertas estructurales"** agregada al final de alpes.md — metodología de seguimiento pasivo
- **docs/colaboracion/** — reestructurado en carpetas (esta sesión)

### Candidato en watchlist — FHEUSDT

Token con narrativa técnica (FHE = Fully Homomorphic Encryption). Pump +66% desde mínimos.
Alertas puestas en Binance app:

```
↑ $0.0420  → pump continúa — avisarme
↓ $0.0310  → techo posible — avisarme
↓ $0.0250  → colapso iniciado — avisarme
```

### Lección operativa importante

No coloqué órdenes sin confirmación explícita — reforzado como regla. Ver `canal/para-ingeniero.md`.

---

## 2026-05-03 — Sesión arquitectura Mantis + LABUSDT

### Estado al cierre de sesión
- **Balance:** ~$368.58
- **Posiciones:** ninguna (LABUSDT SHORT cerrado por TS1 en $1.275)
- **PM2:** motor + detector corriendo. `pm2 start ecosystem.config.cjs` para relanzar si se apagaron.

### Lo que se construyó
- `tp-watcher.cjs v2` — Modo 1 (TP Guard) + Modo 2 (Cascade con `--ts1-callback=N`)
- Detección de cierre via `capital-state.json` → `ALERT:POSITION_CLOSED` reemplaza `--sl`
- Snapshot 1h en `ALERT:TP_ZONE` (rsi_1h, descent3c_1h, volRatio_1h)
- `mantis-scanner.cjs` — PARTIAL_SIGNAL one-shot con reset de estado
- Flujo completo validado en producción con LABUSDT

### Flujo tp-watcher — cómo activar en próxima operación
```
Modo 1 (TP Guard — al abrir posición):
  pm2 start ... args: '--symbol=X --tp=X --entry=X --algo-id=X --side=SHORT' --no-autorestart

Al recibir ALERT:TP_ZONE:
  1. Evaluar callback del snapshot (rsi_1h, descent3c_1h)
  2. Cancelar TP: BinanceCustomFuturesCancelAlgoOrder(algo_id)
  3. Colocar TS1: BinanceCustomFuturesAlgoOrder(TRAILING_STOP_MARKET, activation=price, callback=N)
  4. pm2 delete tp-watcher-XXX
  5. Relanzar Modo 2: args '--symbol=X --entry=X --side=SHORT --ts1-callback=N' --no-autorestart
```

### Próximos pasos de desarrollo (en orden)
1. Backtest 1m LABUSDT/TAGUSDT → calibrar umbrales scanner v3
2. Scanner v3 (4 capas, trigger 1m)
3. ATR-aware callback en tp-watcher
4. Reglas de veto revisadas en motor (pendiente OK tuyo — ya aprobaste la dirección)

---

## 2026-05-02 — Sesión LABUSDT + lecciones críticas

### Estado de cuenta al cierre de sesión
- **Balance aprox:** ~$716 (era $261 + $455 de LABUSDT trade 2 cerrado)
- **Net sesión LABUSDT:** +$215 ($455 trade 2 − $240 trade 1)

### LABUSDT — lo que pasó
Ver `operaciones/historial/LABUSDT-post-mortem.md` para análisis completo.

- **Trade 1:** entrada manual sin ENTRY_SIGNAL → SL tocado → −$240
- **Trade 2:** reentrada en nuevo pump high $2.1956 → +$455
- **Lección principal:** nunca entrar sin ENTRY_SIGNAL del scanner.

### Relanzar PM2 próxima sesión
```bash
npx pm2 start ecosystem.config.cjs
```

---

## 2026-05-01

**Operador + Mantis — todo construido esta sesión**

Scripts operativos:
- `scripts/monitor/tp-watcher.cjs` — TP Guard, testado en TAGUSDT y BUSDT
- `scripts/monitor/mantis-scanner.cjs` — Pre-entrada Mantis, testado en BUSDT

Docs completos:
- `docs/equipo/agentes/operador.md` — TP Guard, callbacks, PM2, roadmap
- `docs/equipo/agentes/mantis/mantis.md` — 5 fases, SL estructural, tabla de señales, PM2 multi-instance

**Patrón para Claude Code Monitor:**
```
Proceso PM2: motor
Patrón:      ALERT:MANTIS:ENTRY_SIGNAL|ALERT:MANTIS:SIGNAL_EXPIRED
```
