# scripts/onchain/

Scripts de análisis on-chain. Consultan RPCs de blockchain y exploradores para rastrear wallets, transferencias y movimientos de tokens.

---

## Scripts disponibles

### wallet-history-lab.cjs
Intenta recuperar historial de transferencias de LAB (BEP-20) para la wallet de Sadkov en BSC.

```bash
node scripts/onchain/wallet-history-lab.cjs
```

**Estado actual:** parcialmente funcional.
- Wallet rastreada: `0x1664535C2F4eb4D32c6591a1Ba36eA19682EB55D` (Sadkov/founder LAB)
- RPC: `https://bsc-rpc.publicnode.com` — soporta `eth_getLogs` pero solo bloques recientes
- El historial de mayo 1-2 (cuando se distribuyeron los 500K LAB) ya está podado en RPCs públicos

**Limitaciones conocidas:**
- RPCs públicos de BSC (publicnode.com, binance.org) no archivan historia completa
- `eth_getLogs` en rangos de 4500 bloques para evitar límites
- Etherscan V2 para BSC requiere plan pago (chain ID 56 no es gratuito)
- BSCScan V1 API deprecada → redirige a V2

**Evidencia ya confirmada por otras fuentes:**
- @Army_Cryptos (X, 2026-05-08): wallet depositó 500K LAB en KuCoin + Bybit + Gate el 2 mayo
- BSCScan WebFetch: saldo actual = 0 LAB (wallet vaciada)

---

## Cómo ampliar el análisis on-chain

Para futuras investigaciones con acceso a historial completo:

| Opción | Costo | Capacidad |
|---|---|---|
| Arkham Intelligence | Gratis (web) | Wallet profiling, labels CEX, flujos |
| Bubblemaps | Gratis (web) | Concentración de supply visual |
| Dune Analytics | Gratis (SQL) | Queries personalizados sobre BSC completo |
| QuickNode / Alchemy | Pago | RPC con historial completo archivado |
| Etherscan API V2 | Pago | `eth_getLogs` sin restricciones en BSC |

**Para el próximo caso Alpes/Bomb:**
Priorizar Arkham + Bubblemaps antes de activar rastreo on-chain manual.
Si se necesita historial real → Dune query es más eficiente que RPC directo.
