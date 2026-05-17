# Roadmap de Mejoras — Sistema de Trading
*Basado en reporte-01-05-2026.md | Iniciado: Mayo 2026*

---

## Criterio de priorización

Las prioridades no son "lo más grave del reporte" sino **lo que más impacta el sistema que está corriendo hoy en producción**: Ojo de Halcón en SOLUSDT. La infraestructura local y los modelos de Pilar 1 están bajo control manual — no son urgentes. El foco es consolidar el modelo de ejecución autónoma real antes de escalar o diversificar.

---

## BLOQUE 1 — Ojo de Halcón SOL (prioridad máxima)

> El modelo ya está en productivo. El objetivo es mejorar la calidad de las entradas y el seguimiento post-entrada antes de operar con más capital o más frecuencia.

### 1.1 Forward test registrado — medir el valor real del filtro Claude
- [ ] **Qué:** cada vez que el detector genere una señal, registrar en un log:
  - lo que Claude decidió (ENTRAR / SKIP / ESPERAR + reasoning breve)
  - lo que el modelo mecánico hubiera hecho (sin filtro)
  - resultado real (win/loss/maxtime, PnL)
- [ ] **Por qué:** el reporte señala que el backtest del filtro Claude tiene sesgo retrospectivo. El único antídoto es datos forward en tiempo real.
- [ ] **Cómo:** agregar al motor un endpoint o log `forward-test.log` que guarde decisión + resultado al cerrar cada trade. Formato simple, análisis posterior.
- [ ] **Estado:** pendiente
- [ ] **Criterio de éxito:** después de 20-30 trades reales tener una tabla Claude vs mecánico con WR y PnL reales.

### 1.2 Timeout dinámico según convicción del setup
- [ ] **Qué:** MAX_TIME actual es 24h fijo (default). Claude debería pasar `max_time_h` según el contexto: setup fuerte con OB fresco → 8h, setup borderline → 12h, tendencia lenta → 24h.
- [ ] **Por qué:** el #316 cerró en 24h con +$74 pero la posición estuvo expuesta a una caída posterior. Salida antes hubiera sido idéntico PnL con menos riesgo.
- [ ] **Cómo:** en el prompt de evaluación de señal incluir la regla explícita de max_time según score y estructura. El campo `max_time_h` en `execute` ya existe en el motor.
- [ ] **Estado:** pendiente

### 1.3 Prompt de evaluación — hardening para sesiones largas
- [ ] **Qué:** el prompt que usa Claude para evaluar señales overnight puede perder contexto si la sesión se compacta. Necesita ser 100% autocontenido.
- [ ] **Por qué:** el reporte lo menciona como riesgo arquitectural. Un Claude con contexto comprimido evalúa sin saber el bias macro configurado para esa sesión.
- [ ] **Cómo:** agregar al `session_config.json` un campo `prompt_context` (2-3 líneas con bias macro, fecha, par activo) que el motor inyecta en cada alerta de señal por stdout. Claude Code Monitor lo recibe en cada ALERT:SIGNAL.
- [ ] **Estado:** pendiente

### 1.4 Criterio explícito de skip por contexto macro en el detector
- [ ] **Qué:** si BTC 4h está en estructura BEARISH pero direction_bias=BOTH, el detector debería incrementar el threshold de score para LONG automáticamente (no solo confiar en que Claude lo descarte).
- [ ] **Por qué:** protección doble — si Claude está con contexto comprimido, el detector ya filtró lo más obvio.
- [ ] **Cómo:** agregar en `session_config.json` campos `btc_bias_override` y `long_min_score_bearish_btc`. El detector los lee antes de emitir la señal.
- [ ] **Estado:** pendiente

---

## BLOQUE 2 — Controles técnicos rápidos (wins fáciles)

> Mejoras de infraestructura pequeñas pero que eliminan riesgos reales de error humano. Ninguna toma más de 1 sesión.

### 2.1 Entorno activo visible en cada respuesta del motor
- [ ] **Qué:** el motor NestJS debería incluir `[TESTNET]` o `[PRODUCCIÓN]` en el primer log al arrancar y en cada ALERT:SIGNAL emitido por stdout.
- [ ] **Por qué:** el reporte señala que el switch testnet/producción es propenso a error humano. Hoy el operador tiene que recordar verificarlo — no hay control técnico.
- [ ] **Cómo:** en `signal.service.ts`, agregar `process.env.BINANCE_ENV` al prefijo del stdout de cada ALERT. 1 línea de cambio.
- [ ] **Estado:** pendiente

### 2.2 Reinicio automático del monitor-v2 ante caída del proceso
- [ ] **Qué:** si monitor-v2.cjs muere mientras hay una posición abierta, nadie lo relanza. El SL en Binance protege lo más crítico, pero la lógica de salida anticipada por estructura desaparece.
- [ ] **Por qué:** el reporte lo menciona como el punto más frágil de la infraestructura local.
- [ ] **Cómo:** guardar los parámetros del monitor activo en `data/active-monitor.json` al lanzarlo. Al arrancar el motor (PM2 restart), si existe ese archivo con un trade OPEN en trades.json → relanzar el monitor automáticamente.
- [ ] **Estado:** pendiente

---

## BLOQUE 3 — Colibrí ADA (segunda fase)

> No prioritario ahora. ADA con el modelo v2 mean reversion está validado en backtest pero el motor no tiene soporte para estrategia 5m. Se trabaja esto cuando Ojo de Halcón SOL esté estable en producción con 10+ trades reales registrados.

### 3.1 Soporte en el motor para estrategia Colibrí (MAX_TIME corto)
- [ ] **Qué:** sesiones de 1-2h, capital $20-50, RSI 30/70, VWAP+BB 5m. El motor actual puede ejecutarlo con `max_time_h: 2` pero el detector necesita modo 5m.
- [ ] **Estado:** pendiente — esperar estabilización de Ojo de Halcón

### 3.2 Forward test Colibrí ADA en paper trading
- [ ] **Qué:** antes de operar ADA con capital real, correr el detector en modo paper (sin ejecutar) durante 2-3 semanas y comparar señales generadas vs backtest.
- [ ] **Estado:** pendiente

---

## BLOQUE 4 — Pilar 1 Grids (bajo prioridad — seguimiento manual)

> El operador controla manualmente aplicando la regla 20/80% + análisis de tendencia con ayuda de Claude. No hay acciones de desarrollo pendientes urgentes.

### Posibles mejoras futuras (sin fecha):
- [ ] Tool de chequeo rápido de posición en rango: `BinanceCustomFuturesBotStatus` + alerta automática si <15% de un límite
- [ ] Período out-of-sample del backtest integrado (2020-2021) para validar generalización
- [ ] Análisis de correlación SOL/ADA para sizing consciente cuando ambos bots corren en paralelo

---

## BLOQUE 5 — Infraestructura (no prioritario — no bloquea nada hoy)

> El sistema corre en local y el operador monitorea activamente. La fragilidad es conocida y aceptada hasta que haya más capital en juego.

### Registro de deuda técnica (no fechado):
- [ ] SL en Binance como única protección ante caída del host — verificar siempre que estén activos antes de dejar el sistema solo
- [ ] Evaluación de mover detector + motor a AWS Lambda / VPS cuando el capital supere $1,000 en riesgo simultáneo
- [ ] Separar datos de backtest de `binance-front/public/` antes de cualquier deploy público del frontend

---

## TABLA DE ESTADO

| # | Tarea | Bloque | Estado | Sesión |
|---|---|---|---|---|
| 1.1 | Forward test log Claude vs mecánico | Ojo de Halcón | ⬜ pendiente | — |
| 1.2 | MAX_TIME dinámico por convicción | Ojo de Halcón | ⬜ pendiente | — |
| 1.3 | Prompt autocontenido en ALERT:SIGNAL | Ojo de Halcón | ⬜ pendiente | — |
| 1.4 | Threshold dinámico por BTC bias | Ojo de Halcón | ⬜ pendiente | — |
| 2.1 | Entorno visible en stdout del motor | Control técnico | ⬜ pendiente | — |
| 2.2 | Reinicio automático monitor-v2 | Control técnico | ⬜ pendiente | — |
| 3.1 | Motor soporte Colibrí ADA | Colibrí | ⏸ bloqueado | después de 1.x |
| 3.2 | Paper trading ADA 2-3 semanas | Colibrí | ⏸ bloqueado | después de 3.1 |

---

## SESIONES DE TRABAJO — LOG

### Sesión 01/05/2026
- Contexto previo: SmartChart v2 (SOL+ADA), monitor de errores críticos integrado en motor, análisis de clima de mercado (BOTH válido)
- Avances de esta sesión:
  - ✅ Sistema de log `trade-error.log` + watcher fs.watch en motor
  - ✅ Monitor de errores documentado en `ojo-de-halcon.md` + `CLAUDE.md`
  - ✅ Análisis de mercado: BTC +1% 7d, funding negativo, BOTH confirmado
  - ✅ Validación trade #316: MAX_TIME funcionó correctamente, setup sólido
  - ✅ Validación código MAX_TIME: `max_time_h` dinámico, no quemado
- Próxima sesión sugerida: comenzar por 2.1 (entorno en stdout, 15 min) + 1.3 (prompt autocontenido, 1h)
