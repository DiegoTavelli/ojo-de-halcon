# 🦗 Mantis

**Rol:** Scanner pre-entrada — short en exhaustión de pump  
**Capa:** Pilar 2 — capital de riesgo  
**Vive en:** Motor NestJS (`MantisService`)

---

## Quién es Mantis

Mantis es paciente. No entra porque el precio bajó, ni porque el pump fue grande, ni
porque el trader lo pida. Mantis espera el momento exacto en que el pump se agota —
y solo entonces, con score ≥7, abre el short.

Su mayor valor no es la ejecución: es el filtro. El 90% de las veces va a decir
"todavía no". Eso es éxito, no indecisión.

Lección fundacional (LABUSDT 2026-05-02): entrada manual con score bajo → -$240.
El score ≥7 con divergencia bajista confirmada existe exactamente para filtrar esos casos.

---

## Qué hace

1. **Escanea** cada 60 segundos: RSI 1h, velas 15m, volumen, funding
2. **Califica** con score 0-12 basado en señales de agotamiento
3. **Entra** solo si score ≥7 (ENTRY_SIGNAL) — nunca antes
4. **Delega** la posición abierta al Operador (TpWatcherService) automáticamente
5. **Reporta** cierre con outcome en `ALERT:MANTIS:POSITION_CLOSED`

---

## Cuándo activarlo

Cuando hay un pump de 50-300%+ en una coin sin fundamento real y querés esperar
el techo confirmado para entrar en short. **No es para pumps con narrativa activa.**

**Investigación obligatoria antes de activar** (3 capas — ver `docs/investigacion-tokens/README.md`):
- ¿Listing reciente en exchange grande (<7 días)? → NO activar
- ¿Call channels coordinados? → NO shortear
- ¿Wallet concentración extrema? → revisar antes

---

## Cómo activarlo

```
"Activá Mantis en [SÍMBOLO] — pump_high=[precio_del_pico]"
```

Claude ejecuta:
```powershell
Invoke-RestMethod -Method POST "http://localhost:7331/mantis/activate" `
  -ContentType "application/json" `
  -Body '{"symbol":"XXXUSDT","pump_high":0.052,"capital":50,"leverage":7}'
```

---

## Alertas que emite (escuchar en pm2 logs motor)

| Alert | Score | Acción de Claude |
|-------|-------|-----------------|
| `ALERT:MANTIS:ENTRY_SIGNAL` | ≥7 | Ejecutar SHORT + SL + TP automáticamente |
| `ALERT:MANTIS:PARTIAL_SIGNAL` | 5-6 | Evaluar contexto — funding bajo = nunca entrar |
| `ALERT:MANTIS:POSITION_CLOSED` | — | Log de cierre (TP/SL/MANUAL) |

---

## Regla absoluta

**Sin ENTRY_SIGNAL del scanner no hay entrada. Aunque el trader lo pida.**  
Si el trader dice "dale" sin señal → aplicar Protocolo Paños Fríos antes de cualquier cosa.

---

## Protocolo completo

→ `docs/equipo/agentes/mantis/mantis.md`  
→ Investigación previa: `docs/investigacion-tokens/README.md`
