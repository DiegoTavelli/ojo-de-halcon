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

## Descartados / Cerrados

| Token | Fecha | Motivo descarte |
|---|---|---|
| DOGSUSDT | 2026-05-05 | Pump menor, perfil no claro para Alpes |
| LABUSDT | 2026-05-05 | En operación activa (ver operaciones/activas/) |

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
