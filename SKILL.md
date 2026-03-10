---
name: suwappu-arb-scanner
description: Cross-chain arbitrage scanner — find price discrepancies for tokens across 15 chains in real-time
user-invocable: true
tools:
  - scan_arb
  - watch_arb
  - list_monitored
metadata:
  openclaw.requires.env: ["SUWAPPU_API_KEY"]
  openclaw.primaryEnv: SUWAPPU_API_KEY
  openclaw.emoji: "🔍"
  openclaw.category: defi
  openclaw.tags: ["arbitrage", "scanner", "prices", "defi", "cross-chain"]
  openclaw.install:
    - type: npm
      package: "suwappu-arb-scanner"
---

# Suwappu Arb Scanner

Scan token prices across multiple chains to find arbitrage opportunities. Read-only — reports discrepancies, does not execute trades.

## Setup

```bash
export SUWAPPU_API_KEY=suwappu_sk_...
```

## Tools

### scan_arb
One-time scan across all configured token/chain pairs. Returns a table of opportunities sorted by spread percentage.

### watch_arb
Continuous monitoring mode. Scans at a configurable interval and reports new opportunities. Optional webhook notifications.

### list_monitored
Show which tokens and chains are being monitored.

## Example Output

```
Token │ Buy Chain │ Sell Chain │ Spread │ Profit/unit
ETH   │ arbitrum  │ base       │ 0.26%  │ $8.38
WBTC  │ polygon   │ ethereum   │ 0.18%  │ $110.25
```
