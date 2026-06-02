# Lab Visual — EMA+BB Scanner  
*Sesión de validación: 2026-06-01*  
*Símbolos analizados: AVAX, APT, NEAR, SOL (15m)*

---

## Estado actual del indicador (v2-experimental)

```
Overlay: ema-pullback-v2-experimental-overlay.pine
Panel:   ema-pullback-v2-experimental-panel.pine
Estable: ema-pullback-scanner-v1.pine  ← NO tocar
```

### Componentes activos

| Componente | Qué hace | Estado |
|---|---|---|
| EMA 20 coloreada | Dirección local (rojo/verde/gris) | ✅ validado |
| EMA 50 | Contexto macro (E50↑/↓) | ✅ útil como filtro |
| BB 2σ | Rango normal (95% de cierres) | ✅ referencia de nivel |
| BB 3σ fill | Zona de sobre-extensión extrema | ✅ validado como reversal |
| CI(14) background | Verde=trending / gris=lateral | ✅ crítico, sin CI no hay edge |
| Fondo EMA align | Rojo tenue=macro↓, teal=macro↑ | ✅ contexto, no señal |
| Fondo squeeze | Amarillo cuando BBW% bajo | ✅ informativo |
| ▲▼ squeeze dir | Verde=slope↑ / Rojo=slope↓ | 🔄 validando |
| ●/◆ señales EMA | Score 3-5 con origen+ATR+vol | 🔄 validando |
| ATR zones EMA | Líneas punteadas ±0.5 y ±1×ATR | 🔄 validando |

### Panel

| Indicador | Color | Qué mide |
|---|---|---|
| CI(14) | Verde/naranja/gris grueso | Régimen trending/transición/lateral |
| BBW% hist | Amarillo fill | Percentil squeeze relativo al historial |
| BBW/ATR norm | Blanco grueso | Squeeze universal (< 20×scale = squeeze) |
| %B | Aqua | Posición del precio en BB 2σ |
| Vol ratio | Violeta | Vol del pullback (< 50 = vol bajo = score +) |

---

## Evolución del indicador en esta sesión

```
v1 → análisis de literatura + backtest (ya documentado en backtest-plan.md)
v2-exp iteración 1: BB Dual source=open (resultado: bandas casi idénticas, descartado)
v2-exp iteración 2: BB 2σ + 3σ (mult distinto, mismo base) → fill naranja entre ellas
v2-exp iteración 3: ATR-based EMA proximity (reemplaza tolerancia fija 0.8%)
v2-exp iteración 4: Origen del pullback (precio vino de banda 2σ en N barras previas)
v2-exp iteración 5: Squeeze direccional ▲▼ por EMA slope (verde/rojo/gris)
v2-exp iteración 6: 1.5× wide zone cuando >10 velas en tendencia (captura mega-trends)
v2-exp iteración 7: StochRSI y EMA slope line en panel → descartados por ruido
```

**Panel — métricas validadas como útiles:**
- CI(14): crítico para régimen — sin CI no hay edge demostrado
- BBW% percentil: squeeze relativo al historial del símbolo
- BBW/ATR norm (blanco): squeeze universal comparable entre símbolos — `<2.0` = squeeze real
- %B ×100: posición del precio en las bandas
- Vol ratio ×50: vol bajo en pullback = score 4 — pendiente de validar outcome

---

## Hallazgos validados visualmente

### 1. Squeeze → Expansión precede TODOS los movimientos (confirmado en 4 símbolos)

```
AVAX (2 semanas): 100% de movimientos >2% tuvieron squeeze previo
APT  (2 semanas): 100% ídem — squeezes más cortos y frecuentes
NEAR (2 semanas): 100% ídem — squeezes antes de mega-trends (+20-30%)
SOL  (2 semanas): confirmado, directional arrows funcionando
```

El ▲ aparece **1-4 velas antes** de que el EMA cambie de color.
Esta es la señal más temprana del sistema.

### 2. BB 3σ como nivel estructural extremo

Confirmado en todos los símbolos. Cuando el precio toca la banda 3σ:
- NEAR $3.00 → tocó 3σ upper → reversión inmediata
- AVAX $9.00 mínimo → tocó 3σ lower → rebote
- APT $0.92 mínimo → tocó 3σ lower → rebote

**Regla validada:** precio en zona 2σ-3σ = sobre-extensión → filtro de calidad para señales counter-trend BB.

### 3. CI es el filtro crítico — sin él no hay edge

```
Squeeze sin CI<42 → movimiento pequeño o bidireccional (ruido)
Squeeze con CI<42 → movimiento direccional significativo
```

APT fue el caso más claro: muchos squeezes, pero solo los que tenían fondo verde (CI<42) generaron movimientos reales.

### 4. EMA 50 como filtro macro (observación, no veto)

- Señales SHORT con E50↓ → más confiables
- Señales LONG con E50↑ → más confiables
- Señales contra el E50 → más ruido, pero no vetadas

### 5. Señales ● (origen confirmado) — en validación

Con la actualización ATR+origen, empezaron a aparecer señales LONG en SOL (imagen 3, círculos verdes en $83). Esto es nuevo — la versión anterior no las generaba.  
**Pendiente:** confirmar que esos LONG tenían buenos outcomes vs los ◆ (sin origen).

---

## Análisis visual por símbolo (sesión 2026-06-01)

### AVAX 15m — May 18 a Jun 1 (5 imágenes)
- Movimientos más limpios y sostenidos de los 4 símbolos
- Squeeze→expansión predecible: ciclo de 15-25 velas
- 3σ como nivel estructural: $9.00 mínimo tocó 3σ lower → rebote; $9.50 pico tocó 3σ upper → reversión
- SHORT signals (rojos) en posiciones correctas en todas las imágenes
- BBW/ATR se mueve en rango 2-4 (normal); cuando cae <2 → squeeze real confirmado
- **Conclusión:** símbolo estrella del sistema, señales más confiables

### APT 15m — May 17 a Jun 1 (3 imágenes)
- Alta volatilidad: squeezes cortos (5-10 velas), expansiones rápidas
- La banda 3σ fue tocada en el pico de $1.10 (May 24) → reversión inmediata
- Sin señales LONG durante el pump $0.96→$1.10: demasiado rápido para que CI baje de 42
- SHORT signals aparecen raramente pero en posiciones correctas (validado visualmente)
- Muchos ▲▼ en transición antes del CI fix → ahora más limpio con slope-only
- **Conclusión:** SHORT only validado visualmente, baja frecuencia, CI es crítico

### NEAR 15m — May 17 a Jun 2 (5 imágenes)
- Mega-trends: +85% en el período analizado ($1.42→$3.00 con correcciones)
- Squeeze precede TODOS los movimientos grandes — 100% en 5 imágenes
- 3σ tocado en el pico de $3.00 → reversión inmediata (caso más claro de todos)
- El sistema EMA NO generó señales LONG durante los mega-trends: precio nunca se acercó
  suficientemente al EMA mientras CI<42 (movimientos demasiado rápidos)
- Con directional ▲▼: los ▲ verdes durante los uptrends son la señal usable de NEAR
- **Conclusión:** usar ▲ verde como señal de alerta, no el ● para NEAR en tendencias fuertes

### SOL 15m — May 9 a Jun 2 (13 imágenes en total)
- Símbolo más bidireccional: alterna subidas y bajadas en rangos de 5-15%
- Con directional ▲▼ (slope-only): dramática reducción de neutrales, señales claras
- LONG ●5 aparecen en bounces correctos (May 22, May 25, May 26)
- SHORT ▼ antes de caídas aunque con algunos falsos en zona de transición
- Problema: múltiples señales consecutivas en la misma tendencia (3-4 ▼ seguidos)
  → en producción: tomar solo la primera señal de cada secuencia
- **Conclusión:** sistema funciona pero requiere filtro de "primera señal del bloque"

---

## Diferencias por símbolo

| Símbolo | Carácter | Frecuencia ▲▼ | Señales ● | Observación |
|---|---|---|---|---|
| AVAX | Movimientos limpios y sostenidos | Media | Media-alta | Mejor símbolo para el sistema |
| APT | Alta volatilidad, cortos | Alta | Baja | CI crítico, SHORT only validado |
| NEAR | Mega-trends, momentum fuerte | Media | Baja (LONG gap) | Señales EMA no capturan pumps rápidos |
| SOL | Movimientos medios, bidireccional | Media | Media | Mix de direcciones, útil con E50 |

---

## Problemas identificados

### P1 — NEAR/APT: pumps rápidos no capturados por señal EMA
El sistema EMA necesita 5+ velas + CI<42 para confirmar. Los pumps de 5-8 velas (APT, NEAR) terminan antes de que el CI baje de 42. El ▲ llega tarde.

**Solución parcial:** reducir min_bars a 3 para símbolos trending. Pendiente de validar.

### P2 — Neutral triangles (resuelto en overlay limpio)
Usando solo EMA slope para dirección (sin requerir alignment), los neutrales se reducen significativamente.

### P3 — Zona ATR demasiado estrecha en tendencias fuertes
Con ema_atr_wide=1.0, muchos pullbacks válidos quedan fuera. La ampliación a 1.5× cuando hay >10 velas ayuda.

---

## Lo que NO validamos aún

| Hipótesis | Estado | Siguiente paso |
|---|---|---|
| Origin filter mejora WR | Observación visual | Contar ●(origen) vs ◆(sin origen) en trades disponibles |
| 3σ como trigger de señal BB counter-trend | Parcial | Integrar en scanner BB existente |
| Double squeeze (inner+outer) = señal más fuerte | Pendiente | Validar en imágenes con panel |
| Vol bajo en pullback = score | Pendiente | Ver línea violeta vs outcome |
| BB Dual (open source) vs BB estándar | Descartado | La diferencia visual era mínima con same mult |

---

## Próxima iteración

**Validación prioritaria:** el *origin filter* aplicado al scanner de producción BB.

Actualmente en producción el scanner BB detecta toques de banda pero no chequea si el origen fue una extensión opuesta. Agregar ese chequeo podría mejorar el WR del BB scanner existente sin cambiar la arquitectura.

**Pregunta clave para las próximas imágenes:**
> Cuando aparece un ◆ (sin origen) vs un ● (con origen), ¿el precio post-señal fue en la dirección esperada? ¿Los ◆ fallan más?

---

## Backtest comparativo T1/T2/T3 — resultados (2026-06-01)

Script: `scripts/backtesting/pilar2-direccional/ema-bb-compare/ema-bb-cascade-v1-2026-06.cjs`
Período: ~62 días 15m | TP1%/SL1% | Cooldown 3v | Base: CI<42 + EMA slope

### Resultados T1 (squeeze expansion) — el único con estadística real

| Símbolo | Config | N | WR | PnL |
|---|---|---|---|---|
| AVAX | pure | 28 | 51.9% | +1% |
| AVAX | +E50 | 18 | 35.3% | -5% |
| SOL | pure | 31 | 55.6% | +3% |
| SOL | +E50 | 20 | 64.7% | +5% |
| APT | pure | 28 | 63.0% | +7% |
| APT | +E50 | 17 | 56.3% | +2% |
| NEAR | pure | 15 | 28.6% | -6% |

T2 (BB touch+rechazo) y T3 (EMA pullback): 0-2 señales por símbolo — sin estadística.
T3 confirma visualmente lo que veíamos: las señales llegan tarde o no llegan.

### Conclusiones del backtest

1. **T1 pure es la config base.** E50 es símbolo-dependiente (ayuda SOL, destruye AVAX y APT) — no es filtro universal.
2. **NEAR en 62 días no es representativo.** El período tuvo un pump +85% que contamina los resultados. Necesita período más largo para evaluar limpio.
3. **Origin filter elimina sample size sin mejora consistente de WR.** Descartado como filtro automático.
4. **T2/T3 tienen frecuencia demasiado baja** para operar de forma autónoma. T3 como timing dentro de T1 podría tener sentido, no como trigger independiente.

### Próximo paso acordado

Correr T1 sobre datos locales (~13 meses) en lugar de 62 días:
- Archivos disponibles: `colibri/sim/data/SOLUSDT-15m.json`, `AVAXUSDT-15m.json`, `NEARUSDT-15m.json`
- Período: 2025-04-30 → 2026-05-24 (37.000+ velas por símbolo)
- No bajar más velas — los datos ya están localmente

---

## Reflexión de arquitectura — capa setup vs capa timing (2026-06-01)

**Pregunta:** ¿Los mecanismos actuales del engine (RSI 1m, M1/M2/M3, M1 Early) se adaptan si cambia el trigger de detección?

**Respuesta:** Sí — son capas independientes con responsabilidades distintas:

```
[Capa nueva — setup]   Squeeze expansion + CI<42 + EMA slope
                       → "el mercado tiene condiciones para moverse"

[Capa actual — timing] Engine RSI + M1/M2/M3 → "este es el momento exacto de entrar"
```

El engine actual resuelve *cuándo* ejecutar dentro de un setup ya detectado.
Lo que desarrollamos aquí resuelve *si* hay setup. Son complementarios.

**Nota sobre M1 Early:** cuando el setup tiene score alto (squeeze de calidad + CI bajo + EMA slope confirmado), M1 Early podría estar sobrando o dañando — entra antes de que el movimiento tenga estructura. A revisar con datos, no antes de tenerlos.

**Regla de trabajo establecida:** esto es laboratorio. No hay decisión de mover a producción hasta que lo decida Diego explícitamente. El objetivo ahora es pulir el instrumento, no apurarlo.

---

*Creado: 2026-06-01 — lab visual en progreso*
*Actualizado: 2026-06-02 — v4 validada visualmente, investigación multi-TF completada*

---

## T1 Quality Score — resultados (2026-06-01)

Script: `scripts/backtesting/pilar2-direccional/ema-bb-compare/ema-bb-t1-score-v3-2026-06.cjs`
PineScript: `docs/pinescript-code/ema-scanner/v3-t1-quality/` (overlay + panel)
Período: 2025-04-30 → 2026-05-24 (~13 meses, 37k velas 15m) | TP1%/SL1% | Cooldown 3v

### Score T1 — definición

Prerequisito base (igual que T1 pure): squeeze expansion + CI<42 + EMA slope.
Sobre esa base, cada condición suma 1 punto (máx 3):

| Dimensión | Condición | Hipótesis |
|---|---|---|
| CI fuerte | CI < 35 en momento de expansión | Trending real, no borderline |
| Duración | Squeeze activo ≥ 5 velas antes de expandir | Más energía acumulada |
| Vol expansión | Vol en la vela de expansión > 1.2× promedio | Breakout real, no falso |

### Resultados por símbolo y score mínimo

**SOLUSDT** (183 señales base)

| Filtro | N | WR | PnL |
|---|---|---|---|
| score ≥0 (todo) | 183 | 45.8% | -15% |
| score ≥1 | 171 | 46.1% | -13% |
| score ≥2 | 110 | 46.2% | -8% |
| score = 3 | 20 | 33.3% | -6% |

**AVAXUSDT** (224 señales base)

| Filtro | N | WR | PnL |
|---|---|---|---|
| score ≥0 (todo) | 224 | 53.2% | +14% |
| score ≥1 | 211 | 53.9% | +16% |
| score ≥2 | 139 | 55.5% | +15% |
| score = 3 | 24 | 52.2% | +1% |

**NEARUSDT** (132 señales base)

| Filtro | N | WR | PnL |
|---|---|---|---|
| score ≥0 (todo) | 132 | 47.3% | -7% |
| score ≥1 | 117 | 50.0% | 0% |
| score ≥2 | 68 | 45.6% | -6% |
| score = 3 | 10 | 60.0% | +2% |

### Desglose por dimensión individual

| Dimensión | AVAX WR | AVAX PnL | SOL WR | SOL PnL | NEAR WR | NEAR PnL |
|---|---|---|---|---|---|---|
| CI<35 solo | 56.0% | +6% | 47.9% | -2% | 45.5% | -2% |
| dur≥5v solo | 54.3% | +13% | 44.3% | -13% | 43.9% | -10% |
| vol>1.2x solo | 53.9% | +13% | 45.2% | -12% | **54.4%** | **+8%** |

### Hallazgos

1. **AVAX es el único símbolo con edge en T1 puro.** Score ≥2 mejora levemente WR (55.5%) manteniendo muestra grande (139 trades). El score máximo (3) no agrega — con 24 trades, muestra insuficiente.

2. **SOL no tiene edge en T1 bajo ninguna combinación de score.** El score=3 empeora (33.3%). T1 no es el trigger correcto para SOL o el período no es representativo.

3. **En NEAR, vol>1.2x es la dimensión que aporta** (54.4% / +8%, 90 trades). Las otras dos dimensiones dañan. El score combinado no captura esto porque promedia con dimensiones que no ayudan.

4. **Duración del squeeze ≥5v no predice mejor expansión en ningún símbolo.** Daña SOL (-1.5% WR) y NEAR (-3.4% WR). La hipótesis de "más energía acumulada" no se sostiene con estos datos.

5. **CI<35 es la dimensión más consistente** — suma WR en AVAX (+2.8%) y SOL (+2.1%), aunque con muestras más chicas.

6. **El score combinado 0+1+2 no es universal.** Cada símbolo responde a dimensiones distintas — no hay un score que funcione para los tres.

### Conclusión de esta iteración

El camino del score combinado no es la palanca correcta para universalizar T1.
La señal más interesante: **vol en expansión para NEAR** y **CI<35 para AVAX** como filtros independientes, no combinados.

Próxima exploración pendiente: desagregar SHORT vs LONG por símbolo — la dirección puede ser donde está el edge real oculto.

---

## Validación visual v4 — AVAX 15m (2026-06-02)

PineScript: `docs/pinescript-code/ema-scanner/v4-bb-kc-macd/`
Período validado: May 20 → Jun 2 (7 imágenes, ~13 días)

### Nuevas piezas incorporadas en v4

| Componente | Descripción | Veredicto visual |
|---|---|---|
| KC (Keltner Channel) | Líneas azules stepline — BB dentro = squeeze TTM | ✅ funciona como gate más preciso |
| Squeeze TTM | Fill azul entre BB y KC cuando comprimido | ✅ visible y claro |
| SQZ ON/OFF dots | Puntos azul/amarillo en panel al activar/liberar | ✅ útil como referencia |
| MACD histogram | Barras verde/rojo de fuerza del impulso | ⚠️ invisible — tapado por BBW fill |
| BBW% fill | Fill amarillo del panel | ❌ demasiado dominante, tapa el MACD |

### Hallazgos v4

1. **KC como gate funciona** — Image 7: CI=47.3 (>42), squeeze liberado pero sin señal. El sistema correctamente no dispara en régimen lateral. El KC + CI juntos son mejores que BBW% solo.

2. **El fill blanco BB interior sobra** — con KC en el overlay, el espacio está definido por BB+KC. El fill entre las 2σ no aporta. Las **líneas** 2σ sí se mantienen como niveles de precio. Las 3σ naranjas se mantienen (extremo estructural validado).

3. **MACD invisible en panel** — el BBW% fill amarillo cubre el histogram. Necesita panel propio o BBW% como línea sin fill para que el MACD sea legible.

4. **Triangles T1 bien posicionados** — ▲ verde en May 21 (~9.35), May 26 (~9.25), Jun 1 (~9.25) — todos precedieron movimientos reales. La frecuencia es baja pero la calidad parece buena.

5. **Ciclo de squeeze claro en AVAX** — duración 8-15 velas típica antes de expansión. Más largo que APT (3-5v) y más corto que SOL en tendencias fuertes. AVAX tiene el ritmo más regular.

### Cambios pendientes para v5

- Sacar fill blanco interior BB (mantener solo líneas 2σ y fill 3σ naranja)
- MACD en panel separado o BBW% como línea sin fill
- Evaluar si el MACD 1h como bias tiene más sentido que el MACD 15m como señal

---

## Investigación multi-timeframe — instrumento por TF (2026-06-02)

### El problema central

El MACD en 15m tiene el mismo problema que el CI: necesita ~26 velas para estabilizarse.
En 15m eso son 6.5 horas de datos solo para el slow EMA. En una sesión de trading de 3-4h,
el MACD 15m está constantemente en warmup. Eso explica visualmente por qué el histogram
se ve "plano" en las imágenes — no tuvo tiempo de desarrollarse.

### Qué TF es el natural para cada instrumento

| Instrumento | TF óptimo | Por qué | Rol en el sistema |
|---|---|---|---|
| CI(14) | 15m | Detecta régimen local — necesita velas frescas | Gate de régimen (ya implementado) |
| Squeeze TTM (BB+KC) | 15m | Volatilidad local — la expansión es un evento de corto plazo | Trigger T1 (ya implementado) |
| EMA slope | 15m | Dirección local del momentum | Confirmación de dirección (ya implementado) |
| MACD histogram | **1h** | Necesita 26 velas slow — en 1h eso son 26 horas, ciclo completo. En 15m se queda corto | **Bias de fuerza macro** |
| EMA 50 | **1h** | Contexto estructural — en 15m cambia demasiado rápido | Filtro macro de dirección |
| RSI | 15m | Zona de pullback — necesita reactividad local | Timing de entrada (ya en modelo) |
| Volumen | 15m | Confirmación inmediata de breakout | Score de calidad T1 |

### La idea que surge — sistema de score multi-TF

```
CAPA 1h (bias macro — calculado una vez por hora):
  MACD 1h histogram > 0 y creciendo → +1 bias LONG
  MACD 1h histogram < 0 y cayendo  → +1 bias SHORT
  EMA50 1h slope                    → +1 si acompaña

CAPA 15m (setup local — evaluado en cada vela):
  CI < 42                           → prerequisito duro (sin esto no hay señal)
  Squeeze TTM (BB dentro KC)        → prerequisito duro
  EMA20 slope                       → dirección de la señal

CAPA 15m (calidad del T1 — en el momento de expansión):
  CI < 35                           → +1
  Squeeze duró ≥ 5v                 → +1
  Vol expansión > 1.2×              → +1
  MACD 1h en misma dirección        → +1  ← pieza nueva

SCORE total: 0-4
  ≥3 → señal alta convicción
  ≥2 → señal media
  <2  → esperar
```

### Lo que dice la literatura

**MACD en 1h como bias para entradas 15m** — documentado como práctica estándar:
- "El 1h es la vista de ciudad, el 15m es la navegación en la calle" (Multi-TF analysis, TrendRider)
- Para scalping 15m, el MACD 1h con settings estándar (12,26,9) provee bias de sesión
- Settings específicos para 15m si se usa en ese TF: (8,17,9) o (5,35,5) — más reactivos

**Multi-TF squeeze alignment** — cuando el squeeze dispara en 15m Y el MACD 1h ya apunta
en esa dirección, el setup tiene más probabilidad. La literatura del TTM (Carter) menciona
que la confluencia entre TFs es la señal más fuerte del sistema.

**CI como planner, no como trigger** — confirmado: "CI is better suited for structural
planning than rapid-fire signals" (búsqueda 2026-06-02). Úsarlo como gate (ya lo hacemos),
no como scoring dinámico.

**Score confluence systems** — sistemas como SignalMaster Pro usan 8 factores con score 0-8.
El sweet spot documentado: 3-5 factores independientes. Más de 5 → señales demasiado raras.
Menos de 3 → insuficiente filtrado. Nuestro modelo de 4 factores está en el rango correcto.

### Visión a futuro del modelo completo

```
[1h — cada hora]
  Calcular bias: MACD 1h histogram + EMA50 1h slope
  → resultado: BIAS_LONG / BIAS_SHORT / BIAS_NEUTRAL

[15m — cada vela]
  Si bias_neutral → no operar (sin dirección macro)
  Si CI < 42 + squeeze TTM liberado + EMA slope en dirección del bias:
    Calcular score T1 (CI<35 + dur≥5v + vol expansión + bias_1h_fuerte)
    Si score ≥ 2 → señal válida
    Si score ≥ 3 → señal alta convicción

[Timing de entrada]
  RSI 15m en zona de pullback → entrada
  (o T2: toque BB 2σ + rechazo, cuando ocurre)
```

El MACD 1h no aparece en el overlay 15m — se consulta en un TF separado o se importa
via `request.security()` en PineScript. En el motor: calcular en el worker de 1h.

### Próxima validación visual

Cargar MACD en gráfico 1h de AVAX y comparar:
- ¿Cuándo el MACD 1h estaba en la dirección del ▲/▼ 15m, el movimiento fue más sostenido?
- ¿Los falsos positivos del T1 en SOL/NEAR ocurrieron con MACD 1h en contra?

Esto no requiere código nuevo — solo mirar los dos TFs en TradingView en paralelo.
