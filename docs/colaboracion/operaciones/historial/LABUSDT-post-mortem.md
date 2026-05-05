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

```
$200 margen × 7x leverage × 16.5% distancia al SL = ~$231 pérdida máxima
```

Eso es más que el margen completo. Si hubiera mostrado ese número, Diego podría haber dicho "no, eso es demasiado" antes de ejecutar.

### 3. La moneda tenía volatilidad intracandle extrema

LABUSDT hizo +195% en 24h y movía 8-10% por vela de 15m. Con 7x leverage, una vela de 8% en contra = 56% del margen en un minuto.

### 4. El trader estaba "caliente" y yo lo escuché sin fricción

Diego dijo "dale, 200 si tenés confianza" y entré sin aplicar el protocolo de fricción.

**Lección:** cuando el trader dice "entrá ahora", esa es exactamente la señal para aplicar los Paños Fríos, no para acelerar.

### 5. El pump_high del scanner estaba desactualizado dos veces

El scanner fue lanzado con pump_high=$1.4863. El precio fue a $1.98. SL calculado sobre pump_high viejo hubiera sido incorrecto.

---

## El protocolo que faltó — "Paños Fríos"

Ya está en CLAUDE.md. Ver sección "Protocolo Paños Fríos".

---

## Regla nueva — MAX LOSS siempre visible

Antes de CUALQUIER entrada:

```
⚠️  ANTES DE EJECUTAR:
    Margen propuesto:  $XXX
    Leverage:          Xx
    Distancia al SL:   X.X%
    MAX LOSS si SL:    $XXX  ← este número es el que importa
    Presupuesto diario restante: $XX / $35
```
