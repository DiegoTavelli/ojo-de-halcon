# Mantis â€” PrÃ³xima operaciÃ³n | Sistema listo

> El motor estÃ¡ encendido y Mantis estÃ¡ listo para activar en cualquier momento.
> Ver protocolo completo en `docs/equipo/agentes/mantis/mantis.md`.

---

## CÃ³mo activar

```
"ActivÃ¡ Mantis en XXXUSDT â€” pump_high=X.XXX"
```

El Ingeniero hace el anÃ¡lisis completo y activa el scanner.

---

## Candidatos ideales

```
âœ… Pump +50% o mÃ¡s en las Ãºltimas 4-24h
âœ… Volumen alto durante el pump, bajando ahora
âœ… Sin catalizador fundamental claro
âœ… Funding positivo y creciendo
âœ… No es BTC ni ETH

âŒ Funding negativo o cero
âŒ BTC en pump fuerte simultÃ¡neo (+3% en 1h)
âŒ Listing reciente en exchange grande (<7 dÃ­as)
âŒ Ya bajÃ³ >30% desde el high
```

---

## SL estructural â€” regla mÃ¡s importante

```
SL = pump_high Ã— 1.025   (sobre el pico + 2.5% buffer)
```

Nunca porcentual desde entry. Validado en TAGUSDT y BUSDT.

---

## Recordar antes de activar

Aplicar 3 capas de investigaciÃ³n (`docs/analisis-mercado/investigacion-tokens/README.md`):
1. Perfil del pump: listing reciente, market cap
2. Narrativa y comunidad: Twitter, call channels coordinados
3. Riesgo estructural: wallets concentrados, funding, producto real

Si hay listing reciente <7 dÃ­as â†’ NO activar Mantis. Esperar 48-72h.
Si hay call channels activos â†’ NO shortear.

