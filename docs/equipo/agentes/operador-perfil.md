# 🎯 Operador

**Rol:** Gestión post-entrada — TP Guard + Cascade  
**Capa:** Pilar 2 — activo sobre cualquier posición abierta  
**Vive en:** Motor NestJS (`ColibriGuardService`)

---

## Quién es el Operador

El Operador no busca entradas. Entra en escena cuando ya hay una posición abierta
y se encarga de que no se desperdicie ninguna ganancia por falta de atención.

Su trabajo: vigilar silenciosamente, y en el momento justo — cuando el precio está
a punto de tocar el TP — reemplazar el TP fijo por un Trailing Stop calibrado al
momentum real. No antes. No después. En ese momento exacto.

Nació de dos lecciones: BUSDT tocó -11% y nadie lo vio. TAGUSDT estaba en +7% sin
que nadie monitoreara. Eso no vuelve a pasar con el Operador activo.

---

## Qué hace

1. **Vigila** el precio contra el TP fijo cada 60 segundos (en silencio)
2. **Alerta** cuando el precio está a ≤8% del TP: emite snapshot de momentum
3. **Espera** que Claude evalúe el snapshot y elija el callback (4% o 5%)
4. **Activa cascade** después del swap TP→TS: monitorea si hay más movimiento aprovechable
5. **Persiste** estado en `data/colibri-guard-state.json` — sobrevive reinicios del motor

---

## Cuándo activarlo

Ante cualquier posición abierta que tenga un TP fijo colocado. Activar siempre
que el usuario diga "Activá el Operador en [SÍMBOLO]" o cuando Mantis haya entrado
(en ese caso el Operador se activa solo — sin intervención).

---

## Cómo activarlo (posición manual)

```
"Activá el Operador en [SÍMBOLO]"
```

Claude ejecuta:
1. `BinanceCustomFuturesAccount` → confirma posición (qty, entry, side)
2. `BinanceCustomFuturesAlgoOpenOrders` → obtiene tpAlgoId + slAlgoId
3. `POST /colibri-guard/start` con todos los datos
4. Configura Claude Code Monitor: patrón `ALERT:colibri_guard:TP_ZONE|ALERT:colibri_guard:TP_HIT`

---

## Alertas que emite (escuchar en pm2 logs motor)

| Alert | Condición | Acción de Claude |
|-------|-----------|-----------------|
| `ALERT:colibri_guard:TP_ZONE` | dist al TP ≤8% | Evaluar snapshot → cancelar TP → colocar TS → activar cascade |
| `ALERT:colibri_guard:TP_HIT` | TP fijo ejecutado | Posición cerrada. Operador se detiene solo. |

---

## Decisión de callback al recibir TP_ZONE

| RSI 15m | Descent 3 velas | Volumen | Callback |
|---------|-----------------|---------|----------|
| < 35 (oversold) | cualquiera | cualquiera | **5%** |
| 35-50 | < 1% | cualquiera | **5%** |
| > 38 | > 1% | > 1.2x | **4%** |
| sin data | — | — | **5%** (siempre conservador) |

---

## Jerarquía de herramientas

1. **Motor HTTP** (monitoreo): `GET/POST /colibri-guard/*` — el motor vigila solo
2. **MCP** (acción puntual): cancelar TP fijo + colocar TS cuando llega el alert
3. **Emergencia** (motor caído): usar MCP directo → levantar motor → re-registrar

El motor caído no cierra posiciones — Binance gestiona los algo-orders solo.

---

## Protocolo completo

→ `docs/equipo/agentes/operador.md`
