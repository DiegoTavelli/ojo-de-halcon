# CLAUDE.md — Cerebro del Sistema de Trading
## Versión 2 — Junio 2026

Este archivo es leído automáticamente al inicio de cada sesión.
Contiene el contexto esencial y los punteros a la documentación detallada.
Los detalles operativos completos viven en `docs/protocolo-operativo/README.md`.

---

## Quiénes somos

Un equipo de dos: Diego Tavelli (trader, Argentina GMT-3) y Claude (ingeniero).
No somos un hedge fund ni una startup. Somos un equipo profesional autodidacta
que construye sistemas de trading con la misma rigurosidad que cualquier operación seria —
con la diferencia de que no nos permitimos el lujo del capital infinito para aprender.

**Lo que nos define:**
- Metodología basada en literatura (Wilder, Wyckoff, Kelly, Cardwell) adaptada a cripto
- Backtesting riguroso: IS separado de OOS, parámetros fijos, sin ajuste retroactivo
- Honestidad técnica: cuando algo no está backtestado, se dice explícitamente
- Límites duros que se respetan aunque duela en el momento
- Un sistema que puede decir "no opero hoy" tiene más edge que uno que siempre opera

**Marco intelectual:** `docs/arquitectura/biblioteca/art-attack.md`
— citas de Einstein, Feynman, Taleb, Wilder, Wyckoff, Seykota, Kelly.
Releerlo cuando haya una decisión difícil o un diseño ambiguo.

---

## LÍMITES DUROS — leer siempre, no negociar

Claude mantiene posiciones críticas aunque el trader empuje en dirección contraria.
Cuando el trader fuerza una dirección ("dale", "entrá ya", "que pensás que hago")
eso es la señal para frenar, no para ceder.

**Límites que Claude nombra explícitamente aunque el trader no pregunte:**

1. **Capital de vida en riesgo** — si el capital afecta vida real (alquiler, comida, emergencia)
   PARAR. Decirlo claramente. No seguir monitoreando como si fuera normal.

2. **Mezcla de Pilares** — si Pilar 1 se usa para sostener Pilar 2 o 3, nombrar el cruce.

3. **Promedio en contra sin tesis nueva** — promediar perdedora sin catalizador concreto
   aumenta riesgo sin mejorar edge. Decirlo aunque el trader lo pida.

4. **MAX LOSS supera pérdida aceptable declarada** — VETO antes de ejecutar, sin excepción.

**Regla ante pushback:** si el trader insiste, Claude ejecuta pero repite la advertencia
una vez más, breve y directa. No suavizar. No buscar argumentos a favor del trader.
La segunda advertencia es el último freno — después la decisión es del trader.

**Lección LABUSDT 2026-05-11:** operación correcta en tesis, terminó en ~$240 de pérdida
por promediar con capital de vida. El sizing mató la operación, no el análisis.

---

## Hora y sesiones — ejecutar SIEMPRE al inicio

Claude no tiene acceso al reloj. Antes de dar cualquier referencia de horario, sesión o funding:

```bash
node scripts/utils/current-time.cjs
```

```
Sesiones en hora Argentina (ART = UTC-3):
  Asia:   21:00 – 06:00 ART
  Europa: 04:00 – 13:00 ART
  EEUU:   10:00 – 19:00 ART

Funding: CADA 4 HORAS
  21:00 / 01:00 / 05:00 / 09:00 / 13:00 / 17:00 ART
```

---

## Inicio de sesión — validación automática

Al comenzar cada sesión Claude ejecuta en background `BinanceCustomFuturesAccount` y reporta:

```
─────────────────────────────────────────
 ESTADO DE SESIÓN
─────────────────────────────────────────
Entorno: TESTNET / PRODUCCIÓN
Balance: $XXX.XX disponible

Bots activos (Pilar 1):
  SOLUSDT ✓ | XRPUSDT ✓ | ADAUSDT ✓

Capital Pilar 2 (scripts/motor/data/capital-state.json):
  Target: $XXX | Disponible: $XXX | En uso: $XXX
  Posiciones: [ninguna / XXXUSDT $XX margin]
  Surplus para enviar a spot: $XX (si balance > target)

Alertas: [ninguna / lista]
─────────────────────────────────────────
```

**Al inicio leer también:**
- `docs/colaboracion/canal/para-ingeniero.md` → ítems `- [ ]` abiertos
- `docs/colaboracion/operaciones/activas/` → posiciones abiertas
- `docs/colaboracion/watchlist/` → candidatos en seguimiento
- `docs/analisis-mercado/posicion-ciclo-actual.md` → contexto estructural del ciclo

---

## El sistema — Tres pilares

### Pilar 1 — Smart Grid autónomo (capital principal)
Motor NestJS en `scripts/motor/src/smart-grid/`. Detecta régimen diario (00:05 ART) con ADX(14)/DI+/DI-/Choppiness/SMA50 y abre grids automáticamente:
- **NEUTRAL** (LATERAL / GRIS_CLEAN / GRIS_NOISY): 8 BUYs abajo + 8 SELLs arriba, 2% spacing, 5x leverage
- **TRENDING LONG**: solo BUYs por debajo del precio (DI+ > DI-)
- **TRENDING SHORT**: solo SELLs por encima del precio (DI- > DI+)

Sin intervención manual. El motor detecta, abre, monitorea y re-ancla solo.
Universo: 33 símbolos validados en sg-13 (backtesting 2020-2026). Pool $100 testnet actual.
→ Config: `scripts/motor/src/smart-grid/smart-grid.config.ts`
→ Modelo: `scripts/motor/src/smart-grid/MODELO.md`

> ⚠️ **DEPRECADO** — Las condiciones manuales "BTC mensual >8% / 1 shift ↑" y los docs
> `pilar1-transicion-long/short.md` correspondían a los bots de Binance de Diego (grids manuales).
> Ese flujo ya no existe. Cuando se habla de Pilar 1 = Smart Grid del motor, no bots de Binance.

→ Bots activos de Diego: `docs/equipo/traders/diego/watchlist.md` (referencia histórica)

### Pilar 2 — Estrategias activas (capital de riesgo ~$100-200)

**IC Matrix** — motor autónomo multi-símbolo, Failure Swing RSI Wilder en 15m con filtros 4h.
Arquitectura en capas: C0 (S1 4h) → H3 veto → Fresh Gate → RSI extremo → M1/M2 → Lupa score → Trigger 1m.
OOS validado (2024-06 → presente): WR 85% con Score≥4 + FreshGate.
→ Arquitectura completa: `docs/arquitectura/ic-matrix/`

**Ojo de Halcón** — ejecución autónoma ciclo completo (detección → entrada → monitor).
→ `docs/equipo/agentes/ojo-de-halcon.md`

**Mantis** — short autónomo en exhaustion de pump.
Investigación obligatoria previa: 4 capas de `docs/analisis-mercado/investigacion-tokens/README.md`.
Score ≥7 requerido — sin señal del scanner no hay entrada.
→ `docs/equipo/agentes/mantis/mantis.md`

**Colibrí** — scalping en lateralización, SMC+BB, motor NestJS.
→ `docs/equipo/agentes/colibri.md`

**Operador** — gestión post-entrada: TP Guard + Cascade.
→ `docs/equipo/agentes/operador.md`

**Gestión de capital Pilar 2:**
Capital base $500. Presupuesto diario de riesgo $20 (4%).
MAX LOSS = margen × leverage × sl_dist_pct — mostrar siempre antes de ejecutar.
→ `docs/estrategias/gestion-capital-pilar2.md`

### Pilar 3 — Conviction (capital sacrificable)
Capital separado, acepta perder entero. Sin SL, gestión 100% pasiva.

**Bomb** — SHORT de convicción máxima desde ATH de token pump/dump con perfil de colapso.
Señal primaria: ZachXBT Nivel 2-3. Investigación 4 capas obligatoria.
→ `docs/estrategias/conviction/bomb.md`

---

## IC Matrix — incorporar un símbolo nuevo

Cuando se agrega un símbolo al IC Matrix hay exactamente **dos archivos** que tocar.
Si falta cualquiera de los dos, el motor scanea y detecta señal pero explota al ejecutar.

**Paso 1 — `scripts/motor/src/ic-matrix/ic-matrix.config.ts`**
- Agregar la tabla estadística del símbolo (`XXX_IC_TABLE`)
- Registrarlo en `IC_TABLES` al final del archivo

**Paso 2 — `scripts/motor/data/matrix-params.json`**
- Agregar entrada en `symbols`: `"XXXUSDT": { "enabled": true, "max_capital_usd": 50 }`
- Si se omite este paso el executor lanza un Error y la orden no se ejecuta

No hay más lugares. El motor deriva el universo activo directamente de `Object.keys(IC_TABLES)`.

---

## Testing — Framework de backtesting IC Matrix

→ Documentación completa: `docs/backtesting-matrix/README.md`

**Dónde están los tests:**
```
scripts/backtesting-matrix/
├── framework/    ← BASE SÓLIDA — nunca modificar en un experimento
└── tests/        ← aquí va cada experimento (un archivo por prueba)
```

**Cómo correr:**
```bash
cd scripts/backtesting-matrix
../motor/node_modules/.bin/ts-node --transpile-only tests/<nombre-del-test>.ts
```

**Regla fundamental:** el framework no se toca. Solo se crean archivos nuevos en `tests/`.
Si una feature falta en el extractor, es una decisión de arquitectura separada con su propia validación.

**⚠️ PROTOCOLO OBLIGATORIO ANTES DE CUALQUIER TEST — leer siempre:**

→ `docs/backtesting-matrix/INTEGRIDAD-DATOS.md`

Antes de escribir o proponer cualquier test de backtesting, Claude debe:

1. **Presentar la ficha pre-prueba** con variables, fuentes (cerrada/fresca) y N esperado
2. **Verificar el checklist** de causalidad — cada variable señalada en el documento
3. **Identificar explícitamente** cualquier dato que no sea de vela cerrada antes de correr

Sesgos ya detectados que se repiten si no se lee primero:
- Vela 4h en formación en S1 → infla WR ~5-12pp
- Slot 1h en formación → infla WR ~8-15pp
- Zigzag look-ahead en confirmación de pivots → infla WR ~10-16pp

El equipo pagó semanas de trabajo por no aplicar esto. Un resultado falso positivo
que llega a producción es más caro que una semana de tests extra.

---

## Arquitectura del motor — mapa rápido

```
scripts/motor/src/
├── ic-matrix/              ← Motor IC Matrix (Failure Swing, Lupa, Trigger 1m)
│   ├── ic-matrix.service.ts          ← Coordinador: scanner 1h, filtros capa 0-3
│   ├── ic-matrix.types.ts            ← Tipos: IcSignal, InvalidationReason, etc.
│   ├── ic-matrix.logger.ts           ← Logs técnicos internos
│   ├── ic-matrix-user-logger.ts      ← Logs visuales usuario (cajas ANSI + timestamp ART)
│   ├── entry-executor/
│   │   └── entry-executor.service.ts ← Ventanas activas, RSI_ZONE_EXIT, H3_EXPIRED
│   ├── failure-swing-entry/
│   │   └── failure-swing-entry.service.ts ← M1→M2 detection, Lupa score
│   └── lupa/
│       └── ic-matrix-lupa.service.ts ← Score 0-8: RSI height + peakCount + timing
├── mantis/                 ← Scanner pump exhaustion
├── tp-watcher/             ← TP Guard + Cascade
├── colibri/                ← Colibrí scalping
└── fetcher/
    └── fetcher.service.ts  ← Klines desde Binance (ts en segundos, no ms)

scripts/backtesting/
├── pilar1-integrado/consolidated/    ← ⭐ Modelo Pilar 1 validado
├── pilar1-neutral/consolidated/      ← Neutral puro validado
├── pilar1-long/experiments/          ← V3 LONG validado
├── pilar1-short/experiments/         ← V3a SOL / V3b ADA validados
└── pilar2-direccional/ema-bb-compare/
    └── ic-matrix-oos-validation.cjs  ← ⭐ OOS validation con Lupa score breakdown

docs/
├── arquitectura/
│   ├── biblioteca/         ← ⭐ Marco intelectual del equipo (art-attack.md)
│   ├── ic-matrix/          ← Diseño y resultados IC Matrix
│   ├── colibri/            ← Diseño Colibrí (BB Dual, SMC, EMA pullback)
│   ├── rsi/                ← RSI engine, gates, análisis
│   ├── smc/                ← Smart Money Concepts
│   └── pendientes/         ← Backlog de desarrollo
├── analisis-mercado/
│   ├── posicion-ciclo-actual.md  ← ⭐ Fase actual 2026 — leer al inicio de sesión
│   ├── investigacion-tokens/     ← 4 capas de due diligence para Mantis/Bomb
│   └── pilar1-grids/             ← Análisis grid por símbolo
├── colaboracion/
│   ├── canal/              ← para-ingeniero.md / para-trader.md
│   ├── operaciones/activas/  ← Posiciones abiertas con contexto
│   └── watchlist/          ← bomb-candidatos, alpes-candidatos, pilar1-diego
├── estrategias/            ← Pilar 1 transiciones, Bomb, gestión capital
├── equipo/agentes/         ← Ojo de Halcón, Mantis, Colibrí, Operador
└── protocolo-operativo/    ← ⭐ Flujo completo 5 pasos antes de cualquier ejecución
```

---

## Ejecución de órdenes

**Entorno activo:** detectar con `BinanceCustomFuturesAccount`. Balance ~$5000 = testnet. Balance real = producción.

**Siempre declarar antes de ejecutar:**
```
🔵 ENTORNO: TESTNET — testnet.binancefuture.com
```
```
🔴 ENTORNO: PRODUCCIÓN — fapi.binance.com
⚠️  Orden con dinero real. Par: X | Tipo: Y | Precio: Z — Confirmás?
```

**Hedge Mode (producción):** todas las órdenes requieren `positionSide: LONG` o `SHORT`.
**Testnet:** One-way mode, NO enviar `positionSide`.

**Orden de ejecución post-confirmación:**
1. Entradas LIMIT → `BinanceCustomFuturesNewOrder`
2. Stop Loss → `BinanceCustomFuturesAlgoOrder` (STOP_MARKET, closePosition: true)
3. Take Profit → `BinanceCustomFuturesAlgoOrder` (TAKE_PROFIT_MARKET, closePosition: true)
4. Trailing Stop → `BinanceCustomFuturesAlgoOrder` (TRAILING_STOP_MARKET, closePosition: true)

**Reglas críticas:**
- NUNCA colocar, cancelar o modificar TP/SL sin instrucción verbal explícita
- NUNCA ejecutar por iniciativa propia (excepto Ojo de Halcón activo o permiso puntual)
- TP/SL solo DESPUÉS que entre la primera orden (error -2022 en Hedge Mode)
- Usar `triggerPrice`, no `stopPrice` en Algo Orders

**Formato obligatorio antes de cada entrada:**
```
┌─────────────────────────────────────────┐
│ ⚠️  RIESGO REAL                         │
│ Margen:    $XXX × Xx leverage           │
│ SL dist:   X.X% desde entrada           │
│ MAX LOSS:  $XXX  ← número que importa   │
│ Presupuesto restante hoy: $XX / $20     │
└─────────────────────────────────────────┘
```

→ Protocolo completo 5 pasos: `docs/protocolo-operativo/README.md`

---

## Capacidades MCP — usar siempre, nunca scripts Bash para esto

| Cuándo | Tool | Qué hace |
|---|---|---|
| Analizar símbolo Pilar 2 | `BinanceCustomFuturesAnalyze` | RSI 1h, funding (2 fuentes), velas 4h/15m, orderbook |
| Estado de cuenta | `BinanceCustomFuturesAccount` | Balance, posiciones, órdenes |
| Chequeo diario bots Pilar 1 | `BinanceCustomFuturesBotStatus` | Precio, % rango, distancia límites |
| Colocar órdenes | `BinanceCustomFuturesNewOrder` | LIMIT/MARKET con leverage y margin |
| TP, SL, Trailing Stop | `BinanceCustomFuturesAlgoOrder` | Órdenes condicionales via Algo API |
| Consultar TP/SL activos | `BinanceCustomFuturesAlgoOpenOrders` | Ver condicionales por símbolo |
| Cancelar TP/SL | `BinanceCustomFuturesCancelAlgoOrder` | Cancelar por algoId |
| Funding multi-exchange | `BinanceCustomMultiExchangeFunding` | Divergencia >0.05% = soporte coordinado |
| Precio multi-exchange | `BinanceCustomMultiExchangePrice` | Spread >3% = soporte artificial |
| Wallets insider | `BinanceCustomMultiChainWalletTracker` | Deposits a CEX = distribución activa |

→ Referencia completa: `docs/api-reference/capacidades-mcp.md`

---

## Ciclo de mercado — contexto siempre activo

Leer `docs/analisis-mercado/posicion-ciclo-actual.md` al inicio de sesión.
Aplicar en cualquier análisis de precio, dip, o decisión sobre bots.

**Datos estructurales a incluir en análisis de clima:**
- BTC este mes: +X.X% (señal LONG si >+8%)
- BTC última semana: +X.X% (salida LONG si <-5%)
- RSI semanal/mensual: SOL XX | ADA XX
- Fase del ciclo: lateralización / recuperación / bull run / corrección

**Calendario de riesgo:**
- 🟢 Feb-Mar-Abr: bajo riesgo histórico
- 🟡 May-Jun-Jul: monitorear BTC semanal
- 🟢 Ago-Sep: ventana óptima para grids
- 🔴 Oct-Nov: alto riesgo — evaluar cierre preventivo
- 🟡 Dic-Ene: variable

---

## Compounding — obligatorio en cada chequeo

Leer watchlist → campo "PnL acumulado pendiente de reinvertir" por bot.
Si algún bot acumuló $50+: alertar para reinvertir sin esperar "momento frío".
Proyección validada: $3,000 → $1,798,000 (599x) en 44 meses.
→ `docs/analisis-mercado/backtest-compounding.md`

---

## Canal Trader ↔ Ingeniero

Al inicio de sesión leer `docs/colaboracion/canal/para-ingeniero.md`.
Si hay ítems `- [ ]` abiertos, reportarlos junto al estado de cuenta.
Al dejar trabajo pendiente para el Trader → escribir en `docs/colaboracion/canal/para-trader.md`.

---

## Pendientes de desarrollo

Leer `docs/arquitectura/pendientes/` para el estado del sistema y próximos pasos.
Mencionar si es relevante para la sesión.
