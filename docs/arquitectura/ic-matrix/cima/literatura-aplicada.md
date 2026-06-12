# CIMA — Literatura Aplicada

**Fecha:** 2026-06-12  
**Contexto:** fundamentos teóricos que sustentan el mecanismo CIMA del IC Matrix.

---

## 1. Cardwell (1994) — La fuente directa

**Obra:** *RSI: The Complete Guide* — Andrew Cardwell, 1994.

### Range Rules (Reglas de Rango)

Cardwell observó que el RSI no se comporta igual en todos los mercados.
En lugar de ser un oscilador "universal" con zonas fijas (30-70), el RSI tiene rangos
dinámicos que dependen de la tendencia:

```
Mercado alcista (uptrend):  RSI oscila entre 40-80
                              suelo ~40, techo ~80
Mercado bajista (downtrend): RSI oscila entre 20-60
                              suelo ~20, techo ~60
```

**Aplicación en CIMA:**  
Cuando S1 4h = BEAR, el techo natural del RSI 15m es ~60.
Un pico en [48,62) NO es "RSI moderado" — es el techo máximo disponible en ese régimen.
CIMA opera exactamente sobre ese techo: el RSI llegó tan alto como el mercado bajista lo permite.

### Negative Reversal (Reversión Negativa)

El patrón más específico de Cardwell para señales bajistas:

```
1. RSI forma un pico A en zona alta (ej: 71)
2. RSI retrocede, luego hace un nuevo pico B más bajo (ej: 55)
3. Mientras tanto, el precio hizo un nuevo máximo
   → divergencia RSI/precio: el momentum no confirma el precio
4. Señal: el impulso comprador se agotó antes de retestear el máximo previo
```

En CIMA, esto se implementa como:
- Pico 1h previo = punto A
- Pico 15m actual = punto B
- `lhMagnitude` = A - B (cuánto más bajo llegó el impulso)

**Por qué 1h y no 15m para el pico previo:**  
El pico 15m varía demasiado (ruido). El pico 1h consolida 4 velas 15m y da una
referencia más estable de cuál fue el impulso "real" previo del mercado.

### Positive Reversal (Reversión Positiva) — LONG

El espejo simétrico:

```
1. RSI forma un trough A muy bajo (ej: 28)
2. RSI rebota, luego forma un nuevo trough B más alto (ej: 45)
3. El precio puede haber hecho un nuevo mínimo, pero RSI no lo confirma
4. Señal: la presión vendedora se debilitó — acumulación silenciosa
```

**Asimetría validada en h36:**  
Para LONG, la magnitud del higher low tiene un comportamiento opuesto al SHORT:
- SHORT: mayor magnitud → mayor OOS WR (90.5% en LH≥15pp)
- LONG: mayor magnitud → MENOR OOS WR (74.2% en LH≥15pp)

Interpretación: un higher low muy grande en LONG significa que el precio YA rebotó
fuertemente desde el trough anterior. Entrar ahora es entrar tarde en un rebote avanzado.
Para LONG, los patrones de magnitud moderada (5-10pp) son más confiables que los extremos.

---

## 2. Wilder (1978) — El failure swing como base

**Obra:** *New Concepts in Technical Trading Systems* — J. Welles Wilder, 1978.

### El Failure Swing de Wilder

```
Bearish Failure Swing:
  1. RSI sube por encima de 70 (M1 en zona extrema)
  2. RSI retrocede (trough = pullback)
  3. RSI intenta rebotar pero NO supera el pico anterior → Failure
  4. RSI rompe el trough → señal de entrada (M2)
```

M1A implementa el Failure Swing clásico de Wilder en zona extrema (≥60 con adaptación Cardwell).

CIMA implementa una extensión: el "failure" ocurre a nivel 1h, no en la misma vela.
El pico 1h anterior es el "techo" que el impulso actual no puede superar.
La vela 15m actual es el "intento fallido" de ese techo.

### La distinción clave: agotamiento vs confirmación

Wilder: *"La mayoría de los traders buscan confirmación. El RSI mide el agotamiento."*

CIMA opera en la lógica del agotamiento:
- No espera que el precio haga un nuevo máximo y baje (eso es confirmación)
- Detecta que el **impulso de RSI se agotó antes de llegar** donde llegó antes
- La entrada es en el momento del agotamiento, con el drop de 3pp como confirmación mínima

---

## 3. Elder (1993) — Triple Screen aplicado

**Obra:** *Trading for a Living* — Alexander Elder, 1993.

### Triple Screen en IC Matrix

```
Pantalla 4h (macro):  S1 = BEAR/BULL → árbitro de dirección
Pantalla 1h (medio):  RSI peaks/troughs → contexto del impulso
Pantalla 15m (micro): Pico RSI actual → punto de entrada
```

CIMA usa la pantalla 1h de una manera que el IC Matrix original no usaba:
en lugar de solo mirar el nivel de RSI 1h al momento de la señal (`ctx1h.rsi`),
CIMA mira la **historia reciente de extremos RSI 1h** (último pico/trough).

Esto es más fiel al espíritu del Triple Screen de Elder:
la pantalla 1h debe dar información de **tendencia**, no solo de nivel puntual.

### El RSI Inteligente (idea-rsi-inteligente-2026-06-08.md)

La idea documentada en junio 2026 de "RSI con memoria" y "lower highs en 1h"
es exactamente lo que CIMA implementa. La documentación de esa sesión identificó:

> "Lower highs en RSI = la presión vendedora aumenta en cada rebote.
> RSI < 50 = ya cruzó la línea media, sesgo bajista confirmado."

CIMA toma esa intuición y la operacionaliza como:
- Detectar el pico/trough 1h previo dentro de una ventana de 16h
- Calcular la magnitud del lower high/higher low
- Incorporarlo al score de calidad como `lhScore` (0-3)

---

## 4. David Weis (2013) — Volumen como voto pendiente

**Obra:** *Trades About to Happen* — David Weis, 2013.

> "El volumen es el voto del mercado. Si el precio sube sin volumen, el mercado se abstiene."

El score CIMA actual no incluye volumen relativo. Weis diría que un pico RSI sin volumen
(el mercado "se abstuvo" de confirmar el impulso) es una señal más fuerte.

**Pendiente de validación:** agregar `volScore` al score CIMA:
- volumen de la vela del pico < 0.8 × promedio últimas 20 velas → +1
- volumen < 0.6 × promedio → +2

El episodio RENDERUSDT (2026-06, RSI 56.73 en 1h con double peak sin volumen)
fue la primer observación en esta dirección.

---

## 5. El principio de Feynman — La guarda ante overfitting

> "El primer principio es que no debes engañarte a ti mismo — y tú eres la persona más fácil de engañar."

El diseño de CIMA fue deliberadamente conservador:
- El patrón Cardwell se valida como CONDICIÓN del score, no como gate binario
- El score sin gate Cardwell (Tabla 3b h36) tiene OOS MAYOR que con gate
- Esto nos dice que el score es autovalidado — no puede haber circularity en los datos
- El threshold ≥5 fue elegido por el salto en el gradiente (score 4→5: +4.5pp OOS),
  no por búsqueda de mejor resultado

**Test de robustez que valida la arquitectura:**
- Score ≥5 con gate Cardwell: OOS=86.6%
- Score ≥5 sin gate Cardwell: OOS=86.7%
- La diferencia de 0.1pp indica que el score captura la señal sin necesidad del gate

---

## 6. Resumen: cómo se relaciona cada teoría con el código

| Concepto teórico | Autor | Implementación en CIMA |
|---|---|---|
| Range Rules (RSI techo ~60 en bear) | Cardwell | Zona [48,62) con S1 4h = BEAR |
| Negative Reversal (lower high) | Cardwell | `lhScore` basado en pico 1h previo |
| Positive Reversal (higher low) | Cardwell | `lhScore` LONG con troughs 1h |
| Failure Swing (momentum exhaustion) | Wilder | Drop ≥3pp como confirmación |
| Triple Screen (macro→medio→micro) | Elder | S1 4h → ctx1h → m1Rsi 15m |
| RSI con memoria (lower highs en 1h) | (interno 2026) | `build1hRsiPeaks/Troughs()` |
| Volumen como voto | Weis | PENDIENTE: `volScore` en h37 o h38 |
