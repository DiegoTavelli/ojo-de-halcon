# LABUSDT — Manipulation Investigation Summary

**Date:** 2026-05-11

---

## TL;DR

LAB is a coordinated pump/dump operation. 86% of supply is controlled by 5 entities (Bitget + 4 insider wallets). Distribution is happening through CEX internal ledgers while price is artificially sustained via coordinated perpetual longs on KuCoin. Collapse is structurally inevitable.

---

## On-Chain Supply Concentration

| Holder                   | Amount             | % Supply         | Status             |
| ------------------------ | ------------------ | ---------------- | ------------------ |
| Bitget (labeled)         | 261.89M LAB        | 26.19%           | Active (30min ago) |
| 0xb4b7...73c3            | 200M LAB           | 20.00%           | Dormant 204 days   |
| 0xb471...abb8            | 150M LAB           | 15.00%           | Dormant 204 days   |
| 0x7cfd...9265            | 138M LAB           | 13.80%           | Dormant 204 days   |
| 0x78a7...24d3            | 108M LAB           | 10.88%           | Dormant 204 days   |
| **Top 5 combined** | **857M LAB** | **85.87%** |                    |

- Total supply: 1,000,000,000 LAB
- Circulating: 309.95M (only 7.65% of total unlocked at May 7)
- No DEX liquidity pools detected (Tokens de desarrollo: 0 results)
- No on-chain vesting contracts visible
- **Zero on-chain token transfers in 24h despite $22M+ reported spot volume**

---

## The Distribution Mechanism

### How they collect USDT without moving tokens

1. Insider deposits LAB into Bitget (on-chain, visible — done in April)
2. Bitget lists the pair and acts as counterparty
3. Retail buys LAB with USDT → Bitget updates internal ledger only
4. LAB tokens never leave Bitget's BSC wallet (zero on-chain transfers)
5. USDT from retail flows to insiders internally
6. **Bitget closed LAB deposits** — controlling exactly how much circulates outside

### Bitget Wallet (0xffa8DB7B38579e6A2D14f9B347a9acE4d044cD54)

- Holds 261M LAB ($1.25B) = 70% of its entire portfolio
- Also holds: SKYAI ($84.5M), RIVER, MYX, TAG, Quack AI, CYS, WLFI, SHELL
- **Pattern: serial pump/dump distributor across multiple tokens simultaneously**

### BNB Flow — Profit Extraction (Bitget 3 → Bitget 35)

Correlated directly with spot distribution activity:

```
May 9:  3,000 BNB (~$1.96M) → Bitget 3
May 8:  2,000 BNB (~$1.31M) → Bitget 3
May 7:  3,000 BNB (~$1.96M) → Bitget 3
Peak distribution period: 2,509 BNB in single tx (3 days ago)
```

**Low BNB flow = low spot buyers. High BNB flow = active distribution.**

---

## Multi-Exchange Coordination (Perpetual Funding)

| Exchange  | Role                             | Peak Funding | Current Trend        |
| --------- | -------------------------------- | ------------ | -------------------- |
| KuCoin    | Primary price support            | 0.1510%      | ▼ 0.1229% declining |
| Bitget    | Secondary support + distribution | 0.1296%      | ▼ 0.0997%           |
| Gate      | Primary spot exit channel        | 0.1217%      | ▼▼ 0.0532%         |
| Binance   | Artificial floor + legitimacy    | 0.0218%      | ▼▼ ~neutral        |
| Bybit/OKX | Abandoned coordination           | ~0.005%      | neutral              |

**Divergence of 0.12-0.15% between KuCoin and Bybit = coordinated longs invisible from Binance alone.**

---

## Spot Distribution Evidence (CoinGlass)

| Timeframe | Gate Outflow        | Bitget Outflow     | Total |
| --------- | ------------------- | ------------------ | ----- |
| 1h        | -$62-64K | -$20-22K | ~-$85K             |       |
| 4h        | -$375K | -$17K      | ~-$392K            |       |
| 12h       | -$1.11M | -$154K    | ~-$1.26M           |       |
| 24h       | -$2.87M | +$23K     | ~-$2.85M           |       |
| 7 day     | -$7.62M | -$29.73M  | **-$37.35M** |       |

- **Gate = primary channel in recent days** (last 24h)
- **Bitget = primary channel over the week** (used 96M LAB deposited in April)
- Estimated LAB distributed in 7 days: ~14-15M tokens (~1.7% of insider holdings)
- At current pace: 400+ days to exit fully → they need price events to accelerate

---

## Key Evidence & Red Flags

| Signal                 | Detail                                                                          |
| ---------------------- | ------------------------------------------------------------------------------- |
| Tornado Cash           | 911 ETH deposited by team wallets (Foresight News, May 7)                       |
| ZachXBT bounty         | $10K for market maker identity — LAB posts deleted from his X                  |
| Founder silence        | @vsadkovv deleted posts, ignoring DMs                                           |
| SpecterAnalyst         | Corroborated: "team controls significant supply, Bitget playing usual CEX role" |
| Sadkov wallet          | 0x1664...55D confirmed empty — all distributed May 2 to KuCoin/Bybit/Gate      |
| RAVE precedent         | Identical pattern, collapsed -95% on Saturday April 18-19, 2026                 |
| Bitget closed deposits | Controlling supply outside their wallet                                         |
| No DEX pools           | Zero on-chain infrastructure — 100% CEX dependent                              |

---

## Collapse Indicators (Watch These)

```
1. KuCoin funding < 0.06%     → primary support unwinding
2. Bitget funding < 0.08%     → secondary support ending
3. Gate spot outflow shrinking → finished distributing
4. Formal Binance/Bitget investigation announcement → vertical collapse (RAVE precedent: -95% in 48h)
5. Large team wallets depositing to CEX on-chain
6. BNB flows Bitget 3 ↔ 35 going to zero
```

---

## Session Observations (Night of May 10-11)

- Funding peaked: KuCoin 0.1510%, Gate 0.1217% (~22:30 ART)
- Funding declining all night — minimum at ~04:00 ART: KuCoin 0.1229%, Gate 0.0532%
- Price dropped $4.83 → $4.62 while funding dropped simultaneously (first time both fell together)
- Single large red candle with volume spike at ~03:00 UTC — possible "release signal"
- Gate and Bitget both showing outflow during the drop
- Binance funding nearly neutral (0.005-0.009%)
- **First session where price AND funding fell together without recovery — structural shift possible**

---

## Position Context

- Entry: $2.4135 (SHORT 1296 qty, 7x cross)
- Liquidation: $6.6257
- Buffer at close of session: ~41%
- Strategy: Bomb (passive hold, no SL by design)

---

## Historical Comparison

| Token     | ATH    | Collapse               | Time  | Pattern match |
| --------- | ------ | ---------------------- | ----- | ------------- |
| RAVEUSDT  | $27.94 | -95% Sat-Sun Apr 18-19 | Days  | ✅ identical  |
| SIRENUSDT | $3.83  | -93%                   | Weeks | ✅ similar    |
| LABUSDT   | ~$5.71 | in progress            | —    | —            |
