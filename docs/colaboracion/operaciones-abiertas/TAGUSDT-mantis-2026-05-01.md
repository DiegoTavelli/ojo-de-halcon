# TAGUSDT — SHORT Mantis | Abierta 2026-05-01

> Briefing para el Trader. Estado al 2026-05-02.
> Datos en vivo: pedile al Ingeniero `BinanceCustomFuturesAccount` si querés números frescos.

---

## Estado de la posición

```
Par:        TAGUSDT SHORT
Entrada:    $0.0009496  (2026-05-01)
Cantidad:   320,670 qty
Margen:     $43.50 USDT  (7x leverage, isolated)
```

```
Mark price: $0.000810   (−14.7% desde entrada)
PnL actual: +$44.79     (+102% ROI sobre margen)
```

---

## Protecciones activas

```
Stop Loss:     ninguno  ← removido intencionalmente (ver nota abajo)
Trailing Stop: BUY — trigger $0.0008646 — callback 6%
               algoId: 3000001412357070
```

**¿Por qué sin SL fijo?**
Lección de BUSDT: el spike de pump tocó el SL justo antes de que el precio cayera como esperábamos. Con SL estructural sobre el pump high hubiera sobrevivido. En TAGUSDT decidimos removerlo y dejar solo el TS para evitar ese ruido.

**Estado del Trailing Stop:**
El precio actual ($0.000810) ya está por debajo del trigger ($0.0008646). El TS está persiguiendo al precio. Si el precio rebota +6% desde el mínimo que haya tocado, Binance cierra automáticamente. **No requiere intervención.**

---

## Contexto del trade

- **Pump original:** +133% sin catalizador fundamental claro
- **Por qué entramos SHORT:** agotamiento confirmado — RSI sobreextendido, funding positivo, volumen en descenso
- **Estrategia:** Mantis — esperar techo confirmado, entrar SHORT, dejar que la reversión juegue
- **El TP fijo ($0.00075) fue reemplazado por TS** porque el precio continuó bajando más de lo esperado y el Ingeniero recomendó capturar más recorrido

---

## Lo que no tenés que hacer

- ❌ No poner SL — decisión tomada
- ❌ No tocar el Trailing Stop — está calibrado
- ❌ No lanzar tp-watcher en PM2 — ya no aplica, el TS reemplazó al TP fijo

---

## Lo que sí podés hacer (opcional)

- Revisar el precio en la app y ver cuánto bajó desde el trigger del TS
- Si el precio llega a zonas de soporte fuerte (ej. $0.0006–0.00065), evaluar con el Ingeniero si reducir posición o ajustar callback a 4%
- Si BTC hace pump fuerte (+5% en 1h), avisar — podría arrastrar alts al alza y activar el TS antes de lo esperado

---

## Cuando cierre

La posición la cierra Binance automáticamente via Trailing Stop. Cuando veas que ya no aparece en tus posiciones abiertas:

1. Avisale al Ingeniero con el PnL final
2. El Ingeniero actualiza `capital-state.json` (borra la entrada de TAGUSDT)
3. Calcular surplus: si balance > $500 target → enviar excedente a Spot

---

## PM2 que tenés que ver

```
pm2 status
```
```
│ 0  │ motor     │ online │  ← NestJS, gestiona entradas/salidas Mantis
│ 1  │ detector  │ online │  ← SMC+BB scanner SOLUSDT (Pilar 2)
```
Estos dos deben estar siempre online. Si alguno está `errored` o `stopped` → avisá al Ingeniero.
