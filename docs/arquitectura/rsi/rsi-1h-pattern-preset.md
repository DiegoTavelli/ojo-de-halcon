# RSI 1h — Detección de patrón → selección de parámetros de la operación

## Estado: DISEÑADO — pendiente de implementar

## Concepto central

El sistema actual tiene dos capas bien definidas:

```
CAPA 1 — Score system (existente, no tocar)
  BB touch + SMC + RSI gate + funding
  → Binario: SÍ entro / NO entro
  → Determinístico, limpio, probado

CAPA 2 — RSI 1h pattern context (nueva)
  Detecta el patrón activo en el RSI 1h
  → NO modifica el score ni veta la entrada
  → SELECCIONA el preset de parámetros de la operación
```

**La separación es intencional y valiosa.**
La Capa 1 responde ¿entro?
La Capa 2 responde ¿con qué profundidad y expectativa?

---

## Los patrones y sus presets

### Patrón A — Dead Cat Bounce (DCB)

**Definición:**
```
RSI cayó fuerte desde zona alta (>65)
Rebotó a 50-58 (no logra superar zona neutral-alta)
No puede sostener el rebote → segunda caída probable
RSI < SMA(RSI)  Y  ambos < 55
```

**Lectura:** Bulls intentaron recuperar, agotados en zona neutral. La gravedad toma.

**Preset SHORT:**
```
TP: 2.0% - 3.0% (el mercado ya mostró que cae con fuerza)
SL: igual que siempre (estructural, no porcentual)
Trailing: activación más tardía (dejar correr más)
```

**Ejemplo AVAX 2026-05-26:**
- Spike a ~9.5, RSI subió a ~60-65
- Cayó, rebotó, RSI intentó superar 50 → no pudo → plateau 2h
- Caída confirmada. Precio pasó de 9.282 (entrada hipotética) a zona 9.10-9.20

---

### Patrón B — Failure Swing confirmado en 1h

**Definición:**
```
Peak1 → Trough → Peak2 < Peak1 → rompe Trough (SHORT)
Trough1 → Peak → Trough2 > Trough1 → rompe Peak (LONG)
```

Este es el patrón más robusto (Wilder, validado).

**Preset SHORT / LONG:**
```
TP: 1.5% - 2.0% (más que normal, menos que DCB puro)
SL: igual que siempre
Nota: si Failure Swing 1h + DCB coinciden → usar preset DCB
```

---

### Patrón C — Plateau en zona de decisión

**Definición:**
```
RSI entre 47-53 durante 2+ velas 1h
Viniendo de una dirección clara (>60 o <40 en las últimas 6h)
No logra romper en la nueva dirección
```

**Lectura:** Mercado indeciso, probable continuación de la tendencia previa.

**Preset:**
```
TP: normal (1%)
SL: igual que siempre
Es señal de entry timing, no de profundidad excepcional
```

---

### Patrón D — RSI bajo su propia SMA (momentum confirmado)

**Definición:**
```
RSI < SMA(RSI)  →  SHORT
RSI > SMA(RSI)  →  LONG
La distancia entre ambos indica fuerza del momentum
```

**Nota:** Este patrón suele acompañar a A o B. Solo cuando es el único → preset normal.

**Preset:**
```
TP: 1.0% - 1.5%
Es confirmación, no señal principal
```

---

### Patrón E — Sin patrón identificado (default)

```
RSI dentro del gate 40-60
Sin failure swing, sin DCB, sin plateau claro
→ Preset normal del sistema
   TP: 1%
   SL: estructural
```

---

## Tabla resumen

| Patrón | Señal | TP sugerido | Confianza |
|---|---|---|---|
| DCB (Dead Cat Bounce) | Rebote agotado en neutral | 2.0-3.0% | ⭐⭐⭐ |
| Failure Swing 1h | 4 pasos Wilder confirmados | 1.5-2.0% | ⭐⭐⭐ |
| DCB + Failure Swing | Coincidencia de dos patrones | 3.0-4.0% | ⭐⭐⭐⭐ |
| Plateau en decisión | Aplanchado 2+ velas en 50 | 1.0% | ⭐⭐ |
| RSI < SMA(RSI) solo | Momentum confirma | 1.0-1.5% | ⭐⭐ |
| Sin patrón claro | Default | 1.0% | — |

**SL siempre igual** — estructural, no porcentual. El patrón no cambia el riesgo, cambia la expectativa de ganancia.

---

## Integración en el sistema

### Flujo propuesto

```
1. Score system aprueba (Capa 1) → SÍ entro
2. Consultar RSI 1h → detectar patrón
3. Seleccionar preset según tabla
4. Colocar órdenes con preset seleccionado
5. Loguear: patrón detectado + números RSI usados
```

### Formato de log propuesto

```
ENTRY_APPROVED AVAXUSDT SHORT score=8
RSI_1H_PATTERN: dead_cat_bounce
  rsi_1h=42.33 rsi_1h_sma=50.57 delta=-8.24
  prior_peak=62.1 bounce_top=53.2 (no superó zona neutral)
PRESET_SELECTED: tp=2.5% sl=structural trailing=normal
```

### Qué no hace la Capa 2

- **No modifica el score** → la Capa 1 sigue siendo la única puerta de entrada
- **No veta operaciones** → si el score aprueba, se entra igual (con preset default si no hay patrón)
- **No agrega latencia crítica** → la detección del patrón usa los datos RSI 1h que ya se consultan en el gate

---

## Sobre RSI 15m vs RSI 1h

Roles distintos, no se reemplazan:

| Timeframe | Rol | Cuándo se usa |
|---|---|---|
| RSI 15m | **Trigger táctico** | Failure swing 15m = momento exacto de entrada |
| RSI 1h | **Contexto estratégico** | Patrón 1h = qué profundidad de TP poner |

El 15m dice *cuándo*. El 1h dice *cuánto*.

---

## Casos de estudio

### AVAX 2026-05-26 — DCB verificado

```
Entrada hipotética: SHORT $9.282
RSI 1h en entrada: ~46.79, SMA ~50.57 → RSI < SMA
Patrón detectado: DCB (spike a 9.5, RSI llegó a ~62, rebotó a 50, no pudo)
Preset que hubiera aplicado: TP 2.5%

Resultado real: precio cayó a ~9.10-9.20
Con TP 1% (default): hubiera capturado ~0.09 (1%)
Con TP 2.5% (DCB):   hubiera capturado ~0.21 (2.3%)
Diferencia: +130% de ganancia en el mismo trade
```

→ La verificación de este caso (y 3-5 más) es el criterio para implementar.

---

## Criterio de activación

Implementar cuando:
1. Tengamos 5+ casos de DCB/Failure Swing 1h identificados manualmente → verificar si el TP 2.5% hubiera mejorado resultado
2. Si los 5 casos confirman → implementar detección automática
3. Si hay casos donde DCB + TP 2.5% hubiera sido peor → entender por qué antes de implementar

No requiere los 30 trades del RSI direction filter. Este es un análisis de caso, no estadístico.
