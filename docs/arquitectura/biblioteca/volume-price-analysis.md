# Volume-Price Analysis — VSA y David Paul
## Agregado: 2026-06-10

---

## Linaje intelectual

Wyckoff (1930s) → Tom Williams (formalizó VSA, Tradeguider) → **David Paul** (educador/practicante)

David Paul no inventó el framework — lo popularizó como pedagogo, especialmente el setup del **Spring**: el último shakeout por debajo del soporte antes del markup.
> *"It's not called a spring for nothing — when it goes, it goes."* — David Paul

---

## Las 4 leyes de volumen (VSA / David Paul)

| Barra | Volumen | Spread | Cierre | Señal |
|---|---|---|---|---|
| Baja | Alto | Amplio | Cerca de mínimo | Distribución (oferta domina) |
| Sube | Alto | Estrecho | Cerca de mínimo | Debilidad oculta (oferta absorbe el rally) |
| Baja | Bajo | Estrecho | — | Sin oferta → bullish (vendedores agotados) |
| Sube | Bajo | — | — | Sin demanda → bearish (compradores ausentes) |

### La regla maestra: Esfuerzo sin Resultado

**Volumen (esfuerzo) que no produce movimiento de precio (resultado) = el lado opuesto está absorbiendo.**

- Barra alcista con volumen alto pero rango estrecho o cierre bajo → oferta entrando en el rally → distribución
- Barra bajista con volumen alto pero precio no logra bajar → demanda absorbiendo → acumulación

Esto es la Ley del Esfuerzo/Resultado de Wyckoff aplicada vela por vela.

---

## Los 4 escenarios de mercado (David Paul)

```
ACUMULACIÓN (fondo): price spike up → volume debe subir con el spike
DISTRIBUCIÓN (techo): price cae → volume sube; price spike up → volume CAE
MERCADO ALCISTA: price sube → volume sube; price cae → volume cae
MERCADO BAJISTA: price cae → volume sube; price rally → volume cae
```

**La divergencia volumen/precio es la señal.** Si precio hace nuevos máximos pero volumen cae → el rally no tiene respaldo → probable reversión.

---

## CVD — Cumulative Volume Delta (implementación moderna)

El CVD es la suma acumulada del delta de órdenes (buy volume - sell volume). En futuros perpetuos es la mejor proxy del pressure real porque el volumen es centralizado y confiable.

**Señales CVD:**
- Precio en nuevo máximo + CVD declining → divergencia bajista (oferta dominando)
- Precio en nuevo mínimo + CVD rising → divergencia alcista (absorción)

**Precisión empírica en crypto (estudios ML):** 55-65% en frames diario/minutal. Modesto pero consistente — suficiente como filtro, no como trigger standalone.

---

## Conexión con nuestro sistema

### Lo que el IC Matrix ya captura implícitamente

El RSI Failure Swing de Wilder es una proxy del esfuerzo/resultado:
- RSI hace nuevo máximo → precio debería seguir → si RSI no puede superar el pico anterior (Failure Swing) → esfuerzo sin resultado → señal de agotamiento

### Oportunidades de integración (para evaluar)

**Filtro de calidad de entrada — "No demand bar":**
Si la vela del pico M1 tiene volumen bajo (no demand) el rally es más débil → mayor convicción en el SHORT.
Si la vela del pico M1 tiene volumen alto pero spread estrecho (absorción) → distribución activa → mayor convicción.

**Gate de invalidación:**
Si el RSI llega a la zona 55-60 pero el volumen en esas velas es creciente (no decreciente) → el mercado tiene demanda real → M1-B puede ser prematuro.

**Mantis:**
El escenario de distribución de David Paul ("price spike up con volumen cayendo") es exactamente el setup que Mantis busca. CVD divergence podría ser un gate adicional de calidad.

### Limitación real en crypto

El volumen en perpetuos de Binance es **relativamente confiable** (centralizado, sin fragmentación entre exchanges para el par específico). Pero hay ruido por:
- Wash trading (menor en futuros que en spot pero existe)
- Bots de market making que generan volumen sin intención direccional
- Funding payments que mueven precio sin volumen de mercado

**Conclusión:** el volumen en 15m y 4h tiene señal, pero con más ruido que en mercados tradicionales. Usar como confirmador secundario, no como filtro primario.

---

## Fuentes

- Spring Hunter: thespringhunter.com — análisis detallado del setup Spring
- Wyckoff VSA: market-bulls.com/wyckoff-volume-spread-analysis
- Tradeguider (Tom Williams): tradeguider.com
- CVD divergence: bookmap.com/blog
- CVD en crypto futures: phemex.com/academy
- Estudio ML + volumen: arxiv.org/pdf/2410.06935

---

## Ver también

- `art-attack.md` → Wyckoff (acumulación/distribución como campañas)
- `mec-c-observer-planning.md` → Peak1/Peak2 como Wyckoff multi-wave distribution
