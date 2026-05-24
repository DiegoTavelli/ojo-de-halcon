# Reporte tecnico de mejora - Estrategia Colibri

Fecha: 2026-05-22
Alcance: solo estrategia Colibri. No analiza Ojo de Halcon ni Mantis.
Perspectiva: revision mixta de trading, gestion de riesgo e ingenieria de ejecucion.

---

## 1. Veredicto ejecutivo

Colibri evoluciono en una direccion correcta: ya no entra solo por toque de Bollinger/SMC, sino que espera agotamiento con RSI 15m y usa un acelerador 5m para detectar el giro en vivo. Ese cambio es conceptualmente fuerte porque ataca el problema mas comun de los sistemas mean reversion: confundir extension con continuacion.

El esquema actual tiene una buena base:

- SMC + BB dual produce la senal contextual.
- Filtros por simbolo reducen trades historicamente malos.
- RSI pattern 15m evita entrar mientras el movimiento sigue acelerando.
- Acelerador 5m permite entrar antes de que cierre toda la confirmacion 15m.
- TP/SL 1:1 mantiene simple el modelo y evita optimizar salidas prematuramente.
- Pressure bars y locks de SL reducen cola izquierda cuando el trade empieza mal.

Pero el sistema todavia no esta listo para optimizar parametros finos con confianza. La razon principal no es la estrategia, sino la medicion: los logs mezclan causas de cierre, hay duplicados, y hay outcomes cuyo nombre no coincide con el PnL real. Si se optimiza sobre esos datos sin normalizar, se corre riesgo de ajustar contra ruido operativo.

Conclusion practica: mantener los porcentajes actuales por ahora, mejorar instrumentacion, separar outcomes reales, y recien despues calibrar Path A/B, pressure threshold, BE y profit lock por simbolo.

---

## 2. Datos revisados

Fuentes locales revisadas:

- `docs/reporte-analisis-seguridad/reporte-01-05-2026.md`
- `docs/reporte-analisis-seguridad/roadmap-mejoras.md`
- `docs/equipo/agentes/colibri.md`
- `docs/modelos/colibri-smc-bb.md`
- `scripts/motor/data/colibri-params.json`
- `scripts/motor/data/live-operations/colibri/2026-05-18.json`
- `scripts/motor/data/live-operations/colibri/2026-05-19.json`
- `scripts/motor/data/live-operations/colibri/2026-05-20.json`
- `scripts/motor/data/live-operations/colibri/2026-05-21.json`
- `scripts/motor/data/live-operations/colibri/2026-05-22.json`
- `scripts/motor/data/live-operations/colibri/5m-snapshots/2026-05-22.json`
- `scripts/motor/data/live-operations/colibri/pressure/**`
- `scripts/motor/src/colibri/**`
- `scripts/motor/src/pressure-monitor/pressure-monitor.service.ts`
- `scripts/motor/src/colibri-guard/colibri-guard.service.ts`

Nota: el analisis deduplica trades por `source_file|symbol|direction|ts_open|entry`, porque se encontro al menos un trade repetido con mismo `ts_open` y cierre practicamente igual.

---

## 3. Estado operativo actual

Parametros actuales en `scripts/motor/data/colibri-params.json`:

| Parametro           |        Valor |
| ------------------- | -----------: |
| Capital por simbolo |     200 USDT |
| Leverage            |          10x |
| TP                  |         1.0% |
| SL                  |         1.0% |
|                     |              |
| TS callback         |         0.3% |
| Profit lock trigger | +0.8% precio |
| Profit lock floor   | +0.7% precio |

Comportamiento relevante en codigo:

- Pending RSI maximo: 30 minutos (`PENDING_MAX_MS`).
- Stale adverso de entrada: 1% contra la senal (`STALE_ADVERSE_PCT`).
- Confirmacion RSI 15m: minimo 5 puntos de giro desde extremo (`MIN_RSI_DECLINE`).
- Acelerador 5m:
  - Path A: tres velas 5m cerradas consecutivas en direccion esperada.
  - Path B: dos cerradas + vela fresca moviendose mas de 2 puntos RSI.
  - Volumen minimo: Path A >= 0.7x, Path B >= 1.0x.
- Break-even por `ColibriGuard`: `beEntryTriggerPct: 5.0`, que equivale a +0.5% precio con 10x.
- Profit lock por `PressureMonitor`: +0.8% precio mueve SL a +0.7% precio.
- Pressure exit: solo puede disparar si el precio ya esta 0.3% contra la entrada y `exitScore >= 5` o hay divergencia de volumen.

---

## 4. Lectura cuantitativa de los datos vivos

### 4.1 Resultado live deduplicado

Muestra revisada: 2026-05-18 a 2026-05-22.
Trades deduplicados: 32.
PnL total deduplicado: -42.38 USDT.

Por dia:

| Dia        | Trades |    PnL |
| ---------- | -----: | -----: |
| 2026-05-18 |      3 |  -3.59 |
| 2026-05-19 |      6 |  +0.96 |
| 2026-05-20 |      9 | +21.20 |
| 2026-05-21 |      9 | -72.08 |
| 2026-05-22 |      5 | +11.13 |

Lectura: el 2026-05-22 confirma que el mecanismo nuevo puede capturar buenos puntos de agotamiento, pero la muestra completa reciente no permite concluir edge robusto todavia.

### 4.2 Por simbolo

| Simbolo  | Trades |    PnL |
| -------- | -----: | -----: |
| NEARUSDT |      5 | +17.57 |
| AVAXUSDT |      7 |  +7.16 |
| DOTUSDT  |      8 | -17.29 |
| LINKUSDT |      4 | -22.87 |
| SOLUSDT  |      8 | -26.95 |

Lectura: NEAR y AVAX se comportaron mejor en esta muestra. SOL, LINK y DOT requieren mas cuidado antes de escalar. DOT tuvo buenos trades el 2026-05-22, pero sigue negativo en la ventana revisada.

### 4.3 Por direccion

| Direccion | Trades |    PnL | Wins |
| --------- | -----: | -----: | ---: |
| LONG      |      6 | +28.39 |    4 |
| SHORT     |     26 | -70.77 |    9 |

Lectura: aunque los shorts recientes fueron visualmente buenos, en la muestra live deduplicada los shorts cargan la perdida. Puede ser efecto de regimen, clustering de entradas simultaneas, calibracion por simbolo o problemas de etiquetado. No conviene concluir que "SHORT funciona" solo por las ultimas tres operaciones.

### 4.4 Por conviccion

| Conviccion | Trades |    PnL | PnL medio |
| ---------- | -----: | -----: | --------: |
| MEDIA      |     19 | -47.67 |     -2.65 |
| ALTA       |     13 |  +5.29 |     +0.44 |

Lectura: la conviccion ALTA si parece aportar filtro relativo. Una mejora inmediata podria ser operar solo ALTA durante la fase de validacion o reducir capital en MEDIA.

### 4.5 Por score

| Score | Trades |    PnL | PnL medio |
| ----- | -----: | -----: | --------: |
| 3     |      6 | -28.81 |     -5.76 |
| 4     |      7 | +13.06 |     +1.87 |
| 5     |     10 | -23.91 |     -2.39 |
| 6     |      3 |  -8.88 |     -2.96 |
| 7     |      4 |  +9.89 |     +3.30 |
| 8     |      1 |  +5.61 |     +5.61 |
| 9     |      1 |  -9.34 |     -9.34 |

Lectura: score 3 es claramente debil en esta muestra. Score 7+ mejora, salvo el caso aislado score 9 negativo. Recomendacion operativa: mientras se valida el nuevo RSI+5m, no escalar trades score 3; tratarlos como paper/log o capital minimo.

---

## 5. Analisis del acelerador 5m

Archivo revisado: `scripts/motor/data/live-operations/colibri/5m-snapshots/2026-05-22.json`.

Resumen:

| Metrica        | Valor |
| -------------- | ----: |
| Snapshots 5m   |   205 |
| Confirmados    |    34 |
| No confirmados |   171 |

Confirmados por path:

| Path | Confirmaciones | Volumen medio | Fresh gap medio |
| ---- | -------------: | ------------: | --------------: |
| A    |             25 |         1.87x |            2.29 |
| B    |              9 |         2.03x |            5.78 |

Confirmados por simbolo:

| Simbolo  | Snapshots | Confirmados |
| -------- | --------: | ----------: |
| DOTUSDT  |        81 |          12 |
| LINKUSDT |        26 |          10 |
| SOLUSDT  |        68 |           9 |
| AVAXUSDT |        30 |           3 |

Interpretacion:

Path A es mas estable porque usa tres velas cerradas. Path B es mas agresivo y puede ser muy valioso, porque captura el giro antes, pero al depender de vela fresca tiene riesgo de repintado intra-vela. El volumen promedio mayor en Path B es una buena senal, pero no alcanza: hay que medir MFE/MAE posterior por path.

Recomendacion: no eliminar Path B. Mantenerlo, pero registrarlo como categoria separada y aplicar restricciones extra:

- Path B solo con `volRatio >= 1.2` si el simbolo tiene historial de barridas.
- Path B no deberia operar si BTC 5m esta en extremo contrario al trade.
- Path B deberia tener capital reducido hasta tener al menos 50 cierres etiquetados por path.

---

## 6. Analisis del pressure monitor

Archivos revisados: `scripts/motor/data/live-operations/colibri/pressure/**`.

Diseno actual:

- Calcula net pressure con taker buy volume vs sell volume.
- Calcula volumen relativo contra baseline inicial.
- Evalua presion adversa en ventana reciente.
- Solo considera salida si el trade ya esta 0.3% en contra.
- Cierra si `exitScore >= 5` o hay divergencia fuerte de volumen.

Hallazgos:

| Outcome del archivo pressure | Cantidad | Max score promedio |
| ---------------------------- | -------: | -----------------: |
| PRESSURE_EXIT                |       10 |               4.24 |
| SL_HIT                       |        4 |               3.53 |
| RECONCILER                   |        3 |               0.70 |
| TP_HIT                       |        4 |               1.13 |

Casos destacados por max score:

| Archivo                               | Max score | Outcome       |
| ------------------------------------- | --------: | ------------- |
| 2026-05-20-DOTUSDT-SHORT-1.247.jsonl  |     20.40 | PRESSURE_EXIT |
| 2026-05-20-AVAXUSDT-LONG-9.085.jsonl  |     10.23 | SL_HIT        |
| 2026-05-20-AVAXUSDT-SHORT-9.174.jsonl |      5.74 | PRESSURE_EXIT |
| 2026-05-20-SOLUSDT-SHORT-85.52.jsonl  |      5.40 | PRESSURE_EXIT |
| 2026-05-22-DOTUSDT-SHORT-1.303.jsonl  |      4.76 | PRESSURE_EXIT |

Interpretacion:

El mecanismo tiene logica de trading valida: si una operacion mean reversion no revierte y aparece flujo agresivo contrario, salir antes del SL completo es correcto. Pero hoy el outcome `PRESSURE_EXIT` puede estar mezclando salidas originadas por pressure bars y salidas originadas por `RsiTrendWatcher`, porque ambos llaman a `onPressureExit`. Eso impide saber si el modulo pressure realmente esta aportando edge.

Recomendacion tecnica:

- Separar `onPressureExit` y `onRsiTrendExit`.
- Guardar `exit_trigger_module`.
- Guardar `exit_reason_raw`.
- Guardar `exit_score_at_close`.
- Guardar `in_loss_zone_at_close`.
- Guardar `vol_divergence_at_close`.

Sin esa separacion, no se puede calibrar `EXIT_SCORE_THRESHOLD`.

---

## 7. Problemas criticos de instrumentacion

### 7.1 Outcomes inconsistentes

Se observaron casos donde el nombre del outcome no coincide con el PnL:

- `TP_HIT` con PnL negativo.
- `SL_HIT` con PnL positivo.
- `RECONCILER` usado como cierre final sin causa economica clara.
- `PRESSURE_EXIT` usado como categoria generica de salida anticipada.

Esto no significa que la operacion real este mal; significa que la clasificacion no sirve aun para optimizar.

Accion recomendada:

Separar dos campos:

```json
{
  "exit_source": "binance|colibri_guard|pressure|rsi_trend|reconciler|manual",
  "exit_class": "tp|sl|breakeven|profit_lock|early_loss_cut|manual|unknown"
}
```

### 7.2 Falta un `trade_id` unico

Hoy el analisis tiene que deduplicar por combinacion de campos. Eso es fragil. Un trade deberia tener el mismo ID desde:

1. Senal BB+SMC.
2. Pending RSI 15m.
3. Snapshots 5m.
4. Ejecucion de orden.
5. Pressure log.
6. ColibriGuard.
7. Cierre final.

Formato sugerido:

```text
COLIBRI-20260522-DOTUSDT-SHORT-133108-001
```

### 7.3 Faltan metricas de excursion

Para mejorar triggers y salidas, PnL final no alcanza. Hay que registrar:

- `mfe_pct`: max favorable excursion.
- `mae_pct`: max adverse excursion.
- `time_to_mfe_sec`.
- `time_to_mae_sec`.
- `time_to_exit_sec`.
- `price_path_after_entry`: resumen 1m o 5m.

Estas metricas responderian preguntas clave:

- Path B entra mejor o solo entra mas temprano?
- El BE en +0.5% salva trades o corta ganadores?
- El profit lock 0.8/0.7 protege ganancias o reduce TP innecesariamente?
- Pressure exit evita SL completo o cierra justo antes de rebotes?

---

## 8. Recomendaciones de mejora de trigger

### 8.1 Mantener RSI 15m + 5m como nucleo

El concepto es bueno: no entrar al primer toque, esperar agotamiento.

No recomiendo volver a una entrada puramente BB+SMC. La mejora de arquitectura esta precisamente en que el sistema queda en espera y entra solo si el RSI confirma agotamiento.

### 8.2 Reducir o bloquear score 3

En la muestra live, score 3 tuvo PnL -28.81 en 6 trades. No es suficiente para una conclusion estadistica definitiva, pero si suficiente para una regla prudente durante forward test.

Propuesta:

- Score 3: paper/log only o capital minimo.
- Score 4-5: capital normal solo si Path A confirma.
- Score 6+: capital normal.
- Score 7+: permitir Path B si pasa filtros extra.

### 8.3 Diferenciar Path A y Path B en la decision final

Path A y B no deberian tener el mismo riesgo.

Propuesta:

| Condicion                         | Accion                           |
| --------------------------------- | -------------------------------- |
| Path A + score >= threshold       | Entrar normal                    |
| Path B + score alto + vol >= 1.2x | Entrar normal o 75% capital      |
| Path B + score medio              | Entrar reducido o esperar cierre |
| Path B + BTC 5m extremo contrario | No entrar                        |

### 8.4 Agregar filtro de correlacion macro intra-minuto

El bot opera altcoins muy correlacionadas con BTC. Para SHORT, si BTC 5m ya esta extremadamente vendido, puede venir rebote y barrer shorts de alts. Para LONG, si BTC 5m esta extremadamente comprado, puede venir descarga.

Regla simple:

- SHORT altcoin: si `btcRsi5m < 35`, exigir Path A o score alto.
- LONG altcoin: si `btcRsi5m > 65`, exigir Path A o score alto.
- Si BTC 5m cruza violentamente contra el trade en los primeros 3 minutos, activar warning.

### 8.5 Controlar entradas simultaneas

El sistema puede tomar varios shorts al mismo tiempo. Eso multiplica riesgo de la misma idea macro, no diversifica.

Propuesta:

- Max 2 posiciones Colibri simultaneas.
- Max 1 posicion si todas son misma direccion y BTC esta en giro.
- Si hay 2 posiciones abiertas y aparece tercera senal, aceptar solo si score >= 7 y simbolo no esta altamente correlacionado con las otras en ese momento.

---

## 9. Recomendaciones de mejora de salida

### 9.1 No cambiar TP/SL 1% todavia

El 1:1 esta alineado con la documentacion y con la idea de scalping mean reversion. Cambiar TP a 1.2% o SL a 0.8% ahora seria prematuro.

Mantener:

- TP 1%.
- SL 1%.
- Capital actual mientras se valida.

Solo cambiar tras medir MFE/MAE por path y simbolo.

### 9.2 Evaluar BE +0.5% como experimento, no como dogma

El BE a +0.5% precio protege mucho, pero puede cortar trades que necesitan respirar antes de llegar al 1%.

No recomiendo quitarlo. Recomiendo medirlo con contrafactual:

- Si BE se activo y luego cerro en BE, registrar si el precio despues habria llegado a TP.
- Si BE se activo y luego cerro en BE, registrar si evito volver a SL.
- Si BE se activo y luego el trade fue TP, registrar si agrego valor o fue irrelevante.

Posible ajuste futuro:

- Path A fuerte: BE en +0.5%.
- Path B agresivo: BE en +0.4% o salida parcial.
- Score alto y volumen fuerte: BE en +0.6% para dejar mas aire.

Pero esto requiere datos.

### 9.3 Profit lock 0.8/0.7 es bueno, pero debe registrarse mejor

Mover SL a +0.7% cuando el precio toca +0.8% tiene sentido: cuando el trade ya recorrio 80% del TP, no deberia volver a perdida.

Riesgo: en activos con microestructura ruidosa, un lock muy pegado puede cerrar justo antes del TP.

Medicion necesaria:

- Cuantos `PROFIT_LOCK_HIT` ocurren?
- Cuantos luego habrian llegado a TP?
- Cuantos evitaron una vuelta a BE o perdida?

### 9.4 Separar pressure exit de RSI trend exit

Hoy ambos pueden cerrar via el mismo callback. Para trading, no son lo mismo:

- Pressure exit = flujo agresivo contrario en 1m.
- RSI trend exit = momentum 15m vuelve contra la posicion.

Son dos hipotesis distintas. Deben tener outcomes distintos:

- `PRESSURE_EXIT`
- `RSI_TREND_EXIT`

### 9.5 Calibrar pressure por simbolo

`EXIT_SCORE_THRESHOLD = 5` es global. Eso puede ser correcto para un simbolo y demasiado estricto/flexible para otro.

Propuesta:

```json
{
  "SOLUSDT": { "pressure_exit_score": 5.0, "loss_zone_pct": 0.3 },
  "DOTUSDT": { "pressure_exit_score": 4.5, "loss_zone_pct": 0.3 },
  "LINKUSDT": { "pressure_exit_score": 5.5, "loss_zone_pct": 0.35 },
  "AVAXUSDT": { "pressure_exit_score": 5.0, "loss_zone_pct": 0.3 }
}
```

No aplicar estos numeros directamente; son estructura sugerida. La calibracion debe salir de los JSONL.

---

## 10. Recomendaciones de arquitectura

### 10.1 Crear un `colibri-trade-events.jsonl`

Un evento por linea:

```json
{"trade_id":"...","ts":"...","event":"SIGNAL","symbol":"DOTUSDT","direction":"SHORT","score":5}
{"trade_id":"...","ts":"...","event":"PENDING_ENQUEUE","reason":"rsi neutral"}
{"trade_id":"...","ts":"...","event":"5M_CONFIRM","path":"A","volRatio":1.56}
{"trade_id":"...","ts":"...","event":"ORDER_FILLED","entry":1.336,"qty":1495.8}
{"trade_id":"...","ts":"...","event":"SL_MOVED_BE","price":1.336}
{"trade_id":"...","ts":"...","event":"CLOSE","exit_source":"binance","exit_class":"tp","pnl":7.98}
```

Esto permitiria reconstruir cada trade sin deduplicar manualmente.

### 10.2 Agregar campos al live op diario

Campos recomendados:

```json
{
  "trade_id": "...",
  "entry_trigger": "RSI_15M|5M_A|5M_B",
  "exit_source": "colibri_guard|pressure|rsi_trend|reconciler|binance",
  "exit_class": "tp|sl|be|profit_lock|early_exit|unknown",
  "mfe_pct": 0.82,
  "mae_pct": -0.21,
  "be_moved": true,
  "profit_lock_moved": false,
  "pressure_exit_score": 4.76,
  "rsi_exit_delta": null,
  "simultaneous_positions": 3
}
```

### 10.3 Crear reporte automatico diario

Cada dia al cierre:

- Trades reales deduplicados.
- PnL por simbolo.
- PnL por path.
- PnL por score.
- PnL por conviction.
- PnL por hora UTC.
- MFE/MAE promedio por path.
- Conteo de salidas por modulo.
- Trades donde outcome no coincide con signo del PnL.

Esto le dara al ingeniero un dashboard de calibracion real.

---

## 11. Plan de implementacion priorizado

### Prioridad 1 - Higiene de datos

1. Agregar `trade_id` unico.
2. Separar `exit_source` y `exit_class`.
3. Separar `PRESSURE_EXIT` de `RSI_TREND_EXIT`.
4. Evitar duplicados en appendLiveOp.
5. Agregar validacion: si `outcome=TP_HIT` y `pnl_usd < 0`, marcar `classification_warning`.

### Prioridad 2 - Metricas para optimizar

1. Registrar `entry_trigger`: `15M`, `5M_A`, `5M_B`.
2. Registrar MFE/MAE 1m o 5m hasta cierre.
3. Registrar si BE/profit lock se movieron.
4. Registrar pressure score al cierre.

### Prioridad 3 - Reglas prudentes mientras se junta muestra

1. Score 3: no operar real o capital reducido.
2. Conviccion MEDIA: capital reducido si el trade es Path B.
3. Max 2 posiciones simultaneas.
4. Max 1 posicion si misma direccion y BTC 5m esta en extremo.

### Prioridad 4 - Calibracion posterior

Despues de 50-100 trades limpios:

1. Comparar Path A vs Path B.
2. Comparar BE +0.4, +0.5, +0.6.
3. Comparar profit lock 0.8/0.7 vs 0.85/0.7.
4. Calibrar pressure threshold por simbolo.
5. Evaluar si LINK y SOL requieren restricciones adicionales.

---

## 12. Reglas concretas sugeridas para forward test

Durante las proximas 2 semanas o 50 trades limpios:

| Situacion                         | Accion                                               |
| --------------------------------- | ---------------------------------------------------- |
| Score 3                           | Paper/log only                                       |
| Score 4-5 + Path A                | Operar normal                                        |
| Score 4-5 + Path B                | 50% capital                                          |
| Score >= 7 + Path B + vol >= 1.2x | Operar normal                                        |
| 2 posiciones abiertas             | No abrir tercera salvo score >= 7                    |
| BTC 5m extremo contra el trade    | Exigir Path A o skip                                 |
| Outcome y PnL no coinciden        | Marcar warning, no usar para optimizacion automatica |

---

## 13. Opinion tecnica final

La mejora reciente mas importante no es haber ganado tres trades seguidos; es haber cambiado la arquitectura de entrada para esperar agotamiento real. Eso si es una mejora estructural.

El sistema ahora se parece mas a un trader que espera confirmacion y menos a un bot que compra/vende un indicador. Esa es la direccion correcta.

El punto debil actual es que el sistema todavia no sabe explicar con precision por que gano o perdio cada trade. Antes de tocar TP/SL, pressure threshold o Path B, hay que lograr que cada cierre quede clasificado sin ambiguedad. Cuando eso este limpio, Colibri va a poder mejorar por datos reales y no por intuicion despues de una racha.

Recomendacion principal: mantener la estrategia activa con capital controlado, endurecer la entrada de trades debiles, y dedicar la proxima iteracion de ingenieria a telemetria y etiquetado. Esa es la mejora con mayor retorno esperado.
