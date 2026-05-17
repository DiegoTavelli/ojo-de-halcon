# scripts/cex-analysis/

Scripts de análisis de exchanges centralizados (CEX). Consultan APIs públicas de exchanges que no están cubiertos por el MCP de Binance.

---

## Scripts disponibles

### gate-lab-monitor.cjs
Monitor de LAB en Gate.io — funding de perps, precio spot vs perp, L/S ratio, orderbook agregado.

```bash
node scripts/cex-analysis/gate-lab-monitor.cjs           # snapshot único
node scripts/cex-analysis/gate-lab-monitor.cjs --loop    # loop cada 30s
```

**Qué monitorea:**
- Funding rate actual de perpetuos LAB/USDT
- Precio spot vs perp (spread = presión de distribución)
- Long/Short ratio (indicador de retail atrapado)
- Orderbook top 5 bids/asks
- Net inflow spot 24h (cuando se agrega)

**APIs usadas:** `api.gateio.ws/api/v4` (pública, sin auth)

**Por qué Gate importa para LAB:**
Gate es el canal principal de distribución spot. -$29.36M outflow spot en 7 días (vs -$7.26M Bitget).
Descubierto 2026-05-10 via CoinGlass heatmaps — pasó desapercibido porque no hay tool MCP para Gate.

---

### kucoin-lab-wall.cjs
Monitor del orderbook de KuCoin Futures para LAB — detecta muros grandes (>5K LAB) y rastrea cambios.

```bash
node scripts/cex-analysis/kucoin-lab-wall.cjs            # loop continuo cada 20s
```

**Qué monitorea:**
- Muros de bids/asks > 5K LAB por nivel de precio
- Cambios entre ciclos: MURO NUEVO / MURO RETIRADO / MURO MODIFICADO
- Agregación por precio redondeado a 2 decimales (evita fragmentación artificial)

**APIs usadas:** `api-futures.kucoin.com/api/v1/level2/depth100` (pública, sin auth)

**Por qué KuCoin importa para LAB:**
KuCoin tiene el OI más grande ($193M) y sostiene el precio con longs coordinados.
El spoofing de muros (visible en UI, ausente en API) es señal de manipulación activa.

**Señal de colapso:** cuando los muros de bids desaparecen sin reposición → soporte soltado.

---

## Señales de colapso para LAB (actualizado 2026-05-10)

| Indicador | Estado actual | Umbral de alerta |
|---|---|---|
| Gate funding | 0.0169% | Cuando baje a ~0% = terminaron de vender |
| KuCoin funding | 0.065-0.074% | Cuando caiga a <0.01% = soltaron longs |
| Bitget funding | 0.107-0.118% | Umbral crítico: <0.08% |
| Gate spot outflow | -$3.05M/24h | Cuando achique = distribución terminando |
| Binance investigación formal | ❌ no anunciada | Si confirma → colapso vertical posible |
