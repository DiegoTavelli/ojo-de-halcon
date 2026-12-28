# Ojo de Halcón

An autonomous crypto futures trading engine that started as an AI agent talking to Binance through MCP tools, and was gradually turned into a deterministic NestJS engine as each decision rule earned evidence from backtesting.

Built by Diego Tavelli between April and July 2026, working with Claude Code as an engineering partner. Companion UI: [ojo-de-halcon-frontend](https://github.com/DiegoTavelli/ojo-de-halcon-frontend).

> This is a research and engineering project. It runs on Binance testnet by default. Nothing here is financial advice, and no strategy in this repo is claimed to be profitable in live trading.

---

## What it does

The engine scans a universe of Binance USDⓈ-M futures symbols every hour, looks for a specific entry pattern across four timeframes, scores the quality of each setup, and places the order with stop loss and take profit already attached. A guard service then manages the open position.

```
4h  S1  "the tide"   MACD impulse decides the side (SHORT / LONG / NEUTRAL)
1h  S2  "the wave"   Choppiness + ADX regime: is the wave in position?
15m     trigger      Wilder RSI failure swing (M1A peak or CIMA top)
15m     the Lupa     quality score for the RSI peak, 7+ required to enter
1m      timing       microstructure check for the exact entry
        execution    ATR-based SL/TP, then a trailing lock (at 70% of the
                     way to TP, the SL moves to lock 60% of it)
```

It follows Elder's Triple Screen idea: a higher timeframe sets direction, a middle one waits for a pullback, a lower one times the entry.

## How it evolved: from agent to deterministic engine

**1. Agent with MCP tools.** The project began as a fork of an open-source Binance MCP server. I added custom tools so Claude could read the market and act on it from a conversation: analyze a symbol (RSI, funding from two sources, 4h and 15m candles, order book), read the account, place orders, and manage SL/TP/trailing stops through Binance's Algo Order API.

**2. Agent harness.** To let the agent run a full trade on its own, I built a loop around Claude Code: a cron that checks the setup every 5 minutes, a 30-second cron for the entry, and a Node monitor script whose output Claude listens to. Claude only spends tokens when there is a decision to make; most cycles are a script watching numbers.

**3. Deterministic engine.** Every time a rule held up in backtesting (out-of-sample, with fixed parameters), it moved out of the prompt and into code. The result is a NestJS engine where the trading decisions are deterministic and testable. The LLM stays useful around the engine: research, writing experiments, reviewing results, and operating through the MCP tools.

The main lesson: an LLM is good at exploring ideas and terrible as the source of truth for a repeatable decision. Once a rule had data behind it, code was cheaper, faster and easier to verify.

## The MCP server

Custom tools in [`src/tools/custom/`](src/tools/custom/), registered alongside the Binance tools from the original fork:

| Tool | What it does |
|---|---|
| `BinanceCustomFuturesAnalyze` | One-call snapshot: RSI 1h, funding (two sources), 4h and 15m candles, order book |
| `BinanceCustomFuturesAccount` | Balance, open positions and orders |
| `BinanceCustomFuturesNewOrder` | LIMIT / MARKET futures orders with leverage and margin |
| `BinanceCustomFuturesAlgoOrder` | Stop loss, take profit and trailing stop through the Algo Order API |
| `BinanceCustomFuturesAlgoOpenOrders` | List active conditional orders |
| `BinanceCustomFuturesCancelAlgoOrder` | Cancel a conditional order |
| `BinanceCustomFuturesBotStatus` | Daily check of grid bots: price, range position, distance to limits |
| `BinanceCustomGridCandidateAnalyzer` | Rank symbols as grid candidates |
| `BinanceCustomMultiExchangeFunding` | Funding rate across exchanges |
| `BinanceCustomMultiExchangePrice` | Price spread across exchanges |
| `BinanceCustomMultiExchangeSpot` | Spot data across exchanges |
| `BinanceCustomMultiExchangeNetFlow` | Exchange net flows |
| `BinanceCustomMultiChainWalletTracker` | Track large wallets depositing to exchanges |
| `BinanceCustomTotalEstimatedValue` | Total account value |
| `BinanceCustomDiagnostic` | Connectivity and permissions check |

Order tools need explicit permission in Claude Code. By default every order asks for confirmation.

## Agent mode (off by default)

The autonomous agent is documented in [`docs/equipo/agentes/ojo-de-halcon.md`](docs/equipo/agentes/ojo-de-halcon.md). To switch it on:

1. Run `/compact` in Claude Code so a long run doesn't hit context compaction mid-trade.
2. Add the three order tools to the `allow` list in `.claude/settings.jsonc` and reload Claude Code.
3. Start the 5-minute watch cron with a self-contained prompt (symbol, conditions, capital, actions).
4. On a valid setup the agent enters, attaches SL/TP, launches `scripts/monitor/monitor.cjs` and listens to it with the Monitor tool until the position closes.

Switch environments with `node scripts/env-switch.cjs testnet|production`. Keep it on testnet.

## Backtesting framework

[`scripts/backtesting-matrix/`](scripts/backtesting-matrix/) is the part of the project I'm most careful with:

- A fixed **framework** (data loading, context builders, signal scanner, 1-minute trade simulator) that experiments are not allowed to modify.
- **136 experiment scripts**, one file per hypothesis, each documented with its setup, numbers and conclusion.
- In-sample and out-of-sample periods kept separate, parameters fixed before the OOS run.
- A data-integrity protocol ([`INTEGRIDAD-DATOS.md`](docs/backtesting-matrix/INTEGRIDAD-DATOS.md)) that every test must pass before its numbers count.

### Biases we found and fixed

Each of these produced numbers that looked great and were false:

| Bias | Effect on win rate |
|---|---|
| Using the 4h candle still forming as if it were closed | +5 to 12 pp |
| Using the 1h slot still forming | +8 to 15 pp |
| Zigzag pivots confirmed with future bars (look-ahead) | +10 to 16 pp |

One earlier model reported 68% win rate. After rebuilding the 4h layer on closed candles only, the same idea measured about 54%.

### Honest results (July 2026)

SHORT side, 48 symbols, out-of-sample, closed candles only:

| Configuration | Win rate | Trades | EV per trade |
|---|---|---|---|
| S1 only (baseline) | 56.0% | 5,990 | 0.232 |
| S1 + 1h gate (rpr < 30 and RSI divergence < -5) | 59.7% | 812 | 0.314 |

Two findings from this work:

- The 15m failure swing carries most of the edge. The binary 4h MACD direction barely separates winners from losers (about 55% in every state).
- The open design question is quality versus frequency: the gate adds about 4 points of win rate with 7 times fewer trades. The next planned experiment measures losing streaks and monthly frequency for each option before choosing.

None of this has been validated in live trading.

## Repository map

```
src/                       MCP server (Binance tools + custom tools)
scripts/motor/             NestJS engine
  src/ic-matrix/           main strategy: scanner, entry executor, Lupa score, guard, trigger
  src/smart-grid/          regime-based grid engine
  src/fetcher/, executor/  market data and order execution
  tests/                   unit tests (Vitest)
scripts/backtesting-matrix/
  framework/               fixed backtesting framework
  tests/                   one file per experiment
scripts/monitor/           monitor scripts used by the agent harness
docs/arquitectura/         design of each layer and service
docs/backtesting-matrix/   experiment logs and conclusions
CLAUDE.md                  context file Claude Code reads at the start of every session
```

## Tech stack

TypeScript, Node.js, NestJS, Model Context Protocol (MCP), Binance Futures REST API, Vitest and Jest, PM2. Frontend: Astro, React and TradingView Lightweight Charts.

## Running it

```sh
# MCP server
npm install
npm run build

# Engine
cd scripts/motor
npm install
npm run start:dev

# Unit tests
npm test

# A backtesting experiment
cd scripts/backtesting-matrix
../motor/node_modules/.bin/ts-node --transpile-only tests/<experiment>.ts
```

Create a `.env` with `BINANCE_API_KEY` and `BINANCE_API_SECRET` (testnet keys from [testnet.binancefuture.com](https://testnet.binancefuture.com)). See the [Binance API documentation](https://developers.binance.com/en/) for how to create keys.

## What's next

The engine opens trades deterministically. The idea that was closest to done: connect the agent at the moment a position opens, so Claude reviews the context the engine can't see (news, funding divergence, on-chain flows through the MCP tools) and flags the trade, while the entry and exit rules stay in code.
