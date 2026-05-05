# Pendientes del Sistema — Pilar 1

> Archivo de trabajo. Actualizar cuando se completa o agrega algo.
> Última actualización: abril 2026

---

## Completado en esta sesión ✅ (abril 2026 — sesión 4)

- [x] Protocolo bidireccional Motor ↔ Claude diseñado y documentado → `docs/modelos/protocolo-motor-claude.md`
- [x] Servidor NestJS `scripts/motor/` construido — puerto 7331, endpoints: /status /session /signal/register /signal/pending /signal/:id/fetch /signal/:id/decision /trades/today
- [x] Catálogo de fetchers implementado: btc_funding, sym_funding, oi_delta_1h, btc_dominance, ls_ratio, depth_ratio, btc_klines
- [x] detector-v2.cjs integrado con el motor — POST /signal/register al detectar BB+SMC, fallback legacy si motor offline
- [x] Sistema validado en vivo: motor + detector corriendo, [TICK] emitido correctamente, sin errores
- [x] Frontend SmartChart: "Por op $" visible solo en modo Colibrí Múltiple

**Próxima sesión — test en vivo completo:**
- Dejar motor corriendo (`yarn start:prod`) + detector (`node detector-v2.cjs --symbol=SOLUSDT`)
- Esperar señal BB+SMC real → verificar [ALERT:SIGNAL] en stdout del motor
- Hacer GET /signal/pending → leer snapshot + auto_fetched
- Emitir decisión via POST /signal/:id/decision
- Verificar /trades/today con el registro

---

## Completado en esta sesión ✅ (abril 2026 — sesión 3)

- [x] Script `pilar2-midcap-scoring-bb-2026-04.cjs` construido — modelo scoring ponderado (BB×3 + RSI×2 + Bear+Wick×2 + Funding×1 + Pump×1)
- [x] Filtro de contexto macro BTC 7d integrado (`--btc-7d-max`)
- [x] Validación multi-símbolo: AVAXUSDT único positivo (+$186 / 37.2% WR / R:R 2.34x con SL2/TP5)
- [x] Aprendizaje clave: estrategia SHORT funciona en tendencia bajista del activo, no en bull run
- [x] `pilar2-largecap-rsi-funding-bb-2026-04.cjs` completado — modelo large cap con funding histórico real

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

### 0. Pilar 2 Motor — Primera corrida real en producción — ALTA (2026-04-29)

**Contexto:** Motor + executor + monitor-v2.cjs validados en testnet (circuit completo funcional).
Capital disponible bajo por el momento → arrancar con $50–$100 por trade, leverage 5–7x.

**Checklist antes de la primera sesión real:**

- [ ] Verificar que `sym_funding` y `sym_oi_delta_1h` devuelven datos para el símbolo elegido
      (en testnet con AVAX vinieron `null` — confirmar con SOLUSDT en producción antes de entrar)
- [ ] Correr una sesión de **solo observación** primero: motor activo, detector corriendo, pero
      sin ENTRAR automático — validar que las señales que llegan son las que aprobaríamos manualmente
- [ ] Verificar que el tramo monitor-v2.cjs → alerta → motor → chat de Claude funciona end-to-end
      con una señal real (no se probó ese tramo con posición real abierta)
- [ ] Primera operación real: capital $50–$100, símbolo SOLUSDT (modelo calibrado sobre SOL),
      dirección BOTH, leverage 5–7x

**Comandos de arranque (copy-paste):**
```bash
# Terminal A — Motor (producción)
cd "d:\PROGRAMACION\binance bot\binance-mcp" && node scripts/motor/dist/main 2>&1 | tee scripts/motor/motor.log

# Terminal B — Detector
cd "d:\PROGRAMACION\binance bot\binance-mcp" && node scripts/monitor/detector-v2.cjs --symbol=SOLUSDT
```

**En chat Claude Code:**
```
/loop Chequeá http://localhost:7331/signal/pending via curl. Si la respuesta contiene "signal" reportá el contenido completo y decí "SEÑAL DETECTADA" en negrita. Si no hay señal, decí "[TICK] sin señal — HH:MM" y volvé en 5 minutos.
```

---

### 0b. Pilar 2 — Modelo scoring mid-cap + reversal LONG — ALTA (2026-04-27)

**Script base:** `scripts/backtesting/pilar2-direccional/experiments/pilar2-midcap-scoring-bb-2026-04.cjs`

**Estado del modelo SHORT:**
- Scoring (max 9): BB dual×3 + RSI≥72×2 + Bear+Wick×2 + Funding≥0.01%×1 + Pump≥5%×1
- Umbral entrada: ≥7 pts | Filtro macro: BTC 7d < 5% | SL 2% / TP 5% / sin TS
- AVAXUSDT: único símbolo positivo — +$186/año, 37.2% WR, R:R 2.34x (6.4 trades/mes)
- LINK/AAVE/INJ negativos — win rate ~24-29%, debajo del break-even para este R:R
- **El win rate en general sigue siendo bajo para operar con confianza — necesita más trabajo**

**Próximos pasos:**
1. Agregar filtro de tendencia propia del activo (coin 30d < -10%) para operar solo con el viento a favor
2. Validación visual en tiempo real: el script ya genera señales — en la próxima sesión buscar activos candidatos y validar el ojo a ojo si el patrón es reconocible
3. **Modelo LONG reversal**: misma lógica invertida (RSI<28, BB lower touch, vela alcista con mecha inferior) — prometedor para detectar fondos en mid-caps
4. Testear SOL/DOT como símbolos adicionales
5. Si AVAX mantiene resultados positivos en validación visual → considerar producción pequeña ($50, 5x)

### 0b. Pilar 2 SHORT — Modelo small/large cap previo — referencia

Backtest inicial construido en `scripts/backtesting/pilar2-direccional/experiments/`:
- `pilar2-direccional-rsi-vol-2026-04.cjs` — baseline RSI+VOL
- `pilar2-direccional-rsi-vol-bb-2026-04.cjs` — con Double Bollinger (BB 4,4 open + BB 20,2 close)

**Aprendizajes clave de la sesión:**

**Small caps (pumps explosivos tipo AGT, DAM):**
- RSI 90+ y funding positivo NO garantizan reversión — el precio sigue subiendo en múltiples legs
- 5 SL consecutivos en AGT a pesar de RSI>75 y pump>30% en cada entrada
- BB tampoco ayuda — toca ambas bandas en cada leg del pump
- El diferenciador real es la **estructura de vela en el pico**: mecha larga + volumen decayendo + vela siguiente confirma bajista
- Estrategia a desarrollar: modelo `pilar2-smallcap-reversal` con confirmación de agotamiento estructural

**Large caps (SOL, BNB, monedas estables):**
- BB(4,4 open) + BB(20,2 close) toca simultáneamente = evento raro y significativo
- Pump 24h moderado (5-10%) con RSI 75+ + mecha de rechazo = setup válido
- Muestra insuficiente por ahora (4 trades en 90 días SOL) — bajar pump a 8% para más señales
- Estrategia a desarrollar: modelo `pilar2-largecap-bb` con funding real integrado

**Próximos pasos por separado:**
1. `pilar2-smallcap-reversal`: agregar filtro de confirmación estructural (vela post-pico roja + vol <50% del pico)
2. `pilar2-largecap-bb`: integrar funding histórico real via `/fapi/v1/fundingRate` + bajar pump-24h a 8%
3. Para ambos: testear con 20+ señales antes de considerar integración a Ojo de Halcón

**Script de referencia de funding histórico:** `node -e "...fetch('/fapi/v1/fundingRate?symbol=X&limit=50')"` — confirmado funcional en esta sesión.

---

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

### 6. monitor.cjs — Script autónomo Pilar 2 — ✅ COMPLETADO (2026-04-27)

Script genérico `scripts/monitor/monitor.cjs` creado. Integrado como FASE 3 del flujo Ojo de Halcón.
Ver spec completa en `docs/equipo/agentes/ojo-de-halcon.md`.

**Lo que hace:** corre post-entrada sin tokens entre alertas. Detecta salida anticipada por pérdida
(precio adverso + RSI confirma) o ganancia (profit + RSI divergencia). Detecta cierre por TP/TS
nativo de Binance y termina solo. Salidas stdout interceptadas por Monitor tool de Claude Code.

**Estructura de instancias:**
```
scripts/monitor/
├── monitor.cjs          ← modelo genérico base (no modificar)
└── runs/                ← instancias por operación (generadas por Claude al activar Ojo de Halcón)
    └── YYYY-MM-DD-SYMBOL-DIRECTION/monitor.cjs
```

**Pendiente:** testear flujo completo en testnet con operación real.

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
