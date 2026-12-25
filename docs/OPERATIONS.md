# Operations Runbook

This runbook is for operating Suwappu Arb Scanner 2.x as a standalone read-only service. It deliberately has **zero transaction authority**: no wallet key, signature, broadcast, simulation submission, or managed execution endpoint is used.

## Production contract

One scan performs bounded Suwappu quote work, writes one local monitor-history record, updates scanner-qualified candidate state, and optionally sends due alerts. A candidate is evidence that the configured quote screen qualified at one observation time; it is not a fill, executable guarantee, or realized P&L.

Use a separate `SUWAPPU_API_KEY` per environment. Treat state, market configuration, and webhook URLs as customer-sensitive operational data.

## State and single-writer rule

State defaults to `~/.suwappu-arb-scanner` and can be moved with `SUWAPPU_ARB_STATE_DIR`. The container pins it to the persistent `/data` volume.

- `monitor-state.json` is schema-validated, written to a `0600` temporary file, fsynced, atomically renamed, and retained fail-closed if corruption is detected.
- the state directory is forced to `0700` where the platform permits it;
- `monitor.lock` covers the whole scan: quote calls → state transition → webhook delivery bookkeeping;
- two processes sharing a state directory never intentionally spend the same scan concurrently;
- scan history defaults to 5,000 records and is bounded with `SUWAPPU_ARB_HISTORY_LIMIT` (`1..100000`).

A process crash can leave `monitor.lock`. **Do not delete it just because it is old.** First prove no scanner process/container still owns that state directory, stop duplicate schedulers, preserve the lock contents for the incident record, then remove only that exact stale lock and run one manual `scan --json`.

`history` reads across atomic state replacements without taking the writer lock; it therefore observes either the previous or new complete file.

## Candidate and delivery semantics

State means *scanner-qualified*, not “the market definitely still has an arbitrage.” A clean scan that no longer returns a candidate makes it inactive. If any quote request fails, absence is ambiguous, so existing candidates remain active instead of generating false decay/re-entry cycles.

By default an alert is due when a candidate:

1. enters the qualified set;
2. has never been successfully delivered; or
3. remains active for the 900-second `--alert-cooldown`.

Set `--alert-cooldown 0` for transition-only alerts. A delivery is recorded only after an HTTP 2xx. Each due opportunity carries a stable `alertId` across retries until a 2xx is observed, so receivers should persist and deduplicate that ID.

A webhook timeout or transport error is **delivery-outcome unknown**: the receiver may have processed the request even though the scanner did not observe 2xx. This is why downstream idempotency still matters.

## Quote budget, concurrency, and cadence

For `A` assets, `N` chains, and at most `K` exact qualifications, the scanner rejects the configuration before the first request unless:

```text
worst-case calls = 2 × A × N + K <= --max-quote-calls
```

The default budget is 100 calls/scan and simultaneous requests are independently capped at 8 by `--max-concurrent-quotes` (`1..32`). Asset groups are processed sequentially; exact qualification is sequential. The budget is a spend/request guard, not a claim about Suwappu pricing.

`watch --interval 60` waits 60 seconds **after** a completed successful scan. Consecutive full scan failures back off to 1x, 2x, 4x, then 8x the base interval. There is no automatic in-scan retry that silently expands the quote budget. The one exception costs nothing: a 429 is refused before any quote work, so the same request is asked again after `Retry-After`, at most twice, and never after a wait above 120 seconds.

Requests are paced to the plan limit the API reports in `X-RateLimit-Limit` (30/minute until the first response). A `watch` process shares one rolling minute across its scans; separate `scan` processes do not know about each other and rely on the 429. Set `--max-quotes-per-minute` when other software uses the same key. While waiting, the process prints one `Waiting …` line to stderr. Between scans it does not hold the monitor lock; a wait in the middle of a scan does.

A quote that expires before exact qualification counts as an error, so the scan is degraded and existing candidates stay active. If that recurs, the scan is larger than your per-minute limit.

Before choosing production cadence, read live billing/rate-limit information from the Suwappu API and measure:

```text
API cost/customer = calls/scan × scans/customer × charged cost/call
builder contribution = product revenue - API - delivery/storage/compute - payments - attributable support
```

Never use quoted customer edge as builder revenue.

## Suwappu API failure boundary

`SUWAPPU_OPERATION_TIMEOUT_MS` defaults to 25,000 ms and must be `100..30000`. HTTP error messages expose only the status code; raw upstream bodies are not logged. Network/timeout errors are similarly sanitized.

Set `SUWAPPU_API_EVENTS=1` for stderr events containing only operation, outcome, duration, and HTTP status when present. Those events intentionally omit API keys, token/chain/notional configuration, quote IDs, bodies, and error text.

Do not point `SUWAPPU_API_URL` at an untrusted service: every quote sends it the API key. It must use HTTPS, except on localhost. If staging and production use different API origins, use separate state directories and credentials.

## Webhook boundary

The CLI requires HTTPS, rejects credentials in URLs, blocks obvious literal/private/local hosts, disables redirects, and applies `SUWAPPU_WEBHOOK_TIMEOUT_MS` (default 10s, max 30s).

For production, set `SUWAPPU_WEBHOOK_ALLOWED_HOSTS` to exact approved hostnames and set a random `SUWAPPU_WEBHOOK_SECRET` of at least 16 characters. Signed requests contain:

```text
X-Suwappu-Timestamp: <unix-seconds>
X-Suwappu-Signature: sha256=<HMAC-SHA256(secret, timestamp + "." + raw-body)>
```

Receivers should verify the HMAC with a constant-time comparison, reject stale timestamps, and deduplicate each `alertId`.

Hostname string validation is not a complete SSRF control because DNS can change between validation and connection. A multi-tenant product accepting untrusted URLs must move webhook egress behind an SSRF-aware proxy/allowlist that validates resolved addresses and blocks private/cloud-metadata ranges at connection time. This follows the threat class described in the [OWASP SSRF Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html).

## Container operation

The image runs as the unprivileged `bun` user and persists `/data`. Its default command performs **one** `scan --json --fail-on-degraded`; it does not restart or enter an indefinite billing loop automatically. The state/JSON record is still written before a degraded scan returns non-zero, so schedulers can alert without losing the evidence.

```bash
cp .env.example .env
# edit .env and supply SUWAPPU_API_KEY
docker compose run --rm arb-scanner
docker compose run --rm arb-scanner bun src/index.ts history --json
```

To opt into continuous operation, explicitly override the command and put a real scheduler/SLO around it rather than relying on crash restarts.

## SLOs and alerts

Track these per monitor/config fingerprint:

| Signal | Why it matters |
|---|---|
| successful scans / scheduled scans | basic service availability |
| markets covered / attempted | degraded quote coverage |
| quote requests / configured budget | cost-control invariant |
| first-pass → exact-qualified rate | signal quality and candidate decay |
| webhook 2xx / attempts | delivery health |
| duplicate `alertId` processing | consumer idempotency failure |
| scan duration and API outcome | cadence pressure/upstream health |
| API + delivery + storage cost/customer | product contribution margin |

Do not set an SLO around “profitable arbitrages found.” Opportunity frequency is a market outcome, not service availability.

## Incident order

1. Stop the scheduler/watch loop; preserve state and logs.
2. Confirm no second writer is using the same state directory.
3. Inspect metadata events and `history --json`; do not dump secrets or raw customer state into tickets.
4. For webhook incidents, assume timed-out deliveries may have landed and use `alertId` to reconcile downstream before retrying manually.
5. For state corruption, copy the corrupt file for forensics and stop. Do not overwrite it with an empty state.
6. For runaway call volume, revoke/rotate the affected API key if needed, identify scheduler/config drift, and lower the call/concurrency budget before restart.
7. Run one bounded manual scan before restoring the normal cadence.

## Release gate

Every release must pass:

- TypeScript typecheck and unit/regression tests;
- production CLI build and `--help` contract;
- high/critical dependency audit;
- non-root container/Compose contract;
- CodeQL;
- a manual review of read-only authority, call-budget math, state migrations, webhook retry/idempotency semantics, and customer-P&L vs builder-margin claims.

If any of those contracts changes, update this runbook and `CHANGELOG.md` in the same PR.
