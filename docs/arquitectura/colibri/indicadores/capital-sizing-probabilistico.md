# Capital Sizing Probabilístico

**Fecha:** 2026-06-03  
**Base teórica:** Kelly Criterion (1956) + Information Coefficient (quant research)

> Si tengo $300 máximo por operación, ¿cuánto arriesgo realmente según la probabilidad?
> Este documento responde esa pregunta con matemática, no con intuición.

---

## El problema que resuelve

Sin un framework de sizing, todos los trades tienen el mismo capital ($200, $150, etc.)
sin importar si la probabilidad de ganar es 60% o 95%. Eso es subóptimo en ambos sentidos:
- En las señales del 95% deberías arriesgar más
- En las señales del 60% deberías arriesgar menos
- El sizing fijo promedia el edge en vez de maximizarlo

---

## Las dos variables que importan (no el profit)

El usuario planteó correctamente: lo que importa medir es el **movimiento de precio esperado**,
no el profit directamente. El profit depende del apalancamiento elegido, que es una decisión
separada del edge de la señal.

```
Variable 1 — Movimiento favorable esperado (mag_win):
  "Cuando esta señal acierta, el precio se mueve X% en mi favor"
  Ejemplo: BULL+GRIS_NOISY+PLATEAU_OS → mag_win = 5.4% promedio

Variable 2 — Movimiento adverso esperado (mag_loss):
  "Cuando esta señal falla, el precio se mueve Y% en mi contra antes de girar"
  Ejemplo: BULL+GRIS_NOISY+PLATEAU_OS → mag_loss = 0.64% (MAE promedio)

Win/Loss ratio R = mag_win / mag_loss = 5.4 / 0.64 = 8.44
```

**Por qué separar precio de profit:**
- Mismo movimiento de precio 5% con 10x leverage = 50% de profit
- Mismo movimiento de precio 5% con 5x leverage = 25% de profit
- El edge (R y W) es propiedad de la señal, no del leverage
- El leverage amplifica pero no crea el edge

---

## El framework completo — de IC a capital

### Paso 1: Obtener las métricas de la señal (de la matriz)

```
W  = directional_rate  (% de veces que el precio fue en la dirección predicha)
R  = mag_win / mag_loss (ratio de movimientos)
IC = correlación entre el factor y el retorno → indica estabilidad del edge
```

### Paso 2: Calcular Kelly fraction

```
Kelly_f = W - (1-W) / R

Ejemplo con BULL+GRISN+OS:
  W = 0.95   (95% de accuracy a 8h)
  R = 5.4% / 0.64% = 8.44
  Kelly_f = 0.95 - (0.05 / 8.44) = 0.95 - 0.006 = 0.944  ← muy alto

Reducir por incertidumbre estadística (N bajo):
  N < 50:    usar Kelly / 4   → 0.236
  N 50-150:  usar Kelly / 2   → 0.472
  N > 150:   usar Kelly completo
```

### Paso 3: Aplicar al capital máximo

```
capital_max = $300 (límite duro que no se supera nunca)

capital_real = min(capital_max, capital_base × Kelly_ajustado)

donde Kelly_ajustado = Kelly_f × factor_N
```

### Paso 4: Calcular el movimiento de precio esperado

```
Se obtiene directamente de la matriz (no se asume):
  mag_win   = movimiento promedio favorable cuando la señal acierta
  mag_loss  = MAE promedio (cuánto va en contra antes del máximo favorable)

Estos números son la base del SL y TP:
  SL óptimo ≈ mag_loss × 1.2  (dar algo de margen sobre el MAE histórico)
  TP óptimo ≈ mag_win × 0.8   (tomar el 80% del movimiento esperado, no el 100%)
```

---

## Tabla de sizing por nivel de confianza

Con capital base $300 (máximo), leverage 10x:

```
Nivel     | IC    | W     | R     | Kelly | N-adj | Capital | SL   | TP   | Riesgo $
──────────────────────────────────────────────────────────────────────────────────────
MÁXIMO    | >0.40 | >90%  | >6.0  | 90%   | /4    | $225    | 1.5% | 5%   | $33.75
ALTO      | 0.20-0.40 | 75-90% | 3-6 | 65%  | /4  | $195    | 1.5% | 3%   | $29.25
MEDIO     | 0.10-0.20 | 65-75% | 2-3 | 40%  | /4  | $120    | 1.5% | 2%   | $18.00
BAJO      | 0.05-0.10 | 60-65% | 1.5 | 20%  | /4  | $60     | 1.0% | 1%   | $6.00
DESCARTE  | <0.05 | <60%  | <1.5  | 0%    | —   | $0      | —    | —    | —
──────────────────────────────────────────────────────────────────────────────────────

Nota: "N-adj" es el ajuste por incertidumbre estadística (N<50 → dividir por 4)
Una vez N>150 en producción, los Kelly_f pueden subir al doble
```

---

## Aplicación práctica — ejemplo real

**Señal: BULL + CI14(1h)=55 + ADX14(1h)=28 + RSI14(1h) en [28-42] por 4 velas**

```
Datos de la matriz (hipotéticos hasta tener la matriz completa):
  W = 0.82   R = 4.2    IC = 0.35   N = 45

Kelly_f = 0.82 - (0.18/4.2) = 0.82 - 0.043 = 0.777
Kelly_ajustado (N=45, /4) = 0.194

Capital = min($300, $300 × 0.194) = $58 ← conservador porque N es bajo

Si N sube a 100 en producción (Kelly/2):
Capital = min($300, $300 × 0.389) = $117

Si N supera 200 (Kelly completo):
Capital = min($300, $300 × 0.777) = $233

El capital crece automáticamente conforme la señal se confirma en producción.
```

---

## Reglas duras del sistema

```
1. capital_max = $300 por trade — límite absoluto, no negociable

2. SL mínimo = MAE_histórico × 1.2
   No usar SL menor al MAE histórico de la señal — te sacan en los spikes normales

3. TP máximo = mag_win × 0.8
   Tomar el 80% del movimiento esperado — los últimos puntos son los más difíciles

4. No entrar si IC < 0.05 — por debajo de ese umbral no hay edge real

5. Reducir capital a la mitad si la señal no disparó en más de 30 días
   Una señal que no aparece puede haber desaparecido del mercado

6. Si WR real en producción cae >15pp del backtest por 10+ trades:
   Detener la señal y revisar si el régimen cambió
```

---

## Cómo fluye en el motor

```
RegimeMatrixService → getSignalMetrics(symbol, combo) → { IC, W, R, mag_win, mag_loss, N }

ColibriService → al recibir señal:
  1. Consultar getSignalMetrics()
  2. Calcular Kelly_ajustado por N
  3. capital = min(capital_max, capital_base × Kelly_ajustado)
  4. sl_pct = max(sl_minimo, mag_loss × 1.2)
  5. tp_pct = mag_win × 0.8
  6. Ejecutar con esos parámetros dinámicos
  7. Registrar resultado → actualizar N y W en tiempo real
```

---

*Documento creado: 2026-06-03*  
*Referencia: `alpha-factor-matrix.md`, `macro-swing-resultados.md`*
