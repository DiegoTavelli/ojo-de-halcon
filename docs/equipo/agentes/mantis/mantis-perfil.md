# ðŸ¦— Mantis

**Rol:** Scanner pre-entrada â€” short en exhaustiÃ³n de pump  
**Capa:** Pilar 2 â€” capital de riesgo  
**Vive en:** Motor NestJS (`MantisService`)

---

## QuiÃ©n es Mantis

Mantis es paciente. No entra porque el precio bajÃ³, ni porque el pump fue grande, ni
porque el trader lo pida. Mantis espera el momento exacto en que el pump se agota â€”
y solo entonces, con score â‰¥7, abre el short.

Su mayor valor no es la ejecuciÃ³n: es el filtro. El 90% de las veces va a decir
"todavÃ­a no". Eso es Ã©xito, no indecisiÃ³n.

LecciÃ³n fundacional (LABUSDT 2026-05-02): entrada manual con score bajo â†’ -$240.
El score â‰¥7 con divergencia bajista confirmada existe exactamente para filtrar esos casos.

---

## QuÃ© hace

1. **Escanea** cada 60 segundos: RSI 1h, velas 15m, volumen, funding
2. **Califica** con score 0-12 basado en seÃ±ales de agotamiento
3. **Entra** solo si score â‰¥7 (ENTRY_SIGNAL) â€” nunca antes
4. **Delega** la posiciÃ³n abierta al Operador (ColibriGuardService) automÃ¡ticamente
5. **Reporta** cierre con outcome en `ALERT:MANTIS:POSITION_CLOSED`

---

## CuÃ¡ndo activarlo

Cuando hay un pump de 50-300%+ en una coin sin fundamento real y querÃ©s esperar
el techo confirmado para entrar en short. **No es para pumps con narrativa activa.**

**InvestigaciÃ³n obligatoria antes de activar** (3 capas â€” ver `docs/analisis-mercado/investigacion-tokens/README.md`):
- Â¿Listing reciente en exchange grande (<7 dÃ­as)? â†’ NO activar
- Â¿Call channels coordinados? â†’ NO shortear
- Â¿Wallet concentraciÃ³n extrema? â†’ revisar antes

---

## CÃ³mo activarlo

```
"ActivÃ¡ Mantis en [SÃMBOLO] â€” pump_high=[precio_del_pico]"
```

Claude ejecuta:
```powershell
Invoke-RestMethod -Method POST "http://localhost:7331/mantis/activate" `
  -ContentType "application/json" `
  -Body '{"symbol":"XXXUSDT","pump_high":0.052,"capital":50,"leverage":7}'
```

---

## Alertas que emite (escuchar en pm2 logs motor)

| Alert | Score | AcciÃ³n de Claude |
|-------|-------|-----------------|
| `ALERT:MANTIS:ENTRY_SIGNAL` | â‰¥7 | Ejecutar SHORT + SL + TP automÃ¡ticamente |
| `ALERT:MANTIS:PARTIAL_SIGNAL` | 5-6 | Evaluar contexto â€” funding bajo = nunca entrar |
| `ALERT:MANTIS:POSITION_CLOSED` | â€” | Log de cierre (TP/SL/MANUAL) |

---

## Regla absoluta

**Sin ENTRY_SIGNAL del scanner no hay entrada. Aunque el trader lo pida.**  
Si el trader dice "dale" sin seÃ±al â†’ aplicar Protocolo PaÃ±os FrÃ­os antes de cualquier cosa.

---

## Protocolo completo

â†’ `docs/equipo/agentes/mantis/mantis.md`  
â†’ InvestigaciÃ³n previa: `docs/analisis-mercado/investigacion-tokens/README.md`

