---
name: suwappu-arb-scanner
description: Read-only Suwappu arb intelligence using executable swap quotes, conservative exact qualification, and no transaction submission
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
  openclaw.tags: ["arbitrage", "scanner", "quotes", "defi", "cross-chain"]
---

# Suwappu Arb Scanner

Use this skill to screen Suwappu **swap quotes** across chains and report read-only, quote-qualified arb candidates.

Do not use the generic `/prices` USD feed as if it were chain-specific executable liquidity. Do not describe a candidate as guaranteed or realized profit.

## Setup

Clone the repository and install it locally:

```bash
bun install --frozen-lockfile
export SUWAPPU_API_KEY=suwappu_sk_...
```

This example is not published as an npm package.

## Tools

### scan_arb

Run one quote screen. For each asset, compare same-notional buy and sell quotes across the configured chains, then exact-qualify the strongest directions using the buy quote's minimum output as the second-leg input.

Return:

- market coverage and quote-request count,
- expected quoted edge,
- conservative minimum-output edge,
- estimated gas plus separately reported route fees and coverage completeness,
- quote expiry,
- partial-coverage errors.

The candidate assumes pre-positioned inventory. Inventory rebalancing is not modeled.

### watch_arb

Repeat read-only scans. Wait for each scan to finish before starting the next one; do not overlap quote bursts. Optionally emit the repository's versioned HTTPS webhook payload for candidates that pass exact qualification.

### list_monitored

Show the default asset/quote pair and chains. Defaults are chosen because the same pair is available on each chain; users may override them.

## Safety and authority

- This skill has **no signing or broadcast authority**.
- A quote is short-lived and is not a fill.
- A conservative quoted edge is still not realized P&L.
- Independent buy/sell quotes assume inventory already exists on both chains; do not pretend the first leg's asset moved chains.
- Do not infer execution success from quote or simulation success.
- Before a separate trading workflow, fetch fresh wallet-bound quotes, simulate each leg, require `would_execute=true`, apply risk/approval policy, submit with durable idempotency, and reconcile final outcomes.
- A two-leg execution workflow must define its one-leg failure/unwind policy before it moves funds.

## Product guidance

Prefer a paid read-only monitor or analyst/approval workspace before autonomous execution. Keep builder subscription/usage revenue separate from customer trading P&L and include Suwappu quote-call cost in contribution margin.

See `BUILDING_A_PRODUCT.md` for the adoption funnel, unit-economics formulas, OSS benchmark, and execution handoff.

For canonical builder docs, see https://docs.suwappu.bot and the SDK/MCP source at https://github.com/0xSoftBoi/suwappubot.
