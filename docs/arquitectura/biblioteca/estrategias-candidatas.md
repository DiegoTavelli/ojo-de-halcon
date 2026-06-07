# Estrategias Candidatas — Expansión del Motor IC Matrix

> *"La imaginación es más importante que el conocimiento."*
> — Einstein (art-attack.md)

Este documento no es un plan de implementación. Es una mesa de trabajo intelectual
donde evaluamos si otras señales de la literatura merecen ser probadas dentro del motor IC Matrix.
El criterio de admisión es estricto: la señal debe tener base teórica sólida, ser computable
sobre velas OHLCV, y tener una hipótesis clara de por qué capturaría edge en cripto.

---

## Marco de evaluación

El motor IC Matrix es agnóstico a la señal de entrada. Lo que mide es:

```
IC = correlación(señal_en_t, retorno_en_t+4h)
ICIR = IC_media / IC_std  (por ventanas mensuales)
```

Cualquier señal que sea:
1. Computable en cada vela de 15m/1h
2. Cuantificable como dirección (LONG/SHORT) o intensidad continua
3. Condicional al régimen 4h (BEAR/BULL/NEUTRAL)

...puede ser alimentada al motor y medida con el mismo rigor que el RSI Failure Swing actual.

---

## Candidato 1 — Force Index (Alexander Elder, 1993)

### Fuente
*Trading for a Living* (1993) y *Come Into My Trading Room* (2002).
Elder es el creador del Triple Screen — el mismo esqueleto que usa nuestro motor.

### La fórmula

```
FI(1) = Volumen × (Cierre - Cierre_anterior)
FI(2) = EMA(FI(1), 2)   ← versión suavizada, la más usada
FI(13) = EMA(FI(1), 13) ← versión de largo plazo para tendencia
```

### ¿Por qué funciona conceptualmente?

El Force Index mide cuánta *fuerza* hay detrás de cada movimiento de precio.
Un precio que sube con volumen creciente = fuerza real.
Un precio que sube con volumen decreciente = fuerza falsa — distribución, no acumulación.

Elder lo diseñó para combinarse exactamente con su Triple Screen:
- FI(13) positivo → tendencia alcista válida (mismo rol que nuestro S1)
- FI(2) negativo dentro de tendencia alcista → pullback de compra (rol de entrada, reemplazaría RSI)

### ¿Funciona en cripto? — La pregunta de Diego

**Sí, sin restricciones estructurales.**

La confusión frecuente: creer que "cierre" se refiere al cierre de sesión de bolsa.
No es así. Force Index usa el cierre de cada *vela*, que existe en cualquier timeframe
de cualquier mercado, incluido cripto 24/7.

```
FI_15m = Volumen_15m × (Cierre_vela_actual - Cierre_vela_anterior)
```

Esto funciona en una vela de 15m de SOLUSDT exactamente igual que en una vela diaria de AAPL.

**Consideración específica para cripto futuros:**
El volumen en contratos perpetuos se distorsiona cerca de los resets de funding (cada 4h).
Las órdenes de cobertura de funding no representan convicción direccional.
Mitigación: filtrar señales FI en la hora previa al funding, o usar el mismo H3 veto ya implementado.

### Hipótesis a probar

> En régimen BEAR 4h, un FI(2) de 15m que pasa de positivo a negativo (cruce cero hacia abajo)
> con FI(13) negativo simultáneo tiene IC negativo significativo (precio seguirá bajando).

Esto es el análogo del RSI M1 pero con volumen integrado. La hipótesis es que filtraría
los RSI M1 sin volumen — exactamente el caso RENDERUSDT 2026-06 que identificamos como debilidad actual.

### Relación con David Weis

> *"El volumen es el voto del mercado."* — Weis

El Force Index es la formalización matemática de esta intuición.
Weis observa el volumen cualitativamente. Elder lo cuantifica en una fórmula.
Nuestro motor puede medirlo estadísticamente con ICIR.

### Resultado del backtest (2026-06-07, SOLUSDT lifetime)

| Combinación | IC(4h) | Dir% | Veredicto |
|---|---|---|---|
| SHORT en BEAR | -0.045 | 62%↑ (contra) | Sin edge |
| LONG en BULL | +0.069 | 63%↑ | Sin edge |
| SHORT+NEUTRAL+FI13_NEG | +0.360★★★ | — | Edge contrarian (precio sube) |

**Referencia RSI actual: IC=-0.501, ICIR=4.52**

### Por qué no funciona en cripto — conclusión definitiva

El Force Index fue diseñado para mercados con sesiones diarias donde el volumen tiene
un patrón horario predecible (apertura/cierre de bolsa). El cruce de FI a través de cero
en ese contexto tiene significado porque el volumen fluctúa de forma estructurada.

En cripto 24/7, el volumen no tiene ese patrón. Los cruces de FI(2) ocurrieron 15.267 veces
en 6 años (≈7 por día) — básicamente ruido sin señal direccional.

El RSI de Wilder es superior en cripto precisamente porque *no depende del volumen*.
Mide momentum relativo normalizado 0-100, independiente de la liquidez del momento.

**Lección:** los instrumentos de Elder son poderosos en el contexto para el que fueron diseñados.
El Triple Screen (estructura) se adapta perfectamente a cripto.
El Force Index (señal de entrada) no se adapta — el ingrediente volumen pierde su significado.

### Estado
**DESCARTADO** — IC 10× menor que RSI, sin edge estadístico en cripto 24/7.
Posible uso futuro: como filtro *contrarian* en régimen NEUTRAL (IC=+0.360 sugiere que
FI negativo + NEUTRAL puede indicar que el precio *no* va a caer — podría vetar falsos SHORTs).

---

## Candidato 2 — MACD Histogram Failure Swing

### Fuente
Gerald Appel (creador del MACD, 1979) + Alexander Elder (quien propuso el Histogram Failure Swing
en *Come Into My Trading Room*, 2002).

### La idea

Ya usamos el MACD histogram en 4h para detectar el régimen (S1 BULL/BEAR).
La pregunta es: ¿puede el mismo patrón M1/M2 del RSI aplicarse al histogram MACD en 15m?

```
Histogram = MACD_línea - MACD_señal
M1 = pico local del histogram en terreno positivo (momentum alcista que se agota)
M2 = segundo pico más bajo que M1 (confirmación de agotamiento)
Entrada SHORT: cuando histogram cruza cero después de M2
```

### Ventaja sobre RSI

El MACD histogram integra información de precio en múltiples períodos (12, 26, 9).
Es menos sensible al ruido de corto plazo que el RSI de 14 períodos.
Potencialmente menos señales falsas, pero también menos frecuencia.

### Consideración

Ya usamos MACD en el eje S1 (4h). Usar MACD también en el eje de entrada (15m)
crea dependencia entre los filtros — el mismo indicador en dos escalas podría
amplificar sesgos en lugar de diversificarlos.
Esto no invalida la prueba pero debe quedar registrado como riesgo metodológico.

### Estado
**CANDIDATO SECUNDARIO** — probar después de Force Index, con cautela metodológica.

---

## Candidato 3 — Stochastic Failure Swing (Lane, 1950s)

### Fuente
George Lane, *How I Use Stochastics* (artículo original, 1984).

### La idea

Lane describió el mismo patrón de Failure Swing que Wilder con el RSI,
pero aplicado al Stochastic %K/%D:

```
%K = (Cierre - Mínimo_N) / (Máximo_N - Mínimo_N) × 100
%D = EMA(%K, 3)
```

M1 = pico de %K en zona sobrecomprada (>80)
M2 = segundo pico más bajo que M1
Entrada SHORT: %K cruza por debajo de %D después de M2

### Ventaja

El Stochastic mide la posición del cierre *dentro del rango* de las últimas N velas.
Esto lo hace más sensible a los extremos de rango que el RSI (que mide cambios de momentum).
En mercados laterales, el Stochastic tiene mejor resolución que el RSI.

### Desventaja en cripto

El Stochastic es notoriamente ruidoso en mercados con alta volatilidad y sin rango definido.
Cripto en bull run puede tener %K en zona >80 durante semanas seguidas.
El Fresh Gate y el régimen 4h mitigarían esto, pero sería una señal de mucha menor frecuencia
en TRENDING que en LATERAL.

### Hipótesis

Podría ser el oscilador óptimo para el régimen LATERAL+NEUTRAL donde el RSI actual
tiene su señal más débil. Complementario, no sustituto.

### Estado
**CANDIDATO TERCIARIO** — interesante para régimen lateral específicamente. Baja prioridad.

---

## Lo que no entraría al motor

| Estrategia | Por qué no |
|---|---|
| Dual Momentum (Antonacci) | Tendencia pura — nuestro motor busca reversiones en extremo |
| VWAP deviation | Timeframe demasiado corto (1-5m), no alineado a nuestra escala |
| Order Blocks crudos | Sin formalización matemática computable, requeriría ML |
| Pivot Points | Estático, no condicional al régimen — perdería el diferencial del motor |

---

## Principio rector para evaluar cualquier nuevo candidato

De Feynman (art-attack.md):
> *"No importa cuán hermosa sea tu teoría. Si no concuerda con el experimento, está mal."*

El experimento es el ICIR en OOS. Si una señal nueva tiene ICIR < 1.0 en OOS,
no importa cuánto sentido teórico tenga. No entra al motor.

---

*Creado: 2026-06-06 | Próximo paso: backtest Force Index sobre SOLUSDT lifetime*
*Referencia cruzada: [[art-attack]], backtests en scripts/backtesting/pilar2-direccional/*
