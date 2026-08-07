# Suwappu Arb Scanner

A small, read-only TypeScript reference for screening **quoted** cross-chain price dislocations with [Suwappu](https://suwappu.bot).

This is deliberately not a trading bot. It requests short-lived swap quotes, compares effective buy/sell prices, exactly re-quotes the best candidate legs, and reports conservative quoted economics. It never signs or broadcasts a transaction.

## Why quote instead of polling USD prices?

Suwappu's `GET /v1/agent/prices` endpoint is a useful CoinGecko-backed USD reference feed, but it is not chain-specific executable liquidity. Calling it once for Base and once for Arbitrum does not create a cross-chain market comparison.

This example uses the surface that actually answers the builder's question:

```http
POST /v1/agent/quote
Authorization: Bearer suwappu_sk_...
```

For each configured asset it:

1. Quotes `USDC -> asset` at the same notional on every chain.
2. Uses a common notional-sized asset amount to quote `asset -> USDC` on every covered chain.
3. Ranks cross-chain buy/sell combinations by effective quoted price.
4. Re-quotes the best sell legs using the **buy quote's minimum output** as the exact sell input.
5. Reports expected edge, minimum-output edge, reported gas/bridge estimates, quote TTL, and partial coverage.

The result is a much stronger signal than a reference-price difference, but it is still a screen—not realized P&L.

## Quick start

Requires [Bun](https://bun.sh/) 1.3.14 or newer.

```bash
git clone https://github.com/0xSoftBoi/suwappu-arb-scanner.git
cd suwappu-arb-scanner
bun install --frozen-lockfile

curl -X POST https://api.suwappu.bot/v1/agent/register \
  -H "Content-Type: application/json" \
  -d '{"name":"my-arb-monitor"}'

export SUWAPPU_API_KEY=suwappu_sk_...
bun run scan
```

The defaults screen `ETH/USDC` on Ethereum, Arbitrum, Base, and Optimism with a 100 USDC notional. Those defaults intentionally use the same pair on every chain.

Try a different common asset or size:

```bash
bun run scan -- --assets WETH --chains ethereum,arbitrum,base,optimism,polygon --notional 500
bun run scan -- --min-edge 0.25 --max-candidates 2
bun run watch -- --interval 60 --webhook https://alerts.example.com/suwappu
```

`--tokens` remains as a compatibility alias for `--assets`; `--min-spread` and `--min-profit` remain as aliases for `--min-edge`.

## What “qualified” means

Suppose a 100 USDC buy quote on Base has:

- expected output: `0.0300 ETH`
- minimum output after slippage: `0.0291 ETH`

The first-pass matrix can identify another chain with a better effective sell price. Qualification then asks Suwappu for a fresh sell quote on that chain for exactly `0.0291 ETH`, not a made-up spot price.

The scanner reports:

```text
expected edge      = expected USDC out - input USDC - estimated gas
conservative edge  = minimum USDC out  - input USDC - estimated gas
```

The `--min-edge` threshold applies to the conservative figure.

Suwappu's routed `amount_out` already reflects route/platform fees, so the scanner does **not** subtract the quote's reported route-fee field a second time. Gas is reported outside token output, so estimated gas for both legs is subtracted. This reference deliberately fixes the accounting token to USDC so the token amounts and USD gas estimate share a practical dollar unit; a product using a non-USD accounting asset needs an explicit live conversion before doing edge math. A candidate is **not promoted** if either leg is missing the EVM gas estimate, and quotes with 5 seconds or less of TTL remaining are also rejected. The webhook still includes the separately reported route-fee total for auditability.

## The important assumption: pre-positioned inventory

Two independent same-chain legs do **not** move the asset from the buy chain to the sell chain. A candidate therefore assumes you already have the required inventory on both chains, or that a separate inventory/rebalancing workflow exists.

Not modeled here:

- inventory funding and rebalancing cost,
- bridge/transfer latency between independent legs,
- MEV and adverse selection,
- quote expiry between observation and submission,
- partial fills or one-leg failure,
- realized gas and final fill amounts,
- capital cost and inventory drift.

Do not call the displayed number “profit.” Re-quote against the intended wallet, simulate both legs, define a one-leg failure/unwind policy, and reconcile final fills before doing accounting.

## Commands

| Command | Purpose |
|---|---|
| `bun run scan` | One quote screen; exact-qualify top candidates |
| `bun run watch` | Repeat scans sequentially; never overlap in-flight scans |
| `bun run markets` | Show the default asset/quote market and chains |

Useful flags:

| Flag | Meaning | Default |
|---|---|---|
| `--min-edge <pct>` | Minimum conservative quoted edge | `0.5` |
| `--notional <amount>` | Quote-token input for the buy leg | `100` |
| `--assets <list>` | Comma-separated assets | `ETH` |
| `--chains <list>` | Chain keys to compare | ETH/USDC-compatible EVM defaults |
| `--max-candidates <n>` | First-pass candidates to exact-qualify | `3` |
| `--interval <sec>` | Watch interval between scan starts | `60` |
| `--webhook <url>` | HTTPS delivery for qualified candidates | — |

`watch` waits for a scan to finish before scheduling the next one. Slow upstream quotes therefore cannot create overlapping request storms.

## API usage and unit economics

Quotes are real API work. For `N` covered chains and `K` exact qualifications, one asset uses at most:

```text
quote calls per scan = 2N + K
```

The default (`N=4`, `K<=3`) is at most **11 quote calls per scan per asset**. In Suwappu's current billing model, a quote is a one-credit operation when free-tier metering is enabled; paid/bypass tiers behave differently. Read the live values from `GET /v1/agent/billing` instead of baking a dollar assumption into your product.

This matters commercially. A monitor that polls every few seconds can spend more on data/quotes than a customer is worth. Price your product from measured API usage, alert/storage/infra cost, support, and payment fees—not from hypothetical trading returns. See [BUILDING_A_PRODUCT.md](BUILDING_A_PRODUCT.md) for the product and margin model.

## Webhook contract

Webhooks are emitted only when at least one candidate passes exact qualification. They are explicitly labeled read-only:

```json
{
  "schemaVersion": 1,
  "type": "suwappu.arb.quote_candidate",
  "mode": "read_only",
  "quoteToken": "USDC",
  "quoteAmount": 100,
  "opportunities": [
    {
      "asset": "ETH",
      "buyChain": "base",
      "sellChain": "arbitrum",
      "conservativeEdgeUsd": 0.83,
      "conservativeEdgePct": 0.83,
      "estimatedGasUsd": 0.08,
      "reportedRouteFeesUsd": 1.6
    }
  ],
  "assumptions": {
    "prepositionedInventory": true,
    "inventoryRebalancingModeled": false,
    "executionPerformed": false
  }
}
```

The CLI requires HTTPS, rejects obvious local/private literal targets, and treats a non-2xx response as a delivery failure. If you turn this example into a multi-tenant service, use an outbound allowlist/proxy and defend against DNS rebinding; string validation is not a full SSRF boundary.

## How this stacks up against mature OSS

[Hummingbot's Arbitrage Executor](https://hummingbot.org/strategies/v2-strategies/executors/arbitrage-executor/) tracks orders and evaluates profitability with transaction costs before executing. Its [XEMM Executor](https://hummingbot.org/strategies/v2-strategies/executors/xemm-executor/) also manages balances, live order state, and changing profitability.

This repository should not pretend to be that execution engine. Its value is narrower:

| Capability | This repo | Mature execution framework |
|---|---:|---:|
| Suwappu-native executable quote screening | Yes | Different connectors |
| Exact second-leg qualification | Yes | Yes |
| Minimum-output + gas-cost guard | Yes | Yes / venue-specific |
| Read-only safe default | Always | Configurable |
| Order/fill lifecycle | No | Yes |
| Inventory/rebalancing engine | No | Yes |
| Backtesting / strategy evaluation | No | Usually separate or built in |

Use this repo as a **Suwappu signal/product reference**. Use [Suwappu Flywheel](https://github.com/0xSoftBoi/suwappu-flywheel) for the broader replay → paper → live lifecycle, and graduate to a real stateful execution architecture before putting unattended capital behind an arb strategy.

## Build an execution handoff, not a hidden trade button

If a paid product eventually adds execution, keep this scanner as the observation layer:

1. Persist the candidate and customer intent.
2. Verify both-chain inventory and risk limits.
3. Fetch **fresh wallet-bound quotes** for both legs.
4. Simulate; require `would_execute=true` for each intended leg.
5. Require application/user approval and define what happens if only one leg lands.
6. Submit with durable idempotency keys.
7. Reconcile both final outcomes before labeling the cycle complete or calculating realized P&L.
8. Rebalance inventory as a separate economic action with its own costs.

The Agent API quote/simulation/managed-execution boundaries are documented at [docs.suwappu.bot](https://docs.suwappu.bot).

## Code map

| File | Responsibility |
|---|---|
| `src/suwappu.ts` | Strict `POST /v1/agent/quote` adapter |
| `src/scanner.ts` | Two-stage screening + exact qualification |
| `src/reporter.ts` | Human output and read-only webhook schema |
| `src/index.ts` | CLI, safe sequential watch loop |
| `tests/` | Quote-contract and economic-logic regressions |

The example uses the public REST quote contract directly. For a larger app, also evaluate the [Suwappu SDK source](https://github.com/0xSoftBoi/suwappubot/tree/main/packages/sdk) and hosted MCP at `https://api.suwappu.bot/mcp`; verify the package version you actually install instead of assuming unreleased source methods are on the registry.

## Develop

```bash
bun install --frozen-lockfile
bun run typecheck
bun test
```

Tests use fake quote readers and mocked HTTP; they do not spend credits or touch funds.

## License

[MIT](LICENSE)
