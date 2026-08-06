# suwappu-arb-scanner

**Cross-chain arbitrage opportunity scanner for the [Suwappu](https://suwappu.bot) DEX.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-blue.svg)](https://www.typescriptlang.org)
[![Suwappu SDK](https://img.shields.io/badge/Suwappu_SDK-0.5.0-purple.svg)](https://www.npmjs.com/package/@suwappu/sdk)

Find price discrepancies for tokens across 14 blockchain networks in real-time. Read-only — the scanner reports opportunities but does not execute trades.

---

## Features

- **Multi-chain scanning** — Compare prices across Ethereum, Arbitrum, Base, Optimism, Polygon, and more
- **Real-time monitoring** — Continuous watch mode with configurable intervals
- **Profit calculation** — Shows spread percentage and estimated profit per unit
- **Webhook alerts** — POST opportunities to any webhook URL
- **Configurable filters** — Set minimum profit threshold, specific tokens, specific chains
- **OpenClaw compatible** — Includes SKILL.md for AI agent discovery

---

## Quick Start

```bash
# 1. Clone
git clone https://github.com/0xSoftBoi/suwappu-arb-scanner.git
cd suwappu-arb-scanner

# 2. Install
bun install

# 3. Get a free API key
curl -X POST https://api.suwappu.bot/v1/agent/register \
  -H "Content-Type: application/json" \
  -d '{"name": "my-arb-scanner"}'

# 4. Set your key
export SUWAPPU_API_KEY=suwappu_sk_...

# 5. Run a scan
bun src/index.ts scan

# 6. Or start continuous monitoring
bun src/index.ts watch --interval 30
```

---

## Commands

| Command | Description |
|---------|-------------|
| `scan` | One-time scan for arbitrage opportunities |
| `watch` | Continuous monitoring with interval |
| `tokens` | List monitored tokens and chains |

### Options

| Flag | Description | Default |
|------|-------------|---------|
| `--min-profit <pct>` | Minimum spread % to report | `0.5` |
| `--interval <sec>` | Seconds between scans (watch mode) | `60` |
| `--tokens <list>` | Comma-separated tokens to scan | `ETH,USDC,USDT,WBTC` |
| `--chains <list>` | Comma-separated chains to scan | `ethereum,arbitrum,base,optimism,polygon` |
| `--webhook <url>` | URL to POST opportunities to | — |

---

## Example Output

```
Arbitrage Opportunities (2:34:15 PM)
┌───────┬───────────┬────────────┬───────────┬───────────┬────────┬────────────┐
│ Token │ Buy Chain │ Sell Chain │ Buy Price │ Sell Price│ Spread │ Profit/unit│
├───────┼───────────┼────────────┼───────────┼───────────┼────────┼────────────┤
│ ETH   │ arbitrum  │ ethereum   │ $3240.12  │ $3248.50  │ 0.26%  │ $8.38      │
│ WBTC  │ polygon   │ base       │ $61200.00 │ $61310.25 │ 0.18%  │ $110.25    │
│ USDC  │ optimism  │ arbitrum   │ $0.9997   │ $1.0003   │ 0.06%  │ $0.0006    │
└───────┴───────────┴────────────┴───────────┴───────────┴────────┴────────────┘
Found 3 opportunities
```

---

## Webhook Payload

When using `--webhook`, opportunities are POSTed as JSON:

```json
{
  "timestamp": "2024-01-15T14:34:15.000Z",
  "count": 2,
  "opportunities": [
    {
      "token": "ETH",
      "buyChain": "arbitrum",
      "sellChain": "ethereum",
      "spreadPct": 0.26,
      "estimatedProfit": 8.38
    }
  ]
}
```

---

## How It Works

1. **Fetch prices** — Queries the Suwappu API for token prices on each chain
2. **Compare** — Finds the cheapest and most expensive chain for each token
3. **Calculate spread** — Computes percentage difference and profit per unit
4. **Report** — Displays formatted table and optionally posts to webhook

---

## Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `SUWAPPU_API_KEY` | Yes | Your Suwappu API key |

---

## License

[MIT](LICENSE)
