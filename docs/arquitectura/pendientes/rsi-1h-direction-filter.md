# Pendiente: RSI 1h Direction Filter + Early Entry

Origen: análisis AVAX 2026-05-26, discusión con Diego.

---

## Idea 1 — RSI 1h direction como segundo nivel de filtro

### El problema documentado

El gate actual (40-60) evalúa solo el valor del RSI 1h.
RSI 1h = 47 pasa el gate para LONG y SHORT por igual, aunque la dirección sea opuesta.

### Caso AVAX que motivó esto

```
RSI 1h subió de ~37 en curva → plateó exactamente en 49.82-49.94 (DOS horas plano en 50)
→ bajó a ~45.81
→ ahora intenta subir de nuevo
```

**Lectura:** la resistencia en el midline 50 durante dos horas seguidas es una señal clásica de
downtrend en 1h. Wilder: "en mercados bajistas el RSI encuentra resistencia en la zona 50-60."
El RSI no pudo superar 50 → sin fuerza compradora en 1h → sesgo bajista confirmado.

Con el gate actual: un LONG en BB inferior de AVAX ahora pasaría (RSI=47, dentro 40-60).
Con el filtro de dirección: ese LONG sería penalizado o vetado (RSI < 50 con resistencia en 50).

### Propuesta de implementación

Agregar a `rsi-pattern.filter.ts`:

```typescript
// Nivel 2 — posición relativa al midline 50
const rsi1hAbove50 = rsiNow1h > 50;

// Para LONG: penalizar si RSI 1h < 50 (sesgo bajista leve)
// Para SHORT: penalizar si RSI 1h > 50 (sesgo alcista leve)

// Modo soft (penalización de score):
if (direction === 'LONG' && !rsi1hAbove50) score -= 1;
if (direction === 'SHORT' && rsi1hAbove50) score -= 1;

// Modo hard (veto adicional, más agresivo):
// if (direction === 'LONG' && rsiNow1h < 45) return VETO;
// if (direction === 'SHORT' && rsiNow1h > 55) return VETO;
```

Empezar con **modo soft** (penalización de score) para no reducir demasiado las entradas.
Evaluar resultados a 30-50 trades antes de considerar modo hard.

---

## Idea 2 — Early Entry: entrar ANTES del toque de banda

### La observación

En el caso AVAX, el sistema habría esperado el toque de BB superior para entrar SHORT.
Pero el patrón RSI 1h ya muestra la señal:
- RSI subió hasta 50, resistencia confirmada dos horas
- RSI baja sin alcanzar la BB superior
- **El precio empieza a caer antes de llegar a la banda**

Si el failure swing en 1h se confirma, tenemos una señal de mayor calidad que el BB touch solo
y podríamos entrar en ese momento (sin esperar la banda).

### ¿Por qué es interesante?

1. **Precio más favorable:** entrar en el inicio de la caída vs en el extremo de la banda
2. **Señal de mayor calidad:** failure swing 1h es más estructural que BB touch 15m
3. **Stop más ajustado:** el SL va por encima de Peak2 del failure swing 1h, no por encima de BB

### Condiciones para early entry SHORT (propuesta)

```
1. RSI 1h formó failure swing bajista confirmado:
   - Peak1 ≥ 50 (tocó o superó el midline)
   - Trough entre Peak1 y Peak2
   - Peak2 < Peak1 (no superó el pico anterior)
   - RSI rompió por debajo del Trough (CONFIRM_GAP ≥ 2 pts)

2. RSI 1h actual < 50 (por debajo del midline después del failure swing)

3. BB 15m: precio en la mitad superior del rango (no necesariamente en la banda)
   → no entrar si el precio ya cayó demasiado desde el centro

4. RSI 15m: en zona 50-65 (no sobrevendido, no en extremo)
```

**Lo que NO hacer:** entrar solo por el failure swing 1h sin contexto 15m.
El 15m debe mostrar que el precio está en posición razonable para el SHORT.

### Condiciones para early entry LONG (propuesta)

```
1. RSI 1h formó failure swing alcista confirmado:
   - Trough1 ≤ 50 (tocó o bajó del midline)
   - Peak entre Trough1 y Trough2
   - Trough2 > Trough1 (mínimos ascendentes)
   - RSI rompió por encima del Peak (CONFIRM_GAP ≥ 2 pts)

2. RSI 1h actual > 50 (por encima del midline después del failure swing)

3. BB 15m: precio en la mitad inferior del rango

4. RSI 15m: en zona 35-50 (no sobrecomprado)
```

---

## Contexto de AVAX 2026-05-26 para comparar mañana

```
Situación al momento de documentar:
  Precio AVAX: ~9.275
  RSI 1h: subió de ~37, plateó en ~49.94/49.82 dos horas, bajó a ~45.81, ahora sube
  BB: precio en rango medio, sin toque de bandas
  Sesgo 1h: bajista (no superó 50, resistencia confirmada)

Hipótesis SHORT: si el RSI 1h forma Peak2 < 50 y rompe el trough → early entry SHORT válido
  Entry estimado: zona ~9.25-9.30
  SL: por encima de Peak2 del RSI 1h (precio en ese momento)
  TP: BB inferior o zona de soporte 1h

Verificar mañana: ¿bajó sin llegar a tocar BB superior? ¿early entry habría funcionado?
```

---

## Priorización

| Idea | Complejidad | Valor esperado | Prioridad |
|---|---|---|---|
| RSI 1h direction (modo soft, penalización score) | Baja | Media | Alta — implementar pronto |
| RSI 1h direction (modo hard, veto adicional) | Baja | Media-alta | Post 30 trades |
| Early entry 1h failure swing | Media | Alta | Post validación manual (3-5 casos) |

**Secuencia recomendada:**
1. Validar manualmente el caso AVAX mañana (¿hubiera funcionado?)
2. Buscar 2-3 casos más en histórico de otros símbolos
3. Si los casos manuales confirman → implementar detection de failure swing en 1h
4. Activar como early entry opcional (flag configurable por símbolo)
