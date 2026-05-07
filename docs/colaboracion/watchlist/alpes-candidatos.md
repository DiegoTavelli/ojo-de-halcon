# Alpes — Candidatos en Seguimiento

> Tokens con perfil pump/dump en watchlist para estrategia Alpes.
> Cuando suene una alerta → avisar al Ingeniero con el símbolo y cuál alerta.
> Ver metodología completa en `docs/estrategias/alpes.md`.

---

## En seguimiento activo

### FHEUSDT — Alpes Largo (candidato)
**Detectado:** 2026-05-05
**Perfil:** FHE = Fully Homomorphic Encryption — narrativa técnica de privacidad. Tiene algo detrás.
**Pump:** +66% desde mínimos. Pico: $0.0371.
**Estado:** funding bajo (0.03%) — no confirmado como ATH aún.

```
Alertas en Binance app:
  ↑ $0.0420  → pump continúa, nuevo ATH — avisarme
  ↓ $0.0310  → techo posible, analizar 6 señales Alpes — avisarme
  ↓ $0.0250  → colapso iniciado, evaluar entrada SHORT — avisarme
```

**Señales confirmadas hasta ahora:**
- RSI 1h 79-82 (sobrecompra) ✅
- Vol declinando (0.27x) ✅
- Funding 0.03% (bajo — necesita >0.08%) ⚠️
- Pico no retestado ⚠️

**Pendiente:** funding subir >0.08% + caída >15% post-pico para confirmar ATH.

---

## Candidatos futuros — en maduración (no operar aún)

### PIEVERSEUSDT — Alpes Largo (seguimiento)
**Detectado:** 2026-05-05
**ATH:** $1.65 (20 abr 2026) — confirmado, 2 semanas sin superar
**Pump:** +61% en 24h catalizado por listing Upbit
**Proyecto:** "TimeFi ecosystem" — AI scheduling + blockchain rewards. Producto real, narrativa hype.
**Estado actual:** cotizando ~$0.50 → colapso -70% desde ATH ya en curso
**Señales Alpes:**
- $16.5M liquidados en un día post-ATH ✅
- $124M+ liquidaciones acumuladas ✅
- ATH no superado en 2 semanas ✅
- Perfil Largo: tiene producto/narrativa real, no meme puro ✅

```
Alertas sugeridas (cuando tengamos capital libre):
  ↑ $0.62  → rebote técnico, evaluar retesteo de ATH
  ↓ $0.42  → soporte roto, aceleración del colapso
  ↓ $0.33  → zona de acumulación real
```

### AIGENSYNUSDT (Gensyn $AI) — evaluar después del 12 mayo
**Detectado:** 2026-05-05
**ATH:** ~$0.11 (29-30 abr 2026) — listing simultáneo en Binance + Coinbase + 3 más
**Pump:** +250% desde lanzamiento ($0.031 → $0.11)
**Proyecto:** red descentralizada de ML — GPU idle para AI. Mainnet 22 abr 2026. Producto real.
**Riesgo clave:** solo 1.3B de 10B tokens en circulación — unlocks masivos pendientes
**Estado:** listing muy reciente → esperar hasta ~12 mayo para analizar (regla protocolo 48-72h mínimo)

---

## Descartados / Cerrados

| Token | Fecha | Motivo descarte |
|---|---|---|
| DOGSUSDT | 2026-05-05 | Pump menor, perfil no claro para Alpes |
| LABUSDT | 2026-05-05 | En operación activa (ver operaciones/activas/) |
| MUSDT | 2026-05-05 | Funding 0.02%, vol -96% — no confirma Alpes |

---

## Cómo agregar candidato

Cuando detectes un pump >50% en Binance Futures:

```
1. Verificar perfil del token (filtro en alpes.md → ¿Largo o Rápido?)
2. Aplicar 3 capas investigacion-tokens/README.md
3. Calcular alertas: pico × 1.13 ↑ | pico × 0.84 ↓ | pico × 0.67 ↓↓
4. Agregar sección aquí con fecha y alertas
5. Poner alertas en Binance app
```
