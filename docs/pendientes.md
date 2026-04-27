# Pendientes del Sistema — Pilar 1

> Archivo de trabajo. Actualizar cuando se completa o agrega algo.
> Última actualización: abril 2026

---

## Completado en esta sesión ✅ (abril 2026 — sesión 2)
- [x] Mitigación falso positivo evaluada — delay descartado, exit SHORT por símbolo validado
- [x] SOL: exit SHORT +4% (V3b) → $29.0M vs $24.9M V1 (+$4M, +16%)
- [x] ADA: exit SHORT +3% (V3a) → $4.97M vs $3.32M V1 (+$1.65M, +50%) + LONG descartado
- [x] ETH evaluado como candidato LONG → descartado (1.22x neutral)
- [x] AVAX evaluado integrado → descartado (LONG depende de outlier Nov 2023)
- [x] Docs actualizados: SOLUSDT.md, ADAUSDT.md, ETHUSDT.md (nuevo), AVAXUSDT.md (nuevo)

## Completado en sesión anterior ✅ (abril 2026 — sesión 1)
- [x] `posicion-ciclo-actual.md` reescrito — dip ya ocurrió, fase recuperación, señal LONG anticipada Q2-Q3 2026
- [x] CLAUDE.md actualizado — clima ahora incluye BTC mensual acumulado + RSI semanal/mensual

---

## En curso / próxima sesión

### 1. Consolidar Integrado V2 final — ALTA
> Pendiente: decidir si ADA participa en LONG (→ $4.969M) o se queda NEUTRAL durante bull runs (→ $2.731M).
> Ver resumen en memory/project_pendientes_proxima_sesion.md
Incorporar los parámetros SHORT por símbolo validados en el script consolidado:
- SOL: `BTC_7D_EXIT_SHORT = 0.04` (+4%) | mantener LONG
- ADA: `BTC_7D_EXIT_SHORT = 0.03` (+3%) | eliminar LONG

**Resultados esperados:**
- SOL: ~$29M (vs $24.9M V1, +16%)
- ADA: ~$4.97M (vs $3.32M V1, +50%)
- Combinado: ~$33.97M vs $28.27M (+$5.7M, +20%)

Script base: `scripts/backtesting/pilar1-integrado/consolidated/pilar1-integrado-v1-2026-04.cjs`
Referencia: `scripts/backtesting/pilar1-integrado/experiments/pilar1-integrado-v3-filtros-short-2026-04.cjs`

---

### 2. Pilar 1 Direccional — escalonamiento de entradas — MEDIA
Cuando se detecta señal LONG o SHORT en Pilar 1, definir protocolo de entradas múltiples:
- ¿Cuántos tramos? ¿Con qué % del capital cada uno?
- ¿Qué confirmación adicional requiere cada tramo siguiente?
- ¿Cómo afecta al backtest el escalonamiento vs entrada única?
Motivación: después de meses de compounding, todo el capital acumulado entra en una sola transición. El escalonamiento reduce el riesgo de concentración.

---

### 3. Pilar 2 — Grid bajista intradiario ("pelea en la caída") — MEDIA
Nueva modalidad para Pilar 2: grid configurado con precio actual cerca del techo del rango,
para capturar oscilaciones en activos que quieren bajar pero tienen resistencia compradora.
Duración estimada: horas a ~2 días. Capital reducido, mayor apalancamiento que Pilar 1.

**Criterios de entrada (pelea viable):**
- Funding muy positivo (longs atrapados que siguen comprando cada dip)
- Velas con mechas largas en ambas direcciones (rechazo en soportes)
- Volumen alto pero no unidireccional
- RSI oscilando 35–65 (no momentum puro)
- Orderbook con profundidad razonable en bids

**Señales de veto (caída libre — no operar):**
- Funding negativo o virando negativo → nadie defiende
- Velas grandes sin mechas → momentum unidireccional
- RSI < 25 sostenido → capitulación
- Catalizador de noticias (rug, hack, regulación)

Explorar: parámetros del grid (rango %, cantidad de niveles), capital por operación,
cómo integrarlo al flujo de búsqueda de oportunidades Pilar 2.

---

### 4. Pilar 1 — Monitoreo de velocidad de caída como protección adicional — MEDIA
En vez de un stop por PnL (que dispara en fluctuaciones normales del grid), la protección extra
que tiene sentido es monitorear velocidad: si BTC cae >5% en una vela 4h, revisar bots
inmediatamente y evaluar cierre manual antes de que el precio llegue al límite.
Es más flexible que un stop automático y evita cierres por movimiento normal.
Implementación: cron que alerte cuando se cumpla la condición → acción manual de Diego/Manuel.

---

### 5. Pilar 2 — Stop por PnL en grids laterales ajustados (ej. GUAUSDT) — MEDIA
Para grids de rango reducido sobre activos manipulados/lateralizados en Pilar 2, un stop
por PnL tiene sentido (al contrario de Pilar 1):
- Rango ajustado = fluctuación normal de PnL pequeña y predecible
- Si PnL cae X% → el rango se rompió o el activo salió de la zona lateral → cerrar
- Complementa al grid bajista intradiario (pendiente #3)
- **Binance lo soporta nativamente** en la config del grid: stop por precio, PnL (ganancia/pérdida) y ROI (bajo/alto)
- No requiere lambda ni cron — se configura al crear el bot
Explorar: qué umbral de PnL/ROI usar para Pilar 2 según el rango del grid y el activo.

---

### 6. monitor.cjs — Script autónomo Pilar 2 — ALTA (próxima sesión)

Script genérico `scripts/monitor/monitor.cjs` que maneja el ciclo completo de una operación
Pilar 2 direccional sin consumir tokens de Claude entre eventos.

**Flujo de 4 fases con intervalos dinámicos:**

```
FASE 1 — SCAN (5min): RSI + ER + CHG24 cada 5min → ¿entrada cerca? → pasa a FASE 2
FASE 2 — WATCH (1min): condiciones más frecuentes → ¿setup confirmado? → FASE 3
FASE 3 — ENTRY (30s): detecta momento exacto → imprime alerta a stdout
FASE 4 — MONITOR (5min): post-entrada → detecta salida anticipada → imprime alerta
```

**Costo:** 0 tokens entre alertas. Claude solo se activa cuando el script imprime algo.

**Flujo completo desde VS Code (sin salir de la extensión):**
1. Diego pide análisis → Claude detecta setup próximo → Diego activa protocolo
2. Claude genera el script con parámetros exactos de esa operación → lo lanza en background
3. Claude activa Monitor tool escuchando stdout del script → silencio hasta alerta
4. Script detecta entrada → Claude analiza (~500 tokens) → ejecuta órdenes via MCP (LIMIT + SL + TP + TS)
5. Claude lanza script FASE 4 → Monitor escucha → silencio
6. Script detecta condición de salida → Claude analiza → decide: falsa alarma (vuelve a escuchar) o cierra

**Parámetros CLI:**
```bash
node monitor.cjs --symbol=SOLUSDT --direction=SHORT \
  --entry-max=90.50 --sl=94.20 --tp1=82.00 --tp2=76.00 \
  --ts-activation=85.00 --ts-callback=6 \
  --capital=100 --leverage=3 --rsi-min=35 --rsi-max=65 --er-max=0.15
```

**Limitación conocida:** requiere VS Code abierto. Para overnight → integrar con Lambda de Manuel (pendiente #7).

**Pendiente mañana:** construir script + testear flujo completo en testnet.

---

### 7. Lambda de notificación — BAJA (para Manuel, no prioritario)

Script autónomo que corre cada 5 minutos SIN consumir tokens de Claude.
Detecta dos condiciones en operaciones LONG/SHORT activas:

1. **Salida anticipada por pérdida**: precio adverso X% + RSI confirma dirección contraria → setup falló estructuralmente
2. **Salida anticipada por ganancia**: en profit Y% + mercado revirtiendo antes de que TP/TS se active → cerrar mejor que el TS

Flujo:
```bash
node monitor-trade.cjs --symbol=SOLUSDT --direction=SHORT \
  --entry=90.50 --sl=94.20 --tp1=82.00 --interval=5
```
- Costo por tick: ~0 tokens (solo Node.js + Binance API)
- Claude entra solo cuando el script alerta → contexto fresco, decisión limpia
- Se integra con Motor Lambda de Manuel cuando esté listo

**Pendiente mañana:** construir `scripts/monitor/monitor-trade.cjs` + validar con una operación de prueba.
Coordinar con Manuel: esta funcionalidad encaja directamente en el motor autónomo spec `docs/colaboracion/manuel/motor-autonomo-spec.md`.

---

### 7. Lambda de notificación — BAJA (para Manuel, no prioritario)
Cron que detecta cierre de mes, evalúa señal LONG o SHORT, y notifica para ejecución manual.
Bloqueo: Integrado V2 consolidado primero. Diego no lo ve como prioridad inmediata.

---

## Completado ✅

- [x] Backtest neutral V6 (shift 7d/5%, compound $50) — `pilar1-neutral/consolidated/`
- [x] Backtest LONG V3 (filtro BTC 7d>0% al entrar) — SOL $5.58M | ADA descartada
- [x] Backtest SHORT V1, V2, V3 — V3a óptimo SOL | V3b óptimo ADA
- [x] Modelo integrado V1 — SOL $24.95M | ADA $3.32M
- [x] Parámetros SHORT por símbolo — SOL exit +4% ($29M) | ADA exit +3% ($4.97M)
- [x] ADA LONG descartado — $41K neto, no captura bull runs
- [x] ETH evaluado y descartado — 1.22x neutral, sin amplitud suficiente
- [x] AVAX evaluado y descartado — LONG depende de outlier, integrado $3.19M sin ventaja
- [x] Documentar ciclo actual 2026 → `docs/analisis-mercado/posicion-ciclo-actual.md`
- [x] Documentar modelo LONG → `docs/estrategias/pilar1-transicion-long.md`
- [x] Documentar modelo SHORT → `docs/estrategias/pilar1-transicion-short.md`
- [x] Perfiles por símbolo → `docs/simbolos/` (SOL, ADA, ETH, AVAX)
- [x] Reestructura carpetas backtesting → `pilar1-neutral/`, `pilar1-long/`, `pilar1-short/`, `pilar1-integrado/`
- [x] CLAUDE.md actualizado con todo el contexto del sistema
