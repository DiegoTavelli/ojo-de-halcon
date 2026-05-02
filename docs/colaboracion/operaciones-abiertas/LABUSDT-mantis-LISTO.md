# LABUSDT — SHORT Mantis | Scanner activo — esperando entrada

> Briefing para el Trader. Estado al 2026-05-02 ~21hs ARG.
> Scanner corriendo en PM2. Cuando se confirme el techo, el Ingeniero ejecuta.

---

## Estado actual

```
🔵 FASE 3 — Scanner activo, esperando señal de techo
   PM2: mantis-LABUSDT  online (id:3)
   Pump high registrado: $1.4863
```

---

## Por qué esta moneda

LABUSDT hizo +121% en 24 horas sin catalizador fundamental claro.

```
Pump desde mínimo:  +121%   ($0.672 → $1.486)
Precio actual:      $1.473  (−0.9% del techo — sigue arriba)
Volumen al momento: cayó −96% vs pico de 4h ← compradores agotados
RSI 1h:             87.2  ← sobrecompra extrema
Funding rate:       0.1723% y subiendo ← longs pagando caro por mantenerse arriba
  Historial: 0.02% → 0.08% → 0.12% → 0.17%  (escalada confirmada)
```

**El funding en escalada es la señal más confiable:** quien está long arriba está pagando
0.17% cada 8 horas para mantener la posición. Eso crea presión de cierre permanente.

---

## Qué está esperando el scanner (las 4 condiciones)

| Condición | Estado ahora | Necesita |
|---|---|---|
| RSI 1h > 72 | ✅ 87.2 | ya cumple |
| Funding > 0.03% | ✅ 0.1723% | ya cumple |
| Volumen declinando | ✅ −96% vs pico | ya cumple |
| 2 velas 15m rojas desde el high | ⏳ aún no | **esta falta** |

Cuando aparezcan 2 velas 15m rojas consecutivas → `ALERT:MANTIS:ENTRY_SIGNAL` → Ingeniero entra.

---

## La estrategia de entrada (cuando se active)

```
Tipo:       SHORT  (precio va a bajar — el pump se revierte)
Entrada:    LIMIT un poco sobre el precio actual (mejor precio)
Leverage:   7x  isolated

SL estructural: $1.4863 × 1.025 = $1.5235
  ← sobre el pico + 2.5% buffer
  ← NO es % fijo desde entrada: lección aprendida con TAGUSDT y BUSDT

TP sugerido: $1.10–$1.15  (zona de soporte anterior, −25% aprox)
  ← después se evalúa reemplazar por Trailing Stop según momentum
```

**Sizing estimado (con disponible ~$460, 7x, SL estructural ~3.5% desde entry):**
```
Score 8-9   → margen ~$57   riesgo ~$6
Score 10-11 → margen ~$95   riesgo ~$10
```
El Ingeniero calcula el score exacto y el sizing antes de ejecutar.

---

## Recorrido potencial

```
Precio actual:  $1.47
EMA 99 (1h):    $0.74   ← soporte estructural de largo plazo
Distancia:      −49%

TP conservador: $1.10   → −25%  → con $95 margen y 7x: +$165 aprox
TP agresivo:    $0.90   → −38%  → con $95 margen y 7x: +$250 aprox
```

---

## Riesgos del trade

```
⚠️  Pump puede tener otra leg: si BTC sube fuerte (+3% en 1h) puede arrastrar alts
⚠️  Hora ARG 20-23hs: volumen bajo — la entrada puede demorar horas en confirmarse
⚠️  Spike final: el precio puede hacer +3-5% antes de revertir (SL estructural lo cubre)
```

---

## Lo que no hacés vos

- El scanner corre solo: `pm2 logs mantis-LABUSDT` para ver los ticks si querés seguirlo
- El Ingeniero ejecuta la entrada cuando llega la señal
- El Ingeniero pone SL + TP automáticamente post-entrada

---

## Cómo seguir el scanner (opcional)

```powershell
# Ver ticks en tiempo real
npx pm2 logs mantis-LABUSDT

# Ver estado de todos los procesos
pm2 status

# Si querés parar el scanner sin entrar
npx pm2 delete mantis-LABUSDT
```

---

## PM2 ahora mismo

```
│ 0  │ motor           │ online │
│ 1  │ detector        │ online │  ← SMC+BB SOLUSDT
│ 3  │ mantis-LABUSDT  │ online │  ← esperando techo ← nuevo
```
