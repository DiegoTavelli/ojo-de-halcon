# Red Flags — Señales de Alarma por Categoría

Referencia rápida para identificar tokens peligrosos para Mantis.
Cada sección tiene señales ordenadas de más a menos críticas.

---

## 🔴 Tokenomics — Los más importantes

Estas señales determinan si el token PUEDE ser manipulado estructuralmente,
independiente de lo que muestre el técnico.

| Señal | Umbral de alarma | Por qué importa |
|---|---|---|
| Supply circulando bajo | < 15% | El precio se puede mover con poco capital — los insiders controlan todo |
| Supply en equipo+investors | > 40% | Más del 40% con incentivo de vender en cada pump |
| Múltiplo de presale | > 10x sobre precio actual | Cada holder de presale tiene incentivo enorme de salir en cualquier pump |
| Vesting pendiente | > 12 meses | Presión vendedora garantizada por estructura — el colapso puede tardar meses |
| TGE reciente | < 90 días | Insiders aún bloqueados, cuando unlockean = presión masiva |
| FDV/Market Cap ratio | > 20x | Si el FDV es 20x el market cap, casi todo el supply aún no circula |

**El ratio más útil:**
```
Float peligroso = (supply_circulante / supply_total) < 0.15
                 Y (equipo+investors) / supply_total > 0.40

Si ambas condiciones → NO Mantis. Solo Bomb si ATH confirmado.
```

---

## 🔴 Wallet / On-Chain — Manipulación activa

| Señal | Herramienta | Umbral |
|---|---|---|
| Concentración wallets | Bubblemaps | Top 10 > 50% del supply |
| Wallets coordinadas | Bubblemaps / Nansen | Misma cantidad exacta en 3+ wallets simultáneas |
| Exchange como holder masivo | On-chain explorer | Exchange activo en el par tiene > 10% del supply total |
| Depósitos masivos a CEX | WalletTracker | > 50K tokens moviéndose hacia CEX en misma ventana |
| Tornado Cash / mixer | WebSearch | Cualquier monto → plan de salida activo |
| Deployer wallet activa | Etherscan / BSCScan | Si la wallet del deployer sigue moviendo tokens = en distribución |

**El patrón de split coordinado (firma de operación profesional):**
```
3+ wallets con exactamente el mismo monto moviéndose en < 60 segundos
= operación coordinada por scripts automatizados
= distribución planificada, no retail

Caso LAB: 3 wallets × 714,300 LAB exactos → operación de nivel institucional
```

---

## 🔴 Exchange / Mercado — Manipulación de orderbook

| Señal | Herramienta | Umbral |
|---|---|---|
| Funding divergente entre exchanges | MultiExchangeFunding | > 0.05% diferencia entre exchanges principales |
| Precio divergente | MultiExchangePrice | Spread > 3% en el mismo par |
| Exchange activo es holder | On-chain | Si Bitget/Bybit/KuCoin tiene el par Y es holder masivo → orderbook no es libre |
| Funding negativo | Binance API | Cualquier valor negativo → NO ENTRAR |
| Volumen de futuros >> spot | Binance | Ratio > 10:1 → especulativo puro, no hay demanda real |

**El patrón CEX cómplice (caso LAB):**
```
Bitget = holder de $1.2B en LAB
        = market maker del par LABUSDT en Bitget
        = incentivo de sostener el precio artificialmente
        = puede poner paredes de compra falsas (spoofing)

Señal en datos: KuCoin funding 0.1168% vs Binance 0.005%
= KuCoin absorbiendo ventas para no mover el precio en Binance
= distribución coordinada multi-exchange
```

---

## 🟡 Narrativa — Señales de sostenimiento artificial

Estas no son rojas directamente, pero extienden el pump más allá del técnico.

| Señal | Impacto en timing |
|---|---|
| Narrativa de sector activa (AI, RWA, DePIN) | El token puede ignorar el técnico días o semanas |
| Listing en exchange grande < 7 días | Flujo de nueva liquidez → esperar 48-72h mínimo |
| Call channels con > 50K miembros empujando | Pump se extiende hasta que el canal "sale" |
| Roadmap publicado post-acusación | Compra de tiempo para distribuir — más específico = más sospechoso |
| Equipo activo respondiendo en redes | Distribución más lenta — tienen incentivo de mantener narrativa |

---

## 🟢 Señales de pump orgánico (Mantis viable)

En contraste, estos son los perfiles donde Mantis tiene edge real:

| Señal | Por qué es positiva para Mantis |
|---|---|
| Supply > 40% circulando | Los insiders no controlan el float — el técnico es más confiable |
| Sin listing reciente (> 30 días) | No hay flujo de nueva liquidez que sostenga artificialmente |
| Equipo silencioso post-pump | Distribución pura sin narrativa de sostenimiento |
| Sin ZachXBT / SpecterAnalyst | El pump es lo que parece — no hay coordinación documentada |
| Funding positivo pero bajo (0.02-0.05%) | Longs atrapados pero sin overextension artificial |
| RSI 4h > 75 con volumen cayendo | Agotamiento técnico genuino — señal confiable |
| Micro cap (< $50M market cap) | Menos recursos para sostener el precio artificialmente |

---

## Tabla resumen — señales por urgencia

```
STOP — no entrar de ninguna manera:
  □ Funding negativo en cualquier exchange
  □ Listing < 48h en exchange grande
  □ Tornado Cash detectado en wallets del equipo
  □ ZachXBT Nivel 3 + silencio del equipo

ALARMA — investigar antes de decidir:
  □ Supply < 15% circulando
  □ Exchange activo es holder masivo del token
  □ Divergencia funding > 0.05% entre exchanges
  □ ZachXBT Nivel 1-2 (sin nombre de founder)
  □ Call channels activos con > 10K miembros

CONSIDERAR — no bloquea pero pesa en la decisión:
  □ Narrativa de sector en bloom
  □ Listing > 7 días pero < 30 días
  □ Concentración wallets > 40% (sin llegar a coordinated)
  □ Equipo activo respondiendo en redes
```
