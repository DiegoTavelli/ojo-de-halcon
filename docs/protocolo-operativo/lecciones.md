# Lecciones de Ejecución Registradas

> Cada lección tiene origen en una operación real o error cometido.
> Organizadas por tema para facilitar consulta al diseñar nuevas estrategias.

---

## Ejecución técnica

| Fecha | Lección |
|---|---|
| Abr 2026 | **SELL LIMIT por debajo del precio = ejecución inmediata.** Todas las entradas SHORT deben estar POR ENCIMA del precio actual para quedar pendientes. → Ver [03-estrategias.md](03-estrategias.md) |
| Abr 2026 | **TP en Hedge Mode antes de tener posición → error -2022.** Colocar TPs solo después que entre la primera orden. |
| Abr 2026 | **Si SL o TS activa con entradas pendientes → cancelarlas inmediatamente.** Una entrada que se llena después de cerrar la posición abre nueva exposición no controlada. |
| Abr 2026 | **Verificar siempre Isolated antes de ejecutar.** Cross expone todo el balance. |
| Abr 2026 | **Al reabrir un grid, Binance no conserva el tipo de margen — puede quedar en Cross.** Verificar Isolated en Futuros → par → tipo de margen ANTES de configurar el bot, no después. |
| Abr 2026 | **Precision error (-1111): usar cantidades enteras o con mínimos decimales.** Binance rechaza `16.600` — usar `17`. |
| Abr 2026 | **El script monitor.cjs usa extensión .cjs (no .js).** El proyecto tiene "type":"module" en package.json — los scripts CommonJS deben tener extensión .cjs o Node los rechaza con ReferenceError: require is not defined. |
| Abr 2026 | **Stop Market en UI de Binance: usar "Stop Market" no "Stop Limit".** Stop Limit puede saltear la orden si el precio cae rápido. Stop Market se ejecuta al instante. Campo a llenar: solo "Precio Stop". |
| Abr 2026 | **CancelAlgoOrder requiere tanto `algoId` como `symbol`.** Llamar con solo `algoId` da InputValidationError. Obtener el algoId con `BinanceCustomFuturesAlgoOpenOrders` primero. |

---

## Análisis de entrada

| Fecha | Lección |
|---|---|
| Abr 2026 | **SHORT en pump: entrar cerca del pico, no en medio de la caída.** GUAUSDT pump +51% — entramos a $0.772 cuando ya había caído -12% del pico ($0.884). Eso comprime el espacio entre entrada y SL. La entrada ideal es con RSI 1h >75 cerca del pico, no cuando ya "parece que está bajando". |
| Abr 2026 | **SL debe respetar el ATR, no ser un % fijo arbitrario.** GUAUSDT tenía ATR $0.05 = 6.4% por hora. Pusimos SL a 8.7% — apenas 1.4 ATRs. Cualquier rebote normal lo alcanzaba. Regla: SL mínimo = entrada + 2×ATR. Si eso implica pérdida inaceptable, reducir el tamaño de posición, no ajustar el SL. |
| Abr 2026 | **En pumps volátiles el precio puede subir +15% antes de caer.** La tesis era correcta (funding positivo, volumen muerto, MACD negativo) pero el precio rebotó al pico antes de revertir. En altcoins con ATR >5%, una posición con SL ajustado no sobrevive esa volatilidad. Alternativa: entrar más chico y aguantar más rango, o esperar quiebre de soporte confirmado. |
| Abr 2026 | **Trailing Stop SHORT: activar entre el pico y la primera entrada, no en la entrada.** Si se activa en el precio de entrada y el precio sube antes de bajar, el TS cierra sin ganancia (lección ORDI). → Ver [03-estrategias.md](03-estrategias.md) |
| Abr 2026 | **Pump de vela única (PRLUSDT): LIMIT en el rebote nunca se llena.** Vela 4h +54% con 46M vs 1-2M promedio → colapso directo sin rebote. Estrategia: B1 (LIMIT en el pico con RSI >90) o B2 (MARKET en primera vela roja). |
| Abr 2026 | **Mecha larga en el pico = señal de agotamiento más clara que RSI.** Lección ENAUSDT: el precio llegó arriba y rechazó rápido sin cierre alto → liquidación de longs confirmada. Entrar B2 (MARKET) en vez de esperar rebote para LIMIT. |
| Abr 2026 | **Contratos SETTLING aparecen en el ticker API pero no en la UI.** Siempre filtrar `status=TRADING` via `exchangeInfo` antes de proponer candidatos. ALPACA y BNX mostraban velas en 0 — eran contratos en proceso de delisting. |

---

## Funding rate

| Fecha | Lección |
|---|---|
| Abr 2026 | **BIOUSDT: funding -0.82% → squeeze +15%.** El mercado ya estaba masivamente posicionado bajista. Entrar short con funding muy negativo = asumir que el squeeze ya ocurrió cuando aún no. Esto generó la regla original de veto binario. |
| Abr 2026 | **Regla de veto binario era demasiado rígida.** ALICE con funding -0.27% pero precio ya bajó >20%, volumen agotado, RSI medio — la regla anterior habría vetado un setup potencialmente válido. Reemplazada por la regla contextual de 5 filtros. → Ver [02-funding.md](02-funding.md) |
| Abr 2026 | **`lastFundingRate` puede estar desactualizado hasta 8hs.** Siempre consultar también el historial de 4 períodos para ver la tendencia real. El historial puede mostrar empeoramiento aunque el último valor parezca bajo. |
| Abr 2026 | **Calcular el próximo reset manualmente es propenso a error.** Usar `nextFundingTime` de `/fapi/v1/premiumIndex` para el timestamp exacto. No estimar desde los horarios fijos UTC. |

---

## Estrategias

| Fecha | Lección |
|---|---|
| Abr 2026 | **SHORT en pump — 4 pilares de entrada (versión refinada post-GUAUSDT):** (1) Precio ≥ 93% del pico (máx -7%), (2) RSI 1h >72 **O** RSI 15m >68 — al menos uno en sobrecompra, (3) Volumen 15m cayendo vs velas previas, (4) Funding >0.05% positivo. SL mínimo = entrada + 2×ATR. TS activa cuando estés claramente en ganancia (-8% desde entrada). Versión anterior exigía los dos RSI simultáneos >75/>70 — demasiado rígido para condiciones reales. |
| Abr 2026 | **Long rebote válido: RSI 15m ≤ 22 + funding positivo + volumen real.** ORDIUSDT cayó -26% con 1900M vol, RSI 15m tocó 21, funding +0.005%. Señal de entrada: RSI 15m cruza 35 + vela verde con >5M vol. Resultado: +$7.34 en ~30 min. |
| Abr 2026 | **Grid DOGE: CV 2.75% más lateral del top 25, pero ciclos cortos = ganancia menor.** $0.21/trade vs $0.28-0.30 esperado. Capital mejor aprovechado en SOL/ADA con más amplitud de rango. |
| Abr 2026 | **Grid geométrico vs aritmético: geométrico = % fijo entre niveles, aritmético = $ fijo.** Todos los grids implementados en este sistema son geométricos. La diferencia importa al calcular spacing y capital por nivel. |
| Abr 2026 | **BTC ventana 7d >5% es mejor trigger de shift que 14d >8%.** Backtest 2022–2026 con datos reales: ventana 7d detecta tendencias antes de que el precio alcance el límite del grid, reduce forced closes (46→37 en SOL) y duplica el capital final ($873k→$1.794M base SOL). Modelo definitivo: `scripts/backtest-pilar1.cjs`. |
| Abr 2026 | **La inyección mensual tiene efecto multiplicador desproporcionado.** $250/bot/mes = $22k total inyectado en 44 meses → genera ~$1.2M adicionales (57x sobre lo inyectado). Causa: el capital nuevo entra al bot activo y se compone junto con el capital base. Escenario final: $25k total invertido → $4.074M (163x). |
| Abr 2026 | **Meses con $0 ganancia y $0 pérdida = bot estuvo cerrado todo el mes.** Ocurre cuando hay forced close + mercado volátil impide reabrir. Ej: SOL enero 2024 (flash crash 3-ene a $85, bot inactivo hasta ~22-ene, febrero recuperó con $7,855 neto). No es error del modelo — es downtime real validado históricamente. |
| Abr 2026 | **Shift proactivo (shift cuando BTC >X% pero precio aún en zona media) no mejora resultados.** En 44 meses solo se activó 2 veces para SOL con threshold 10%. La razón: cuando BTC mueve 10% en 7 días, la altcoin ya llegó a los extremos del rango. El mecanismo proactivo era decorativo. Mantener solo shift reactivo (precio en 80%/20%). |
| May 2026 | **Protocolo overnight: Monitor tool es obligatorio antes de que el trader se duerma.** XNYUSDT (2026-05-03): el watcher estaba corriendo y emitió ALERT:TS_CASCADE:STEP2 a las 07:43 pero Claude nunca lo vio porque no había Monitor activo. Checklist antes de dormir: (1) watcher PM2 corriendo con --min-funding --ts3-price --qty, (2) Monitor tool activo en Claude Code con pattern `ALERT:TS_CASCADE\|ALERT:POSITION_CLOSED\|ALERT:FUNDING_CLOSE` sobre el proceso colibri-guard, (3) Claude confirma explícitamente "Monitor activo". Sin paso 2 y 3 el sistema es sordo. |
| May 2026 | **XNYUSDT: STEP2 del watcher es alerta, no ejecución — wick capturada por TS anterior en lugar de TS3.** Precio hizo spike a $0.006574 (+14.76% PnL) a las 07:43. El watcher emitió ALERT:TS_CASCADE:STEP2 correctamente pero nadie pudo colocar TS3. El rebote activó el TS2 (6% callback), que desde el nuevo mínimo tenía trigger ~$0.006968. Posición cerró con ~9-10% PnL vs ~12-13% que hubiera capturado un TS3 de 4%. **Conclusión: cuando el trader no está disponible, STEP2 debe ser autónomo — el watcher tiene que colocar el TS siguiente por su cuenta, no solo emitir alerta.** Pendiente en para-ingeniero.md. |
| May 2026 | **XNYUSDT: funding como señal de salida funciona — bajó de 0.052% a 0.023% en 1 hora durante el movimiento.** La presión bajista estructural (funding) y el movimiento de precio están correlacionados. El check `--min-funding` implementado en el watcher es válido como cierre de protección overnight. Si el funding cae a <0.01% mientras dormís, el edge del trade ya no existe. |
| May 2026 | **XNYUSDT: SL estructural (pico anterior) vs pump_high × 1.025 — diferencia crítica de R:R.** Primera configuración usó pump_high × 1.025 = $0.00941 (SL a 22% del entry, R:R 1.1:1). Corregido a pico anterior $0.00787 (SL a 2% del entry, R:R 3.5:1). El SL estructural siempre es el pico de resistencia más cercano, no un % fijo desde el pump high. |
| May 2026 | **LABUSDT: la vela roja del funding reset es la ventana de salida manual más clara.** Precio cayó -11% en la vela 15m exacta del reset (23:53 UTC). El trader tenía la posición en ganancia y la orden en pantalla pero no accionó. Regla: si estás despierto en el momento del reset y la vela 15m es roja con volumen real (>1x avg) → esa es la salida manual. No esperés el TS — el TS puede activarse en el rebote post-reset antes de que el precio retome la caída. |
| May 2026 | **Funding alto no garantiza caída inmediata — es presión estructural, no catalizador instantáneo.** LABUSDT tuvo funding 0.33% durante horas y el precio siguió subiendo porque nuevos longs reemplazaban a los que cerraban. El funding es condición necesaria para el short pero el detonante real es el reset + volumen de cierre masivo. Sin ambos juntos, el precio puede mantenerse o subir. |
| May 2026 | **Rebote post-funding reset es predecible: +5-8% típico.** Después del reset los longs restantes no cierran y nuevos compradores entran "barato". En LABUSDT: cayó a $2.07 en el reset y rebotó a $2.21 (+7%) en 15 minutos. Un TS con callback 6% se activa en ese rebote. Regla: post-funding usar callback ≥8% para dar margen al rebote sin cerrar prematuramente. |
| May 2026 | **Entrada sin ENTRY_SIGNAL del scanner = sizing obligatoriamente conservador.** LABUSDT Tipo B: entramos con $150 margen y SL a 10% = riesgo $103. La incomodidad psicológica llevó a cerrar en $28 en vez de dejar correr al TP $1.80 (~$80). Con $50 margen el riesgo hubiera sido $35 — manejable, sin presión emocional. Regla: sin señal limpia del scanner, máximo $50 margen independientemente de la convicción. |
| May 2026 | **Tipo B: el pump_high para el scanner debe ser el pico del rebote local, no el pico histórico.** Con pump_high=$4.11 (pico original de LABUSDT), zone=✗ para siempre durante el rebote a $2.76. El scanner dio score=2/10 todo el tiempo aunque funding=0.33% y vol=-93%. El flag `--pump-high` debe pasarse con el pico del rebote actual (ej: $2.76), no con el pump original. |
| May 2026 | **BUSDT −$21.47: remover el SL y cerrar a mano siempre sale peor.** Entrada SHORT avg $0.31081. SL estructural (pump_high × 1.025) fue removido manualmente. El precio subió +7.5% hasta $0.3341 y el trader cerró a mano 9 horas después. Resultado: pérdida máxima sin control vs pérdida acotada con SL. El motor Mantis NestJS coloca el SL por código inmediatamente al confirmar entrada — esto elimina el riesgo de decisión emocional en el momento de estrés. |
| Abr 2026 | **Esperar "bot frío" para compoundear reduce el resultado.** Backtest comparativo: compound $20 + condición precio 35%–65% del rango dio $1.758M combinado vs $1.798M con $50 sin condición. La causa: durante los rallies más rentables el precio se queda en 70%–90% del rango semanas enteras — la condición cold bloquea el reinvest justo cuando más crece el capital. Regla definitiva: reinvertir cada $50 sin importar la posición del precio ni si hay órdenes abiertas. |
