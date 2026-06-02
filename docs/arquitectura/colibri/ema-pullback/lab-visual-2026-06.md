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

*Creado: 2026-06-01 — lab visual en progreso*
