# Suwappu Arb Scanner

An operations-ready, **permanently read-only** cross-chain opportunity monitor built on short-lived [Suwappu](https://suwappu.bot) swap quotes.

It is designed to be useful as a standalone alerting product: exact quote qualification, durable candidate/history state, transition-aware delivery, bounded API spend/concurrency, machine-readable output, and hardened webhook/container operations. It never signs or broadcasts a transaction.

## What you can sell from this repo

The narrow product is the point. A builder can offer saved market monitors, higher cadence, longer history, delivery integrations, team review, or an analyst/approval workspace **without custody or transaction authority**.

The scanner gives that product four explicit contracts:

| Contract | What 2.0 provides |
|---|---|
| Signal evidence | same-notional Suwappu quote matrix + exact conservative second-leg re-quote |
| Alert quality | durable scanner-qualified state, entry/cooldown delivery, stable retry `alertId` |
| Cost control | hard preflight quote-call budget + bounded simultaneous requests + failure backoff |
| Operations | JSON/history surfaces, strict atomic state, one writer, HMAC/allowlisted webhooks, non-root container |

It does **not** provide an execution engine, order/fill lifecycle, inventory rebalancing, backtester, or profitability guarantee.

## Quick start

Requires [Bun](https://bun.sh/) 1.4.5+.

```bash
git clone https://github.com/0xSoftBoi/suwappu-arb-scanner.git
cd suwappu-arb-scanner
bun install --frozen-lockfile

curl -X POST https://api.suwappu.bot/v1/agent/register \
  -H "Content-Type: application/json" \
  -d '{"name":"my-arb-monitor"}'

export SUWAPPU_API_KEY=suwappu_sk_...
bun run scan -- --json
bun run history -- --json
```

The defaults screen `ETH/USDC` on Ethereum, Arbitrum, Base, and Optimism at a 100 USDC notional. Try:

```bash
bun run scan -- --assets WETH --chains ethereum,arbitrum,base,optimism,polygon --notional 500
bun run scan -- --min-edge 0.25 --max-candidates 2 --max-quote-calls 50 --max-concurrent-quotes 4
bun run watch -- --interval 60 --alert-cooldown 900 --webhook https://alerts.example.com/suwappu
```

`--tokens`, `--min-spread`, and `--min-profit` remain compatibility aliases.

## Why quotes, not generic USD prices?

The reference-price endpoint is useful for display, but it does not represent chain-specific executable liquidity. This monitor asks the contract that answers the actual routing question:

```http
POST /v1/agent/quote
Authorization: Bearer suwappu_sk_...
```

For each asset it:

1. quotes `USDC -> asset` at the same notional on each configured chain;
2. uses the median notional-sized asset output for inexpensive sell probes;
3. ranks cross-chain buy/sell directions by effective quoted price;
4. re-quotes at most `--max-candidates` sell legs using the **buy quote's minimum output** as exact input;
5. promotes only candidates whose conservative edge clears the threshold, required gas estimates exist, and both quote legs have more than five seconds of TTL.

The scanner reports:

```text
expected edge      = expected USDC out - input USDC - estimated gas
conservative edge  = minimum USDC out  - input USDC - estimated gas
```

Suwappu's routed token output already reflects route/platform fees, so the scanner does not subtract the separately reported route-fee field twice. USDC is intentionally fixed as the accounting token so token amounts and USD gas estimates share a practical unit.

This remains a **screen**, not realized P&L.

`warnings` (JSON) and `Note:` lines (console) report limits of the evidence without failing the scan:

- `output_rounding`: the API prints output amounts with 6 decimals. At small notionals that moves the price of a high-value token such as WBTC noticeably. An edge that does not survive the rounding is not promoted; use a larger `--notional`.
- `gas_estimate_missing`: a direction cleared the threshold before gas, but one leg has no gas estimate, so it is not promoted. Today that is every direction with a Solana leg.

### Solana

`solana` works as a chain for `SOL`, `USDT`, `JUP`, `BONK` and the other symbols in `src/tokens.ts`. The API returns display names there ("USD Coin"), so the scanner checks the mint address instead. Because Solana quotes carry no gas estimate, Solana directions are screened and reported, but never become alerts.

## The inventory assumption

The two quotes are independent same-chain legs. They do not teleport the bought asset from the buy chain to the sell chain. A candidate assumes pre-positioned inventory or a separate inventory workflow.

Not modeled:

- inventory funding/rebalancing cost and capital cost;
- bridge/transfer latency between independent legs;
- MEV/adverse selection and quote expiry during execution;
- partial fills or one-leg failure;
- realized gas, final fills, or post-trade inventory drift.

If a separate product eventually executes, fetch fresh wallet-bound quotes, simulate both intended legs, apply explicit risk/approval policy, persist intent/idempotency before submission, define the one-leg failure/unwind policy, and reconcile final outcomes before calculating P&L.

## Commands

| Command | Purpose | API work |
|---|---|---:|
| `bun run scan` | one bounded scan + durable monitor update | yes |
| `bun run watch` | sequential scans with post-scan cadence/backoff | yes, recurring |
| `bun run history` | recent durable scan records | no |
| `bun run markets` | default market/chains | no |

Important scan/watch flags:

| Flag | Meaning | Default |
|---|---|---:|
| `--min-edge <pct>` | minimum conservative quoted edge | `0.5` |
| `--notional <amount>` | USDC buy-leg input | `100` |
| `--max-candidates <n>` | directions exact-qualified after first pass | `3` |
| `--max-quote-calls <n>` | worst-case calls allowed before the scan starts | `100` |
| `--max-concurrent-quotes <n>` | simultaneous quote requests | `8` |
| `--max-quotes-per-minute <n>` | ceiling below your plan's request limit | the limit the API reports (30 until known) |
| `--alert-cooldown <sec>` | repeat delivery for continuously active candidate; `0` = transitions only | `900` |
| `--json` | one machine-readable scan record | off |
| `--fail-on-degraded` | exit non-zero after recording/output when any quote failed | off |
| `--interval <sec>` | watch cooldown after a completed scan | `60` |
| `--webhook <url>` | HTTPS delivery for due candidates | — |

`watch` never overlaps its own scans. The persistent monitor lock also refuses a second process sharing the same state directory before it can spend another quote burst. Consecutive full scan failures back off to as much as 8× the configured interval.

## Durable monitor semantics

State defaults to `~/.suwappu-arb-scanner` (`SUWAPPU_ARB_STATE_DIR` overrides it). JSON is validated fail-closed and written with a fsync + atomic rename. History is bounded to 5,000 scans by default.

A candidate is *scanner-qualified state*, not market truth:

- an error-free scan can transition an absent candidate inactive;
- a degraded scan does **not** infer decay from missing coverage;
- entry or cooldown makes an alert due;
- a successful HTTP 2xx marks it delivered;
- a failed/unknown delivery is retried with the same `alertId`, letting the receiver deduplicate it.

The config fingerprint binds candidate/history state to normalized assets, chains, notional, threshold, qualification cap, quote budget, and concurrency policy.

Example `scan --json` envelope:

```json
{
  "schemaVersion": 1,
  "type": "suwappu.arb.scan",
  "mode": "read_only",
  "quoteRequests": 11,
  "maxQuoteCalls": 100,
  "maxConcurrentQuotes": 8,
  "monitor": {
    "configFingerprint": "93b0…",
    "active": 1,
    "entered": 1,
    "becameInactive": 0,
    "deliveryCandidates": 1
  }
}
```

## API budget and unit economics

For `A` assets, `N` chains, and at most `K` exact qualifications:

```text
worst-case quote calls/scan = 2 × A × N + K
```

The configuration is rejected **before the first request** if that value exceeds `--max-quote-calls`. Simultaneous quote work is a separate bound via `--max-concurrent-quotes`.

Suwappu also limits requests per minute and per agent (30 on the free tier, shared by every process using that key). The scanner paces itself to the limit the API reports, waits for room for a whole scan before starting, and honors `Retry-After` up to two minutes. Quotes live 60 seconds, so keep `2 × A × N + K` below your per-minute limit: a larger scan has to pause midway, its first quotes expire, and those candidates are reported as degraded coverage rather than as decayed.

For the default one asset/four chains/three qualifications, the maximum is 11 calls/scan. Actual work can be lower when coverage fails or no positive first-pass direction exists.

Do not hardcode pricing into a paid monitor. Read live billing/rate-limit state from the Suwappu API and measure your actual product ledger:

```text
builder contribution margin
  = subscription/usage revenue
  - Suwappu API cost
  - delivery + storage + compute
  - payment fees
  - attributable support/operations
```

That is separate from a customer's strategy P&L. See [BUILDING_A_PRODUCT.md](BUILDING_A_PRODUCT.md).

## Webhook contract and security

Webhooks contain only currently due candidates and stay explicitly read-only. Each opportunity includes a stable retry `alertId`; a `monitor.configFingerprint` identifies the scan policy.

```json
{
  "schemaVersion": 1,
  "type": "suwappu.arb.quote_candidate",
  "mode": "read_only",
  "observedAt": "2026-08-07T20:00:00.000Z",
  "quoteRequests": 11,
  "maxQuoteCalls": 100,
  "maxConcurrentQuotes": 8,
  "opportunities": [
    {
      "alertId": "arb_…",
      "asset": "ETH",
      "buyChain": "base",
      "sellChain": "arbitrum",
      "conservativeEdgeUsd": 0.83,
      "conservativeEdgePct": 0.83
    }
  ],
  "monitor": { "configFingerprint": "93b0…" },
  "assumptions": {
    "prepositionedInventory": true,
    "inventoryRebalancingModeled": false,
    "executionPerformed": false
  }
}
```

The CLI requires HTTPS, rejects obvious local/private literal hosts and URL credentials, disables redirects, and bounds delivery time. Production operators should also set:

```bash
export SUWAPPU_WEBHOOK_ALLOWED_HOSTS=alerts.example.com
export SUWAPPU_WEBHOOK_SECRET='a-long-random-secret'
```

With a secret, the body is HMAC-SHA256 signed using the timestamp. Receivers should verify the signature/timestamp and deduplicate `alertId`. String-level hostname validation does not prevent DNS rebinding; multi-tenant services accepting untrusted webhook URLs still need an egress proxy/connection-time SSRF policy. See [docs/OPERATIONS.md](docs/OPERATIONS.md) and OWASP's [SSRF Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html).

## Production operation

Direct API calls are bounded by `SUWAPPU_OPERATION_TIMEOUT_MS` (25s default, max 30s). HTTP/network failures are sanitized rather than logging upstream bodies. `SUWAPPU_API_EVENTS=1` emits metadata-only operation/outcome/duration/status events to stderr.

The supplied image runs as a non-root user and persists monitor state under `/data`. The Compose service deliberately performs **one `scan --json --fail-on-degraded` and does not restart** by default so deploying it cannot silently become an indefinite API-cost loop while still giving schedulers a meaningful degraded-coverage exit status.

```bash
cp .env.example .env
# add SUWAPPU_API_KEY to .env
docker compose run --rm arb-scanner
```

Continuous watching must be an explicit scheduling decision. For lock recovery, delivery-outcome uncertainty, incident order, SLOs, and release gates, use [docs/OPERATIONS.md](docs/OPERATIONS.md).

## How this stacks up against mature OSS

[Hummingbot's Arbitrage Executor](https://hummingbot.org/strategies/v2-strategies/executors/arbitrage-executor/) validates markets and owns order/profitability state including transaction costs. Its [XEMM Executor](https://hummingbot.org/strategies/v2-strategies/executors/xemm-executor/) goes further into live order/balance management.

That is the bar for an **execution engine**, and this repo does not claim that title.

| Capability | Suwappu Arb Scanner | Mature execution framework |
|---|---:|---:|
| Suwappu-native executable quote screen | yes | different connectors |
| exact minimum-output second-leg qualification | yes | venue/strategy dependent |
| durable monitor history + alert transitions | yes | typically yes |
| hard request/concurrency controls | yes | framework dependent |
| wallet/sign/broadcast authority | **never** | yes/configurable |
| order/fill/inventory lifecycle | no | yes |
| backtesting/strategy evaluation | no | often separate/built in |

The differentiation is a safer Suwappu-native **intelligence and workflow primitive**. For replay → paper → live promotion patterns, study [Suwappu Flywheel](https://github.com/0xSoftBoi/suwappu-flywheel) rather than smuggling execution into this monitor.

## Build on Suwappu

This repo uses the public REST quote contract directly so its economic evidence is inspectable. Larger products should also evaluate the current [Suwappu SDK source](https://github.com/0xSoftBoi/suwappubot/tree/main/packages/sdk), MCP surface, and canonical [Suwappu builder docs](https://docs.suwappu.bot). Verify the package/API version you actually deploy instead of assuming unreleased source methods exist on a registry.

Useful next layers:

1. paid monitor — more saved policies, history, destinations, team access;
2. analyst workspace — inventory snapshots, refreshed quotes, decisions/approvals, audit history;
3. separate bounded execution service — only after real retention and a tested one-leg failure/reconciliation contract.

## Code map

| Path | Responsibility |
|---|---|
| `src/suwappu.ts` | strict, deadline-bounded `POST /v1/agent/quote` adapter |
| `src/rate-limit.ts` | pacing under the API's per-minute request limit |
| `src/scanner.ts` | two-stage screening, exact qualification, budget/concurrency controls |
| `src/monitor.ts` | config fingerprint, durable candidate/history/delivery state |
| `src/storage.ts` | strict atomic state and exclusive lock |
| `src/reporter.ts` | human output + hardened signed webhook |
| `src/index.ts` | CLI and sequential/backing-off watch loop |
| `docs/OPERATIONS.md` | production runbook/SLO/recovery/release contract |
| `tests/` | economic, API, state, concurrency, and delivery regressions |

## Develop and release

```bash
bun install --frozen-lockfile
bun run verify
```

CI also builds the non-root container and runs CodeQL. Tests use fake quote readers or mocked HTTP; they do not spend credits or touch funds. See [CONTRIBUTING.md](CONTRIBUTING.md) and [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE)
