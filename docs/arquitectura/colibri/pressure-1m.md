# Pressure-1m — Mecanismo de salida algorítmico intra-trade

## Estado: IMPLEMENTADO (2026-05-24) — primera op real: NEAR SHORT 2026-05-29

Archivos:
- `scripts/motor/src/colibri-guard/services/pressure-1m.service.ts` — loop principal
- `scripts/motor/src/colibri-guard/services/pressure-1m.types.ts` — interfaces
- `scripts/motor/src/colibri-guard/services/pressure-1m.fetcher.ts` — fetch 1m/5m
- `scripts/motor/src/colibri-guard/services/conditions/condition-a-reversal.ts`
- `scripts/motor/src/colibri-guard/services/conditions/condition-b-no-follow.ts`
- `scripts/motor/src/colibri-guard/services/conditions/condition-c-three-crows.ts`
- `scripts/motor/src/colibri-guard/services/conditions/condition-d-slow-bleed.ts`

---

## Motivación

Los mecanismos anteriores (break_even_lock, profit_lock, danger_check) eran reactivos y fijos: esperaban que el precio llegara a una zona para actuar. El problema: en trades que se deterioran gradualmente ninguna zona se activa, y el SL se come todo el margen.

Pressure-1m monitorea el flujo de órdenes vela a vela desde el momento de apertura, sin esperar que el precio llegue a ningún umbral.

---

## Terminología clave

### CVD — Cumulative Volume Delta
```
Por cada vela 1m:
  net = (takerBuyVol - takerSellVol) / volumeTotal   → rango [-1, +1]
  CVD += net

CVD > 0: flujo neto comprador desde entry
CVD < 0: flujo neto vendedor desde entry
```
En un SHORT ideal el CVD debería acumularse negativo (sellers dominan). Un CVD positivo creciente señala que los compradores están tomando control.

**Absorción vs reversal:** CVD adverso sin movimiento de precio = absorción (los sellers están comiendo órdenes compradoras pero el precio aguanta). No salir en absorción — puede resolverse a favor. La Condición A exige precio adverso para filtrar este caso.

### CLV — Close Location Value
```
CLV = (close - low) / (high - low) × 2 - 1   → rango [-1, +1]

CLV = +1 → cerró en el máximo (buyers tomaron todo)
CLV = -1 → cerró en el mínimo (sellers tomaron todo)
CLV = 0  → cerró en el medio
```
Mide el sesgo de la vela individual — en qué dirección cerró respecto a su propio rango.

### NTI — Net Taker Imbalance
El `net` por vela individual (no acumulado). Misma fórmula que CVD pero sin sumar — mide el desequilibrio de *esta* vela puntual. Lo usan las condiciones B y D para detectar consistencia adversa.

### vsBase — Ratio de volumen
```
vsBase = vol_vela / baseline_1m_promedio

vsBase = 4.88 → esa vela tuvo 4.88× el volumen normal
vsBase = 0.3  → vela quieta, sin interés
```
Dos baselines:
- `baseline` = promedio de 20 velas 1m al abrir el trade
- `baseline5m` = promedio de 10 velas 5m al abrir el trade (para condición A)

---

## Arquitectura — 4 condiciones modulares

El loop corre cada minuto. Evalúa las 4 condiciones independientemente. Si la suma de scores supera `exit_score_threshold` (default=5), cierra la posición.

### Condición A — Reversal estructural (usa velas 5m + CVD)

**Dispara cuando:**
1. Última vela 5m cerrada es adversa con cuerpo > 40% del rango Y vol > 1.5× baseline5m
2. CVD acumulado < threshold (default -0.8) — flujo neto adverso
3. Precio se alejó > 0.1% del mejor punto favorable desde entry

**Por qué el punto 3:** divergencia CVD/precio sin movimiento = absorción → no salir. Solo salir si el precio ya se movió adversamente (reversal real, no absorción).

**Interacción 1m/5m:** los 5m dan contexto estructural (vela con cuerpo y volumen). Las condiciones B/C/D son 100% 1m.

**Fundamento:** CVD sin movimiento de precio = absorción. La literatura VSA/Wyckoff confirma que distribución sin precio cayendo = acumulación latente, no reversal.

### Condición B — No follow-through (tiempo sin progreso)

**Dispara cuando:**
1. Llevamos ≥ N minutos desde la entrada (default=15)
2. El mejor precio alcanzado (peakFavorablePrice) está a < M% de la entry (default=0.20%)
3. NTI promedio de las últimas velas es neutral o adverso

**Lógica:** si a los 15 minutos el precio no fue nunca >0.2% a favor, el setup no está funcionando. Salir antes de que el deterioro continúe.

### Condición C — Three crows (presión sostenida con convicción)

**Dispara cuando N velas consecutivas TODAS cumplen:**
1. Vol > 1.5× baseline (hay interés real detrás)
2. CLV adverso: SHORT CLV > +0.3 (bull dominó la vela), LONG CLV < -0.3
3. Precio se movió adversamente en esa vela

**Lógica:** no es ruido — son N velas seguidas con volumen real y estructura adversa consistente.

### Condición D — Slow bleed (deterioro silencioso)

**Dispara cuando:**
1. CVD < -0.8 (flujo neto adverso acumulado)
2. 4 de las últimas 5 velas tienen NTI adverso (consistencia del deterioro)
3. El precio está bajando gradualmente
4. Sin velas de volumen favorable que contrarresten

**Lógica:** ninguna vela grande alarma, pero el flujo se filtra en contra candle a candle. El "sangrado lento" antes del SL.

---

## Parámetros configurables (colibri-params.json)

```json
"pressure_1m": {
  "exit_score_threshold": 5,       // suma de scores para salir
  "loss_zone_pct": 0.3,            // % de pérdida para activar (legacy — actualmente inactivo con 999)
  "cvd_adverse_threshold": -0.8,   // CVD mínimo para condiciones A y D
  "no_progress_minutes": 15,       // minutos sin progreso para condición B
  "no_progress_min_move_pct": 0.2, // % mínimo de movimiento favorable para no activar B
  "use_5m_filter": true,           // activar condición A (5m candle gate)
  "consecutive_exit_candles": 3    // N velas para condición C
}
```

Los mecanismos de salida anteriores (break_even_lock, profit_lock, danger_check) están desactivados con `trigger_pct: 999` mientras se valida pressure-1m.

---

## Logs en producción

```
[SUIUSDT] Pressure1m iniciado — baseline1m=XXX baseline5m=XXX mode=ACTIVE
{"t":0,"dir":"bear","net":-0.28,"vol":248732,"vsBase":3.55,"body":0.83,"clv":-0.83,"price":2.50,"exitScore":0,"cvdRunning":-1.36,"wouldExit":false}
{"type":"CLOSE","outcome":"UNKNOWN","candles":80,"durationMin":79,"cvdFinal":-1.2}

ALERT:COLIBRI:PRESSURE_EXIT sym=SUIUSDT condA-reversal: 5m bear body=0.52 vol5m=2.3x cvd=-1.1 priceDelta=-0.15%
```

---

## Validación inicial — NEAR SHORT 2026-05-29

Trade: COL-20260529-NEARUSDT-SHORT-7913
- Duración: 79 minutos | Resultado: TP hit natural ($36.41 neto)
- `wouldExit: false` en todas las 80 velas — pressure correctamente no intervino
- Momento más tenso: t=24 (4.88× vol, CVD subió a +2.591) → exitScore=3.85 vs threshold=5
- El sistema no salió porque CVD era positivo (+2.7) cuando el precio subió → no activó condición A (requiere CVD adverso negativo)
- Sellers tomaron control en t=31-32 (5.15× y 6.48× vol) → precio bajó hasta TP
- cvdFinal: -1.2 (flujo neto vendedor confirmado en toda la operación)

**Pendiente:** validar en un trade perdedor donde las condiciones deban disparar.

---

## Condición E — pendiente de implementación

Cuando el trade está EN GANANCIA y el 1m/5m muestra reversal → TP anticipado antes de perder el profit acumulado.

Requiere: tracking de PnL en tiempo real dentro del loop + umbral de profit mínimo para activar.
