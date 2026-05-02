# LABUSDT SHORT — Post-mortem | 2026-05-02

> Pérdida: ~$240. Documentado para no repetirlo.

---

## Qué pasó

| | |
|---|---|
| Entrada | $1.742 MARKET SHORT, 810u, $200 margen × 7x |
| SL | $2.03 (pump_high $1.9801 × 1.025) |
| Resultado | SL tocado → pérdida ~$240 |
| Causa directa | Entrada en volatilidad extrema sin 4/4 condiciones Mantis |

---

## Los errores — uno por uno

### 1. Entré sin ENTRY_SIGNAL (el error principal)

El scanner nunca emitió `ALERT:MANTIS:ENTRY_SIGNAL`. Estábamos en 3/4 — el volumen 4h no había caído al umbral necesario. Entré a pedido del trader "a criterio propio" basándome en 3 condiciones fuertes.

**Lección:** Mantis tiene 4 condiciones por una razón. Si el scanner no las valida, no se entra. Sin excepción.

### 2. No mostré el riesgo real en USDT antes de ejecutar

Antes de entrar dije "SL en $2.03" pero no calculé explícitamente:

```
$200 margen × 7x leverage × 16.5% distancia al SL = ~$231 pérdida máxima
```

Eso es más que el margen completo. Si hubiera mostrado ese número, Diego podría haber dicho "no, eso es demasiado" antes de ejecutar.

**Lección:** antes de cada entrada, mostrar siempre:
```
⚠️  RIESGO MÁXIMO CALCULADO:
    Margen:    $200
    Leverage:  7x
    SL dist:   16.5%
    MAX LOSS:  ~$231  (si SL toca)
    % capital: 46% del capital disponible
```

### 3. La moneda tenía volatilidad intracandle extrema

LABUSDT hizo +195% en 24h y movía 8-10% por vela de 15m. Con 7x leverage, una vela de 8% en contra = 56% del margen en un minuto. No es una moneda donde se entra "a mercado" esperando que el SL estructural de 16% aguante.

**Lección:** para coins con pump >150% y ATR >8% del precio, el leverage 7x amplifica el riesgo a niveles que el SL estructural no puede absorber cómodamente. Reducir leverage a 3-5x o no operar.

### 4. El trader estaba "caliente" y yo lo escuché sin fricción

Diego dijo "dale, 200 si tenés confianza" y entré. No apliqué fricción. No dije "esperá, revisemos el riesgo real primero". No era el momento — era alta volatilidad, entrada manual sin señal del scanner, y el trader emocionalmente involucrado.

**Lección:** cuando el trader dice "entrá ahora" o "si tenés confianza ponele", esa es exactamente la señal para aplicar el protocolo de fricción, no para ejecutar más rápido.

### 5. El pump_high del scanner estaba desactualizado dos veces

El scanner fue lanzado con pump_high=$1.4863. El precio fue a $1.98. Esto pasó dos veces en la misma operación. El SL calculado sobre el pump_high viejo hubiera sido incorrecto.

**Lección:** el ingeniero necesita que el scanner actualice el pump_high dinámicamente (ver para-ingeniero.md).

---

## El protocolo que faltó — "Paños Fríos"

Cuando el trader pide entrada urgente o fuera del flujo normal, Claude debe aplicar este checklist ANTES de ejecutar y mostrarlo explícitamente:

```
🧊 PROTOCOLO PAÑOS FRÍOS — pre-entrada manual

1. ¿El scanner emitió ENTRY_SIGNAL?
   NO → ¿cuál condición falta? → si falta vol o 2 rojas → NO ENTRAR

2. Riesgo máximo calculado:
   MAX LOSS = margen × leverage × dist_sl_pct
   ¿El MAX LOSS supera el presupuesto diario ($35)?  → VETO

3. ¿La coin tiene ATR >5% del precio?
   SÍ → con 7x leverage el riesgo real por vela es >35% del margen
   → bajar leverage a 3-4x o no entrar

4. ¿El trader acaba de ver una vela grande en contra?
   SÍ → probable estado emocional → esperar 1 vela más antes de ejecutar

5. ¿Cuánto del presupuesto diario ya fue usado hoy?
   Mostrar: "Presupuesto usado: $XX / $35 — quedan $XX"
```

Si cualquiera de estos puntos da rojo → Claude lo dice explícitamente y NO ejecuta hasta que el trader confirme habiendo visto los números.

---

## Regla nueva — MAX LOSS siempre visible

Antes de CUALQUIER entrada, sin excepción:

```
⚠️  ANTES DE EJECUTAR:
    Margen propuesto:  $XXX
    Leverage:          Xx
    Distancia al SL:   X.X%
    ━━━━━━━━━━━━━━━━━━━━━━━━
    MAX LOSS si SL:    $XXX  ← este número es el que importa
    % del capital:     X.X%
    Presupuesto diario restante: $XX / $35
    ━━━━━━━━━━━━━━━━━━━━━━━━
    ¿Confirmás con estos números?
```

---

## Para el Ingeniero — mejoras de infraestructura

1. **Scanner: actualizar pump_high dinámicamente** — si el precio supera el pump_high registrado, actualizarlo automáticamente. Evita SL mal calculados.

2. **Scanner: no emitir PARTIAL cada tick** — ya documentado en para-ingeniero.md.

3. **Motor: bloqueo de entrada si MAX LOSS > presupuesto diario** — el motor debería rechazar `/mantis/confirm` si `margen × leverage × sl_pct > presupuesto_disponible` y devolver error explicativo.

4. **Motor: registrar en capital-state.json el MAX LOSS calculado** — no solo el margen, sino el riesgo real en USDT para que Claude lo lea al inicio de sesión.
