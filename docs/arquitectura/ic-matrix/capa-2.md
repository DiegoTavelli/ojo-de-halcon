# Capa 2 — Timing de Entrada 15m (M1/M2)

## Estado: EN VALIDACIÓN 🔄

**Pendiente:** test de calidad de pico (peak1 magnitude, delta M1/M2), validación IC_15m por mecanismo  
**Pre-requisito:** Capa 1 activa (S1_1h=BULL o NEUTRAL-cediendo dentro de ventana 4h BEAR)

---

## Función de la Capa 2

Detectar el **pico del rally 1h** en resolución 15m para entrar en el momento exacto
de agotamiento de la distribución, antes de que el precio retome la tendencia bajista de 4h.

La Capa 2 solo opera cuando Capa 0 y Capa 1 están activas simultáneamente.

---

## Mecanismos disponibles

### M1 — Primer pico (entrada agresiva)

```
Condición: RSI 15m > 60 (peak1) + RSI comenzó a declinar desde ese pico
Riesgo: prematuro — el pullback puede no haberse formado aún
Cuándo aplica: IC Score 4h muy fuerte (MACD hist 4h muy negativo)
               → downtrend convicto, el primer pico es probablemente el único
```

Fundamento: Wilder (1978) failure swing. El peak1 es la primera cima del RSI
en una estructura de distribución. M1 entra en esa cima.

**Limitación conocida:** si hay más de un pico, M1 entró en el primero de varios.
En mercados con absorción parcial, puede haber un segundo pico más alto.

### M2 — Segundo pico confirmado (entrada conservadora)

```
Condición: peak2 < peak1 (lower high en RSI 15m)
           + gap mínimo entre picos (pendiente validar magnitud óptima)
           + RSI rompió el trough entre peak1 y peak2 hacia abajo
Riesgo: puede no aparecer en downtrends puros (precio cae sin rebotar)
Cuándo aplica: IC Score 4h moderado → señal con incertidumbre, requiere
               confirmación adicional de la estructura de distribución
```

Fundamento: Wilder (1978) failure swing completo. El trough break es la
confirmación definitiva de que la distribución está cediendo.

---

## Pregunta abierta — IC Score 4h selecciona el mecanismo

**Hipótesis (pendiente de validación con datos):**

```
IC Score 4h muy negativo (MACD hist < p25) → mercado en cascada → M1
IC Score 4h moderado (MACD hist p25-p50)   → mercado con rebotes → M2
```

Si el IC_15m de M2 > IC_15m de M1 > IC_15m de LPSY con datos de 15m reales,
la selección de mecanismo por IC Score de 4h queda fundamentada cuantitativamente.

**Este es el test pendiente más importante de la Capa 2.**

---

## Invalidación dentro de la Capa 2

Si durante la búsqueda M1/M2 activa:
- El precio supera el pico que activó M1 (nuevo máximo) → M1 invalidado, buscar nuevo peak
- S1_1h flipa de BULL a BEAR antes de encontrar el setup → Capa 1 cierra la ventana → ABORT
- Transcurre H3 de la ventana 4h → ventana vence → ABORT

Sin TTL ni búsqueda indefinida — la Capa 1 controla el tiempo de vida de la búsqueda.

---

## LPSY — descartado para IC Matrix, disponible para Colibrí BB puro

LPSY puede disparar con RSI 1h en cualquier zona incluyendo <35 (trough).
En zona de trough: reversal% = 27.2% vs 19.7% en zona M1/M2 (Capa 0 data).
Además, LPSY no distingue Wyckoff absorption de exhaustion (IC_LPSY ≈ 0.117).

LPSY permanece en Colibrí BB puro donde el contexto macro es diferente
y la señal de entrada no depende de una ventana 4h activa.

---

## Pendientes

- [ ] Backtest segmentado: peak1 RSI (60-65 / 65-75 / 75+) vs WR y IC
- [ ] Backtest delta M1/M2: gap entre picos (0-3 / 3-7 / 7+) vs WR
- [ ] IC_15m calculado formalmente para M1, M2 y LPSY sobre datos 15m reales
- [ ] Validar si en señales con IC Score 4h muy fuerte, M2 aparece o no (% de ventanas)
- [ ] Backtest completo end-to-end 4h→1h→15m en OPUSDT (base para multi-símbolo)
