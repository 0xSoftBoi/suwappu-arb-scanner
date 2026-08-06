---
name: suwappu-arb-scanner
description: Read-only Suwappu cross-chain price scanner for finding gross spread candidates across supported chains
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
---

# Suwappu Arb Scanner

Use this skill to inspect Suwappu prices across its 14 supported chains and surface cross-chain spread candidates.

This skill is read-only. It does not quote, sign, bridge, or execute trades. A reported spread is gross: gas, bridge costs, slippage, liquidity, fees, latency, and execution risk are not included.

## Setup

Clone this repository and install it locally:

```bash
bun install --frozen-lockfile
export SUWAPPU_API_KEY=suwappu_sk_...
```

The scanner example is not published as an npm package.

## Tools

### scan_arb

Run one scan across the configured token/chain pairs. Return candidates ordered by gross spread percentage.

### watch_arb

Repeat read-only scans at a configurable interval and optionally send candidates to an HTTP(S) webhook.

### list_monitored

Show the default tokens and chains.

## Safety

- Describe `spreadPct` and `grossSpreadPerUnit` as price discrepancies, not guaranteed profit.
- Do not infer executability from this scanner alone.
- Before any separate trading workflow, request a fresh Suwappu quote and simulate the route.
- Never add transaction execution to this tool implicitly; use a separately authorized execution tool or workflow.

## Example

```text
Token  Buy Chain  Sell Chain  Spread  Gross/unit
ETH    base       arbitrum    1.00%   $34.00
```

For builder documentation, see https://docs.suwappu.bot and the SDK/MCP source in https://github.com/0xSoftBoi/suwappubot.
