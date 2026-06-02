**Reporte Ejecutivo**

El proyecto está bien orientado: **ema-scanner-v2** cubre momentum post-squeeze y squeeze activo con T1/ET; BB Dual v2 es la pieza correcta para cubrir lateral puro. Si BB Dual v2 se trata como capa ya aplicada, el sistema queda dividido por régimen:

**CI < 45** -> T1/ET tendencia o liberación de squeeze
CI 45-62 -> zona gris sin edge confirmado
CI > 62 + sqzOn=false -> BB Dual v2 lateral mean-reversion

Según modelo-final-bb-dual-v2.md, BB Dual v2 aporta unas **33.7** operaciones/mes, **71.5% WR** y **+$258/mes** bruto con **$200 x 10x**. Combinado con T1/ET, la expectativa documentada queda cerca de **80 trades/mes**, **WR ~68.5%**, **+$550/mes** bruto.

**Arquitectura Actual**

El proceso activo en PM2 es **motor** + **ema-scanner-v2**, definido en ecosystem.config.cjs. El scanner activo reemplaza al **colibri-scanner.cjs** legacy y emite señales HTTP a **/colibri/signal**.

El scanner está limpio: scanner.config.ts define símbolos, modelos **T1 | ET | BOTH | OFF**, **CI<45**, squeeze, MACD 1h, TP/SL 1%. t1-detector.ts dispara liberación de squeeze con slope y MACD alineado. et-detector.ts opera dentro del squeeze con toque de banda y MACD alineado.

El motor recibe, filtra y ejecuta en colibri.service.ts (line 556): validación global, params por símbolo, cooldown, SL gate, filtro BB-EMA, SMC 1h/4h/15m, filtro por símbolo, capital, RSI pattern, pending queue, worker de vela fresca, ejecución y guardia de presión.

**BB Dual V2 Como Capa Aplicada**

La capa BB Dual v2 debe entrar como **source: 'BB_DUAL_V2'**, no como señal legacy. Su edge viene de operar exactamente donde T1/ET duerme:

- **sqzOn=false**
- **CI > 62**
- toque de BB slow **20x2**
- mecha de rechazo **>=40%**
- BTC no contrario
- **hourUTC < 18**
- TP natural: SMA20 mid-band
- time stop: **10** velas de 15m
- SL: **1%**
- **bb_dual=true** si también rompe fast band **4x4**, usado como señal premium/capital boost

Esto no compite con EMA Scanner; lo complementa. T1/ET busca continuación/momentum. BB Dual v2 busca reversión a la media en lateral fuerte.

**Puntos Críticos De Integración**

Hay una incompatibilidad importante: el backtest final de BB Dual v2 no está simulando todo el motor actual. El motor hoy mete cualquier señal en el filtro RSI/failure-swing de rsi-pattern.filter.ts (line 395), que fue calibrado para T1/ET. Ese filtro favorece RSI 1h neutral **40-60**, mientras BB Dual v2 es una lógica de reversión lateral. Si se conecta sin ruta **source-aware**, el edge validado puede cambiar mucho.

También falta ampliar el contrato del scanner: signal.types.ts solo acepta **T1 | ET**. Además, signal-dedup.ts limpia dedup cuando **sqzOn=false**; para BB Dual v2 eso provocaría reemisiones repetidas en lateral si no se crea dedup por tiempo/vela/régimen.

Otra brecha: **colibri-params.json** usa TP/SL fijos **1%/1%**. BB Dual v2 fue validado con TP a mid-band, no con TP fijo. Si el executor no acepta TP absoluto desde la señal o un override por **source**, producción no replica el modelo validado.

**Riesgos**

El número **+$550/mes** debe tratarse como bruto de backtest. El script usa win/loss fijo y no incorpora completamente fees, funding, slippage, fills parciales, latencia, solapamientos de cooldown ni impacto de pasar por RSI/worker/pressure. La arquitectura de producción es más robusta que el backtest, pero también cambia la distribución de entradas.

El mayor riesgo no es matemático; es mezclar estadísticas por régimen. Varios **symbol.filter.ts** tienen vetos heredados de BB dual v1 o calibrados para T1/ET. Para BB Dual v2 deben segmentarse por **signal.source**, o se corre el riesgo de vetar señales buenas y aceptar malas por reglas de otro modelo.

**Recomendación Profesional**

No conectaría BB Dual v2 como una señal más dentro del flujo actual sin separar ruta. La forma correcta es:

1. Ampliar **SignalSource** a **'T1' | 'ET' | 'BB_DUAL_V2'**.
2. Crear **BbDualV2Detector** o **bb-scanner-v2** con dedup propio por símbolo/dirección/vela.
3. Enviar **bb_dual**, **bb_pct**, **bb_mid**, **session**, **ci14**, **sqzOn**, **source**.
4. En motor, aplicar filtro source-aware: BB Dual v2 no debe pasar por el mismo RSI 1h gate neutral de T1/ET.
5. Permitir TP dinámico a mid-band o convertir mid-band a **tp_pct** en el momento de la señal.
6. Agregar **signal_source** al estado/trades para medir T1, ET y BB Dual v2 separados.
7. Piloto con 1-3 símbolos fuertes: **ATOM**, **OP**, **AVAX** o **DOT**, antes de escalar a los 17.

Mi veredicto: el modelo general tiene una arquitectura sólida para operar todo el año por régimen. La pieza BB Dual v2 es correcta para cerrar el hueco lateral, pero debe conectarse como régimen independiente, no como extensión menor del flujo T1/ET.
