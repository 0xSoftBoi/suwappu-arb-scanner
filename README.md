# Suwappu Arb Scanner

A small, read-only TypeScript example for finding cross-chain price discrepancies with [Suwappu](https://suwappu.bot).

It is intentionally a scanner, not a trading bot: it reads prices, calculates gross spreads, and can send alerts. It never signs or broadcasts a transaction.

## What this teaches

- Read current Suwappu prices for a token on multiple chains.
- Keep API access behind a tiny `PriceReader` interface so the scan math is easy to test.
- Rank cross-chain spread candidates without confusing gross price differences with net profit.
- Build a safe monitoring loop or webhook integration before adding any execution path.

Suwappu currently supports 14 chains. This example defaults to Ethereum, Arbitrum, Base, Optimism, and Polygon; pass `--chains` to choose a different subset.

## Quick start

```bash
git clone https://github.com/0xSoftBoi/suwappu-arb-scanner.git
cd suwappu-arb-scanner
bun install --frozen-lockfile

curl -X POST https://api.suwappu.bot/v1/agent/register \
  -H "Content-Type: application/json" \
  -d '{"name":"my-arb-scanner"}'

export SUWAPPU_API_KEY=suwappu_sk_...
bun run scan
```

For continuous monitoring:

```bash
bun run watch -- --interval 30 --min-spread 0.75
```

## Commands

| Command | Purpose |
|---|---|
| `scan` | Run one read-only price scan |
| `watch` | Repeat scans at a configurable interval |
| `tokens` | Show the default tokens and chains |

Useful options:

| Flag | Meaning | Default |
|---|---|---|
| `--min-spread <pct>` | Minimum gross price spread to report | `0.5` |
| `--min-profit <pct>` | Deprecated compatibility alias for `--min-spread` | — |
| `--interval <sec>` | Watch interval | `60` |
| `--tokens <list>` | Comma-separated symbols | `ETH,USDC,USDT,WBTC` |
| `--chains <list>` | Comma-separated chains | five defaults |
| `--webhook <url>` | POST candidates to an HTTP(S) webhook | — |

## The Suwappu integration

The example calls the current production price surface:

```http
GET /v1/agent/prices?symbols=ETH&chain=base
Authorization: Bearer suwappu_sk_...
```

`src/suwappu.ts` turns that response into a simple `getPrice(token, chain)` method. `src/scanner.ts` depends only on that interface, so you can reuse the scan logic with a mock, cache, or another Suwappu client.

Why not call the published SDK here? The npm package is currently `@suwappu/sdk@0.4.0`, while the Suwappu source tree contains newer SDK work. Its older price helper targets the previous price request shape. This example uses the current REST endpoint so the code matches production today rather than claiming an unpublished SDK version.

If you are building a larger app, start with the [Suwappu docs](https://docs.suwappu.bot) and the [SDK source](https://github.com/0xSoftBoi/suwappubot/tree/main/packages/sdk). For agent integrations, the hosted MCP endpoint is `https://api.suwappu.bot/mcp`.

## What a “candidate” means

For a token priced at $3,400 on one chain and $3,434 on another:

```text
gross spread per unit = 3434 - 3400 = $34
gross spread percent  = 34 / 3400 = 1%
```

That is a price discrepancy, not a $34 guaranteed profit. This scanner does not model:

- swap price impact or slippage,
- gas,
- bridge or transfer costs and latency,
- Suwappu/provider fees,
- available liquidity or executable size,
- stale quotes, MEV, or execution risk.

Always quote and simulate the actual route before treating a candidate as executable.

## Webhook payload

```json
{
  "timestamp": "2026-08-06T14:34:15.000Z",
  "count": 1,
  "opportunities": [
    {
      "token": "ETH",
      "buyChain": "base",
      "sellChain": "arbitrum",
      "spreadPct": 1,
      "grossSpreadPerUnit": 34
    }
  ]
}
```

Webhook URLs must use HTTP(S); obvious localhost/private-IP targets are rejected.

## Environment

| Variable | Required | Purpose |
|---|---|---|
| `SUWAPPU_API_KEY` | Yes | Suwappu API key |
| `SUWAPPU_API_URL` | No | Override the API base URL for development |

## Develop

```bash
bun run typecheck
bun test
```

The scan math is unit-tested without network calls.

## License

[MIT](LICENSE)
