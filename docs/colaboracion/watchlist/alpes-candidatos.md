# Alpes â€” Candidatos en Seguimiento

> Tokens con perfil pump/dump en watchlist para estrategia Alpes.
> Cuando suene una alerta â†’ avisar al Ingeniero con el sÃ­mbolo y cuÃ¡l alerta.
> Ver metodologÃ­a completa en `docs/estrategias/alpes.md`.

---

## En seguimiento activo

### FHEUSDT â€” Alpes Largo (candidato)
**Detectado:** 2026-05-05
**Perfil:** FHE = Fully Homomorphic Encryption â€” narrativa tÃ©cnica de privacidad. Tiene algo detrÃ¡s.
**Pump:** +66% desde mÃ­nimos. Pico: $0.0371.
**Estado:** funding bajo (0.03%) â€” no confirmado como ATH aÃºn.

```
Alertas en Binance app:
  â†‘ $0.0420  â†’ pump continÃºa, nuevo ATH â€” avisarme
  â†“ $0.0310  â†’ techo posible, analizar 6 seÃ±ales Alpes â€” avisarme
  â†“ $0.0250  â†’ colapso iniciado, evaluar entrada SHORT â€” avisarme
```

**SeÃ±ales confirmadas hasta ahora:**
- RSI 1h 79-82 (sobrecompra) âœ…
- Vol declinando (0.27x) âœ…
- Funding 0.03% (bajo â€” necesita >0.08%) âš ï¸
- Pico no retestado âš ï¸

**Pendiente:** funding subir >0.08% + caÃ­da >15% post-pico para confirmar ATH.

---

## Candidatos futuros â€” en maduraciÃ³n (no operar aÃºn)

### PIEVERSEUSDT â€” Alpes Largo (seguimiento)
**Detectado:** 2026-05-05
**ATH:** $1.65 (20 abr 2026) â€” confirmado, 2 semanas sin superar
**Pump:** +61% en 24h catalizado por listing Upbit
**Proyecto:** "TimeFi ecosystem" â€” AI scheduling + blockchain rewards. Producto real, narrativa hype.
**Estado actual:** cotizando ~$0.50 â†’ colapso -70% desde ATH ya en curso
**SeÃ±ales Alpes:**
- $16.5M liquidados en un dÃ­a post-ATH âœ…
- $124M+ liquidaciones acumuladas âœ…
- ATH no superado en 2 semanas âœ…
- Perfil Largo: tiene producto/narrativa real, no meme puro âœ…

```
Alertas sugeridas (cuando tengamos capital libre):
  â†‘ $0.62  â†’ rebote tÃ©cnico, evaluar retesteo de ATH
  â†“ $0.42  â†’ soporte roto, aceleraciÃ³n del colapso
  â†“ $0.33  â†’ zona de acumulaciÃ³n real
```

### AIGENSYNUSDT (Gensyn $AI) â€” evaluar despuÃ©s del 12 mayo
**Detectado:** 2026-05-05
**ATH:** ~$0.11 (29-30 abr 2026) â€” listing simultÃ¡neo en Binance + Coinbase + 3 mÃ¡s
**Pump:** +250% desde lanzamiento ($0.031 â†’ $0.11)
**Proyecto:** red descentralizada de ML â€” GPU idle para AI. Mainnet 22 abr 2026. Producto real.
**Riesgo clave:** solo 1.3B de 10B tokens en circulaciÃ³n â€” unlocks masivos pendientes
**Estado:** listing muy reciente â†’ esperar hasta ~12 mayo para analizar (regla protocolo 48-72h mÃ­nimo)

---

## Descartados / Cerrados

| Token | Fecha | Motivo descarte |
|---|---|---|
| DOGSUSDT | 2026-05-05 | Pump menor, perfil no claro para Alpes |
| LABUSDT | 2026-05-05 | En operaciÃ³n activa (ver operaciones/activas/) |
| MUSDT | 2026-05-05 | Funding 0.02%, vol -96% â€” no confirma Alpes |

---

## CÃ³mo agregar candidato

Cuando detectes un pump >50% en Binance Futures:

```
1. Verificar perfil del token (filtro en alpes.md â†’ Â¿Largo o RÃ¡pido?)
2. Aplicar 3 capas investigacion-tokens/README.md
3. Calcular alertas: pico Ã— 1.13 â†‘ | pico Ã— 0.84 â†“ | pico Ã— 0.67 â†“â†“
4. Agregar secciÃ³n aquÃ­ con fecha y alertas
5. Poner alertas en Binance app
```

