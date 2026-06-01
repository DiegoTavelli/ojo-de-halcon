# EMA Pullback — Lógica de Detección de Señal

> Estado: diseño — pendiente de validación con backtesting
> Ver también: `certezas-dudas.md` para el respaldo literario de cada condición

---

## Señal para SHORT en downtrend

Las condiciones se evalúan sobre klines 15m cada 1 minuto (tick del scanner).

### Condición 1 — Tendencia confirmada (OBLIGATORIA)

```
precio < EMA_20 por ≥ 5 velas consecutivas
Y slope_EMA_20 < 0 (EMA 20 cierra más bajo que hace 3 velas)
```

El slope se calcula como: `(ema20[0] - ema20[3]) / ema20[3]`. Si es negativo = bajante.

**¿Qué valida?** Que hay una tendencia real, no un spike. 5 velas = 75 minutos de tendencia
como mínimo. Pendiente: calibrar si 5 es el valor correcto (ver D2 en certezas-dudas.md).

---

### Condición 2 — Pullback activo al EMA (OBLIGATORIA)

```
distancia(precio, EMA_20) ≤ 0.3%
precio NO cruzó el EMA hacia arriba en las últimas 2 velas
```

El precio está rozando el EMA desde abajo (en SHORT). Tolerancia de 0.3% para no
requerir contacto exacto — el EMA es una zona, no una línea.

**¿Qué valida?** Que el precio está en el momento de retesteo. Sin esta condición
generaríamos señal en cualquier punto de la tendencia.

---

### Condición 3 — RSI en zona de pullback (OBLIGATORIA)

```
RSI_15m actual ∈ [50, 60]
RSI_15m.slope ≤ 0 (RSI empezando a declinar o plano)
```

En downtrend, el RSI sube hasta 50-60 durante el pullback. Si rechaza desde esa zona
sin superar 60 sostenidamente = pullback válido, tendencia intacta.

Si RSI > 60: posible reversión en progreso → no generar señal.
Si RSI < 50: el pullback no llegó a zona de evaluación → esperar.

**¿Qué valida?** Que el precio está en retroceso temporal (pullback), no en reversión real.

---

### Condición 4 — Volumen declinante (OBLIGATORIA)

```
vol_promedio(últimas 3 velas del pullback) < vol_promedio(últimas 10 velas) × 0.80
```

El volumen durante el pullback debe ser menor que el baseline reciente. Los compradores
(que están contra la tendencia bajista) no tienen fuerza real — el pullback se agota.

**¿Qué valida?** Que el retroceso no tiene convicción. Compradores sin volumen = el
movimiento alcista es temporal, la tendencia bajista tiene más fuerza.

---

### Condición 5 — Vela de rechazo del EMA (SCORE BONUS, no obligatoria)

```
close_actual < EMA_20
mecha_superior = (high - max(open, close)) / (high - low) > 0.3  (mecha ≥ 30% del rango)
CLV_vela_actual < 0  (cierra en mitad baja del rango)
```

Si la última vela 15m rechazó el EMA (intentó cruzar, fue rechazada, cierra debajo):
es la señal más limpia del pullback fallido. Suma puntos al score.

**¿Qué valida?** Que los sellers ya están dominando la vela de contacto con el EMA.
Cuando existe, la señal tiene mayor convicción. Cuando no existe, la señal sigue siendo
válida por las condiciones 1-4.

---

### Score de la señal

```
Condiciones 1-4 cumplen:     score base = 3
+ Condición 5 presente:      score = 4
+ Hidden bearish divergence: score = 5
  (precio lower high pero RSI higher high en el pullback)
```

El score fluye al motor igual que el score del BB scanner. El filtro per-símbolo
puede usar el threshold que considera apropiado para EMA signals.

---

## Señal para LONG en uptrend (simétrica)

```
1. precio > EMA_20 por ≥ 5 velas + slope EMA_20 > 0
2. distancia(precio, EMA_20) ≤ 0.3% desde arriba
3. RSI_15m ∈ [40, 50] + slope RSI ≥ 0
4. vol_pullback < vol_baseline × 0.80
5. (bonus) Vela de soporte en EMA: close > EMA, mecha inferior > 30%, CLV > 0
```

---

## Comparación con señal BB actual

| Dimensión | BB Touch | EMA Pullback |
|---|---|---|
| **Dónde dispara** | Precio en extremo estadístico (95th %) | Precio en nivel dinámico de tendencia |
| **Régimen válido** | Lateral (CI > 61.8) | Trending (CI < 40) |
| **RSI en entry** | Zona extrema (>65 SHORT / <35 LONG) | Zona media (50-60 SHORT / 40-50 LONG) |
| **Dirección** | Counter-trend (siempre) | Con tendencia (siempre) |
| **Frecuencia** | 2-4/día en condiciones normales | Depende de frecuencia de pullbacks |
| **Compatibilidad RSI Pattern** | Alta (genera peak1 natural) | Media (requiere validar D4) |

---

## Casos donde NO generar señal

```
NO: precio < EMA_20 pero slope EMA > 0 (lateral con spike, no tendencia)
NO: RSI > 62 (posible reversión, no pullback)
NO: vol del pullback > vol_baseline × 1.2 (compradores activos, no agotamiento)
NO: precio cruzó el EMA en las últimas 2 velas (ruptura, no retesteo)
NO: posición SHORT ya abierta en ese símbolo (CapitalService lo bloquea igual)
```

---

## Preguntas abiertas de diseño (ver certezas-dudas.md)

- **D2**: ¿5 velas mínimas en tendencia es correcto?
- **D3**: ¿Tolerancia 0.3% al EMA o contacto exacto?
- **D4**: ¿El RSI Pattern Filter acepta estas señales o necesitamos bypass?
- **D6**: ¿Cuántas señales genera por día en los símbolos activos?

---

*Creado: 2026-06-01*
