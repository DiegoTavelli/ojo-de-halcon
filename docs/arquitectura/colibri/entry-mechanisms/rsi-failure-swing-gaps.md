# RSI Failure Swing — Gaps y Mejoras Pendientes

> Documento vivo. Generado a partir del análisis del trade SUIUSDT 2026-05-31.
> Estado: **en investigación** — no implementar hasta validar con literatura.

---

## El caso que abrió este análisis

**SUIUSDT SHORT — 01:35 ART, 31/05/2026**

```
Detectado como M2 SWING:
  peak1=68.1  →  pivot=52.4  →  peak2=58.1  →  CONFIRMED → worker → ENTER

Lo que realmente ocurrió en el mercado:
  Upwave 1 (07:30–12:00)  →  corrección profunda (12:00–19:30)  →  Upwave 2 comenzando

El engine confundió "corrección + nuevo upwave" con un failure swing.
Precio siguió subiendo después de la entrada. Cerrado manualmente con pérdida.
```

---

## Limitaciones identificadas del mecanismo actual

### Limitación 1 — RSI como señal primaria insuficiente

El failure swing de RSI detecta correctamente la **forma** del patrón (pico → pullback → pico menor → ruptura del pivot) pero no distingue si esa forma representa:

**A) Distribución real (lo que buscamos):**
```
precio hace techo → mercado distribuye sin convicción → rebote débil → caída
RSI: pico alto → pullback SUPERFICIAL (5-10pts) → segundo pico bajo → divergencia clara
```

**B) Corrección en uptrend (falso positivo):**
```
precio sube → corrección natural → nueva ola alcista empezando
RSI: pico alto → pullback PROFUNDO (15+ pts, mercado realmente descansó)
     → sube de nuevo pero "más bajo" porque el upwave recién empieza
```

La diferencia clave: la **profundidad del pullback entre peak1 y pivot**.

- Distribución: el mercado apenas "respira" antes de un rebote débil. Pullback RSI: 5-12pts.
- Corrección: el mercado se resetea completamente. Pullback RSI: 12-20pts+.

Con un pullback de 15.7pts (68→52) en SUI, el pivot era el fondo de una corrección real,
no el punto de distribución. El "peak2" a RSI=58 era el comienzo de un nuevo upwave.

**Hipótesis a validar en literatura:**
> ¿Existe un umbral de profundidad de pullback RSI que separa failure swing de corrección-continuación?

---

### Limitación 2 — El tiempo no invalida el patrón

Si peak1 fue detectado hace 8-10 horas y el mercado hizo una corrección completa en ese tiempo,
la señal debería caducar automáticamente. El mercado cambió de contexto.

**Problema actual:** el pending queue mantiene señales hasta 30-240 minutos (según el caso),
pero no evalúa si el patrón RSI sigue siendo válido en el contexto nuevo.

**Propuesta de investigar:** ¿cuánto tiempo entre peak1 y peak2 invalida el failure swing?
Si la corrección duró N velas 15m (o N horas), el patrón ya no es distribución — es un ciclo nuevo.

---

### Limitación 3 — Ausencia de validación de estructura de precio en peak2

El RSI failure swing existe en el RSI. No necesariamente en el precio.

**Failure swing real:** precio también hace lower high en peak2 (precio peak2 ≤ precio peak1)
**Divergencia bajista:** precio hace new high, RSI hace lower high → señal de agotamiento pero no reversión confirmada

En SUI, el engine aceptó peak2 sin verificar si el precio también falló o si seguía haciendo máximos.

---

### Limitación 4 — SMC 4h como filtro: veto duro vs penalización contextual

**Posición del sistema actual:** SMC 4h BULLISH = -1 en el score, no veto.

**Debate:** para operaciones de 1-1.5% de TP en un timeframe de 15m, un hard veto
basado en 4h puede ser demasiado restrictivo. El mercado 4h puede ser alcista mientras
el 15m hace correcciones shortables perfectamente válidas.

**Perspectiva alternativa:** en lugar de vetar por SMC 4h, fortalecer los filtros
de OB + NTI + CLV como los que realmente validan si "dentro de esa estructura alcista,
hay presión vendedora real ahora mismo".

**A investigar:** ¿Qué peso tiene la estructura HTF en operaciones de scalping 15m?
¿Hay evidencia de que shortear contra tendencia 4h reduce el WR significativamente
incluso con confirnaciones 15m sólidas?

---

## Insights clave — perspectivas integradas

### El RSI como guía, no como gatillo

El RSI failure swing es útil para detectar una zona donde el momentum se agota.
No es suficiente por sí solo para confirmar una reversión. Necesita ser:

```
RSI failure swing → ZONA DE INTERÉS para short
  ↓
OB + NTI + CLV → ¿HAY PRESIÓN VENDEDORA REAL en esa zona?
  ↓
Precio + spread + volumen → ¿EL MERCADO ESTÁ CEDIENDO AHORA?
```

El error fue tratar el RSI como el confirmador primario. En la nueva visión,
el RSI define el contexto (¿estamos en zona de agotamiento?) y los indicadores
VSA/OB/NTI/CLV confirman si hay ejecución real de esa presión.

### El rango de caída del RSI como discriminador

El pullback desde peak1 hasta el pivot es información clave que actualmente se descarta.

```
Pullback  <  8pts → muy superficial, probable ruido
Pullback  8-12pts → zona óptima de failure swing (distribución silenciosa)
Pullback 12-18pts → zona ambigua — puede ser corrección profunda
Pullback > 18pts  → probable corrección completa, nuevo ciclo iniciando
```

Estos umbrales son hipótesis — necesitan validación con datos reales y literatura.

### El tiempo como variable de invalidación

Si entre peak1 y peak2 pasaron N velas, el "failure swing" ya no es el mismo evento.
El mercado tuvo tiempo de redistribuir, acumular y reiniciar.

**Hipótesis:** si el pivot ocurrió > 6 horas (24 velas 15m) después de peak1,
el patrón debería requerir CONFIRMED con toda la cadena RSI validada de nuevo.

---

## Errores que queremos evitar (base acumulada)

| Fecha | Par | Error | Causa raíz | Indicador que debería haberlo visto |
|---|---|---|---|---|
| 2026-05-31 | SUIUSDT | Short en upwave 2 confundido con peak2 | Pullback RSI 15.7pts = corrección completa | Profundidad pullback peak1→pivot |
| — | — | p1_score=0 (SC) no bloqueó la entrada | Worker threshold insuficiente (2/4) | Threshold dinámico (parcialmente corregido) |
| — | — | CLV positivo en forming = buyers activos | Worker confundió body_dir=✓ con bearish signal | Requería CLV negativo además de body_dir |

---

## Preguntas abiertas para investigar

1. **Pullback depth threshold en RSI failure swing**
   ¿La literatura define un rango óptimo de pullback? ¿Existe evidencia de que pullbacks
   profundos (>15pts) correlacionan con continuación vs pullbacks superficiales con reversión?

2. **Time decay del failure swing**
   ¿Hay estudios sobre la validez temporal del patrón? ¿Cuánto tiempo puede pasar
   entre peak1 y peak2 para que el patrón siga siendo válido?

3. **RSI + VSA como sistema combinado**
   ¿Existe investigación cuantitativa sobre combinar RSI failure swing con NTI/CLV/OB?
   ¿El filtro de VSA mejora el WR del failure swing solo?

4. **HTF structure weight para scalping**
   Para operaciones de 1-1.5% TP en 15m, ¿qué evidencia hay de que la estructura 4h
   afecta el win rate? ¿Es un veto duro o un peso en el score lo más eficiente?

5. **Worker confirmation: CLV vs body_dir**
   ¿El `body_dir` (close < open) es un indicador suficiente de presión vendedora,
   o se necesita CLV < 0 como condición adicional para confirmar en el worker?

---

## Dirección de mejoras (hipótesis, sin implementar)

### Hipótesis A — Gate de profundidad de pullback
```
Si peak1 - pivot > THRESHOLD_PULLBACK_DEEP:
  → El "peak2" podría ser inicio de nuevo upwave
  → Exigir CONFIRMED con validación adicional de precio
```

### Hipótesis B — Invalidación por tiempo
```
Si velas_entre_peak1_y_peak2 > THRESHOLD_CANDLES:
  → Patrón expirado — no entrar aunque RSI confirme
  → Requerir que peak1 sea reciente (últimas N velas 15m)
```

### Hipótesis C — CLV como requisito en worker
```
En lugar de: body_dir=✓ OR CLV < 0 → score +1
Cambiar a:   body_dir=✓ AND CLV < -0.10 → score +1 (más estricto)
```

### Hipótesis D — OB + NTI como confirmadores primarios del peak2
```
El peak2 solo es válido si en las velas de peak2 se observa:
  NTI < -0.10 (sellers dominando el flujo)
  OB < 0.70 (libro con más asks)
  No solo divergencia de RSI
```

---

---

## Investigación completada — 2026-05-31

### Hallazgo 1 — Profundidad del pullback RSI

**La literatura no define un threshold en puntos**, sino en "violación de zona".
Para un SHORT failure swing válido el pullback puede salir de la zona overbought (>70)
pero **no debería resetear el momentum completamente** al cruzar hacia neutral o oversold.

Consenso de practitioners: un pullback que lleva el RSI muy por debajo de 50
(territorio neutral/oversold) sugiere corrección completa, no distribución.

```
En SUI: peak1=68 → pivot=52  (16pts drop, cruzó claramente por debajo de 60)
→ el momentum se reseteó — "peak2" era inicio de nuevo upwave, no retest fallido
```

**Threshold propuesto (hipótesis, no definitivo):**
- Pullback RSI < 12pts (peak1 - pivot): distribución probable → aceptar PEAK2_FOUND
- Pullback RSI 12-18pts: zona ambigua → exigir CONFIRMED
- Pullback RSI > 18pts: corrección completa → invalidar pattern, no entrar

**Fuente:** Practitioner consensus (FX-list, TradingView). Moderada.

---

### Hallazgo 2 — Validez temporal del pattern

El tiempo en sí no invalida el pattern — **las extremas intermedias sí**.
Si entre peak1 y peak2 el RSI formó un nuevo extremo (bajó mucho creando un trough
estructural), el contexto del failure swing cambió.

```
SUI: peak1=68 → trough=52 → "peak2"=58
El trough a 52 es en sí mismo una extrema intermedia que redefine el contexto.
Con nuestro threshold propuesto (>12pts), habría sido bloqueado.
```

**Implicación práctica:** verificar que el trough (pivot) no sea tan profundo que
constituya un nuevo ciclo RSI. El tiempo es consecuencia, no causa.

**Fuente:** Practitioner consensus. Moderada.

---

### Hallazgo 3 — RSI + Volumen / VSA: evidencia fuerte

**65-75% win rate con confirmación de volumen vs ~45% sin ella.**
Un sistema momentum RSI + filtro de volumen alcanzó 85.9% WR en backtest.

El volumen (NTI/CLV/OB en nuestro caso) es el filtro de mayor impacto disponible.
Ya lo tenemos implementado en LPSY. La brecha está en **peak2**: actualmente
peak2 Quality evalúa volumen pero no es un gate duro — es un score.

**Implicación:** fortalecer el gate de volumen en peak2. Si NTI en las velas de peak2
es positivo (compradores activos), no es distribución aunque el RSI sea lower high.

**Fuente:** Backtests cuantificados (QuantifiedStrategies, múltiples fuentes). Fuerte.

---

### Hallazgo 4 — Estructura 4h para scalping SHORT 15m

**Dato clave: -19% de win rate** en trades contra estructura HTF.
- Alineado con 4h: 58-75% WR
- Contra 4h: 39-45% WR

**El debate con nuestra estrategia:**
La literatura apunta a veto duro. Pero para operaciones de 1-1.5% TP en 15m,
los estudios asumen señales sin confirmación VSA. Con NTI + CLV + OB fuerte,
la penalización podría ser menor.

**Posición nuestra (no definitiva):**
No veto duro, pero sí penalización significativa en score.
Si 4h BULLISH, exigir que los 3 ejes VSA confirmen en PEAK2 (NTI<-0.15, CLV<-0.20, OB<0.65).
Sin esa confirmación triple, no entrar aunque el RSI failure swing sea perfecto.

**Fuente:** Multi-timeframe studies (TradeWithThePros). Fuerte para el dato general.
La aplicación con VSA es nuestra deducción — sin validación directa.

---

### Hallazgo 5 — body_dir vs CLV en el worker

**Literatura VSA es clara:** cierre cerca del mínimo (CLV < 0) + volumen alto = presión
vendedora real. Cuerpo bajista solo (close < open) es ambiguo — puede cerrar en la mitad
del rango y ser una señal débil.

```
Bearish candle (body_dir=✓) con CLV=+0.56 → cerró en la mitad ALTA del rango
→ vendedores no controlaron la vela a pesar del cuerpo rojo
→ NO es señal de presión vendedora

Bearish candle (body_dir=✓) con CLV=-0.40 → cerró en el tercio BAJO del rango
→ vendedores dominaron de inicio a fin
→ SÍ es señal válida
```

**Implicación para el worker:** cambiar el scoring para que body_dir + CLV < 0
sean condición CONJUNTA, no alternativa. Esto afecta directamente al caso SUI
donde body_dir=✓ con CLV consistentemente positivo (0.26-0.67) generó score=2.

**Fuente:** VSA consensus (MarketVolume, WritofFinance). Fuerte.

---

## Tabla de mejoras — prioridad y evidencia

| Mejora | Evidencia | Impacto esperado | Implementar |
|---|---|---|---|
| Threshold de profundidad pullback RSI | Moderada | Alto — previene "corrección vs reversión" | Próxima sesión |
| body_dir AND CLV < 0 en worker | Fuerte (VSA) | Medio — menos falsos en forming worker | Próxima sesión |
| Gate VSA triple en peak2 cuando 4h BULLISH | Deducida | Alto — reemplaza veto duro con filtro inteligente | Próxima sesión |
| Intermediate extremes check entre peak1-peak2 | Moderada | Medio — complementa threshold pullback | Validar más |

---

*Investigación completada: 2026-05-31*
*Fuentes: fx-list.com, quantifiedstrategies.com, tradewiththepros.com, marketvolume.com*
*Ver también: `entry-mechanisms/README.md` | `vsa-wyckoff-library.md`*
