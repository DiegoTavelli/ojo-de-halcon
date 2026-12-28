# Detección de Candidatos — Mantis

Cómo encontrar tokens con potencial Mantis antes o durante el pump.
El objetivo no es shortear cualquier pump — es identificar el pump
que todavía no terminó para entrar en el momento de exhaustion.

---

## El problema de timing

Cuando un token aparece en Binance con +30% en 24h, hay dos escenarios:

```
A) Todavía en pump activo → el pump puede seguir 1-3 días más → Mantis posible
B) Ya en distribución → el pico fue hace horas → entrada tardía, riesgo alto
```

La diferencia se detecta con el perfil de pump (velocidad, volumen, días activo)
y con los datos de Binance sobre el token (cuándo listó, qué tipo de listing).

---

## Fuente 1 — Binance Futures nuevos perpetuos

**Por qué es la mejor fuente:**
Binance anuncia los nuevos perpetuos 12-48h antes del listing.
Si un token lista en Futuros, podemos hacer Capa 0 inmediatamente,
antes de que ocurra el pump principal.

**Cómo acceder:**
```
Claude consulta al inicio de sesión:
→ binance.com/en/support/announcement/new-cryptocurrency-listing?c=48
→ Filtra: "Perpetual Contract" en el título
→ Reporta tokens listados en los últimos 7 días
```

**Qué hacer con cada token nuevo:**
1. Ejecutar Capa 0 inmediatamente (supply, FDV, equipo, vesting)
2. Si Capa 0 roja → marcar como "candidato Mantis/Bomb post-pump"
3. Registrar precio de listing como referencia base
4. Watchlist activa: monitorear si empieza pump sostenido

**Limitación:** el pump principal puede ocurrir en spot/DEX antes del listing en Futuros.
Los Futuros suelen listarse 24-72h después del pump inicial.
Por eso es más una fuente de preparación que de detección en tiempo real.

---

## Fuente 2 — Binance Alpha

**Qué es:** tokens de stage temprana listados en Binance Wallet/Alpha.
Algunos eventualmente migran a Spot y Futuros — ese es el pump que nos interesa.

**URL de referencia:**
```
binance.com/en/price/binance-alpha
```

**Limitación importante:** la mayoría de tokens Alpha no tiene Futuros perpetuos.
Mantis requiere SHORT en perpetuos. Solo son relevantes los que luego listan en Futuros.

**Uso recomendado:** revisar semanalmente si algún token Alpha tiene futuros anunciados.
Si anuncia listing en Futuros → ejecutar Capa 0 antes del listing.

---

## Fuente 3 — Binance Futures UI (detección en tiempo real)

Diego ve en la pantalla de Futuros qué tokens subieron > 30% en 24h.
Esta es la fuente más directa pero más tardía.

**Cuándo es útil:**
- Token subió 30-50% pero el pump lleva solo 1-2 días → todavía en fase activa
- RSI 4h no está en 80+ → no llegó al techo todavía
- Volumen 4h todavía creciente → distribución no empezó

**Cuándo ya es tarde:**
- Token subió >100% en < 48h → distribución casi segura
- RSI 4h > 80 y velas con mechas largas arriba → techo formándose o ya formado
- Volume ratio 4h en caída (< 50% del pico) → ya en agotamiento

---

## Protocolo de detección semanal (5 min)

```
LUNES al inicio de sesión:
1. Claude consulta anuncios Binance → tokens con "Perpetual Contract" en últimos 7 días
2. Para cada token nuevo → Capa 0 rápida (supply, FDV)
3. Si Capa 0 roja → agregar a watchlist con precio de referencia
4. Revisar watchlist anterior → ¿algún candidato empezó a pumpear?

DURANTE LA SEMANA:
5. Diego avisa cuando ve un token con +30% en Futuros
6. Verificamos si está en watchlist o es nuevo
7. Si es nuevo → pipeline completo de investigación (4 capas)
8. Si está en watchlist con Capa 0 ya hecha → ir directo a Capa 3+4
```

---

## Caso BTW (junio 2026) — ejemplo de detección

```
Fuente:       Binance Futures nuevo perpetual (4 jun 2026)
Capa 0:       Supply 22% circulante, TGE marzo 2026 → AMARILLO (no rojo)
Pump:         +100%+ desde listing en días previos
ATR 1h:       $0.01 = 10.3% del precio → volatilidad extrema
Detección:    Diego vio en pantalla Binance con +30% 24h

Lección:      Con Capa 0 hecha de antemano (cuando listó el 4-jun),
              ya sabíamos que era candidato cuando apareció el pump.
              Sin el protocolo semanal → reacción tardía.
```

---

## Watchlist — formato estándar

Cada candidato en watchlist incluye:

```
TOKEN:     BTWUSDT
Fuente:    Listing Futuros 2026-06-04
Capa 0:    🟡 Supply 22%, TGE mar-2026, no rojo
Capa 4:    🟢 Sin investigadores (al 2026-06-14)
Precio ref: $0.028 (listing) | Precio actual: $0.097 (+246%)
Estado:    En pump activo — esperar señal de exhaustion 15m
Acción:    Mantis si failure swing confirmado + volumen drop > volumen pump
```
