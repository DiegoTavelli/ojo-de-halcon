# Mantis — Próxima operación | Sistema listo

> El motor está encendido y Mantis está listo para activar en cualquier momento.
> Este archivo es el briefing previo a la próxima entrada.

---

## Qué es Mantis (en 30 segundos)

Mantis es un short autónomo en monedas que acaban de hacer un pump importante (+50–300%).
No entra durante el pump — **espera el techo confirmado**.

```
Vos / Ingeniero detectan el pump
         ↓
Analizamos juntos si el techo ya está formado o si falta
         ↓
Ingeniero lanza el scanner: pm2 start mantis-XXXUSDT
         ↓
Scanner evalúa cada minuto 4 condiciones de agotamiento
         ↓
4/4 condiciones → ALERT:MANTIS:ENTRY_SIGNAL → Motor entra solo
         ↓
Motor pone SL estructural + TP automáticamente
```

---

## Las 4 condiciones del scanner (las que hace el motor solo)

| Condición | Valor | Significado |
|---|---|---|
| RSI 1h | > 72 | Sobreextensión en timeframe horario |
| 2 velas 15m rojas desde el high | confirmado | Reversión iniciada |
| Volumen declinando | sí | Compradores agotados |
| Funding rate | > 0.03% | Longs financian al short — crítico |

**Si funding es 0% o negativo → Mantis no entra. Regla absoluta.**

---

## Lo que necesitás traer cuando encontrés un candidato

Cuando veas una moneda que pumpeó, decile al Ingeniero:

```
"Mirá XXXUSDT, pumpeó X% hoy"
```

El Ingeniero hace el análisis completo (`BinanceCustomFuturesAnalyze`) y te trae:
- RSI actual, funding, velas, volumen
- Veredicto: ¿techo confirmado? ¿pausa? ¿no operar?
- Si hay entrada: parámetros de sizing, SL estructural, TP

---

## Qué monedas buscar

```
✅ Candidatos ideales:
   Pump +50% o más en las últimas 4–24h
   Volumen alto durante el pump, bajando ahora
   Sin catalizador fundamental claro (no es listing real, no es upgrade)
   Funding positivo y creciendo
   No es BTC ni ETH (demasiado liquidos para pumps agotables)

❌ Descartar:
   Funding negativo o cero
   BTC en pump fuerte simultáneo (+3% en 1h) — arrastra alts
   Moneda con listing real en exchange grande (pump puede continuar)
   Ya bajó >30% desde el high — el short ya se perdió
```

---

## Sizing por defecto (7x, SL estructural)

```
Score 8-9   → margen ~$57   (riesgo ~$6 si SL estructural se toca)
Score 10-11 → margen ~$95
Score 12+   → margen ~$142

El Ingeniero calcula el score antes de activar y te lo presenta.
```

---

## SL estructural — la regla más importante

```
SL = pump_high × 1.025   (sobre el pico + 2.5% buffer)

Por qué NO fijo desde entry:
Los pumps hacen spike final antes de revertir. Con SL fijo te saca en el ruido.
Con SL estructural: si supera el pump_high + 2.5% → el análisis estaba mal → salir es correcto.
Si no lo supera → precio cae, trade funciona.

Validado en TAGUSDT: spike no tocó el SL → cayó −14.7% ✅
```

---

## Comando para activar cuando estés listo

Decile al Ingeniero:
```
"Activá Mantis en XXXUSDT — pump_high=X.XXX"
```

Él hace todo lo demás.

---

## PM2 durante una operación Mantis activa

```
│ 0  │ motor            │ online │  ← siempre debe estar
│ 1  │ detector         │ online │  ← siempre debe estar
│ 2  │ mantis-XXXUSDT   │ online │  ← aparece solo al activar (efímero)
│ 3  │ tp-watcher-XXX   │ online │  ← aparece después de la entrada (efímero)
```

Los procesos efímeros (mantis-*, tp-watcher-*) los gestiona el Ingeniero.
Vos solo mirás el status. Si `motor` o `detector` están caídos → avisá.
