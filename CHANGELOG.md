# Changelog

All notable changes to this repository are documented here.

## 2.1.0 — 2026-12-25

### Fixed

- Solana quotes were always rejected, because the API names those tokens by display name; they are now verified by mint address;
- an HTTP 429 failed the market at once; requests are now paced to the plan limit and `Retry-After` is honored;
- sell quotes for tokens with 6 or fewer decimals were often rejected, because the API rounds the input down to a whole token unit;
- a candidate whose quote expired before qualification was treated as gone; it now counts as degraded coverage, so its alert state is kept;
- regression tests used a fixed date and would have started failing on 2027-01-15.

### Added

- `--max-quotes-per-minute`, and `warnings` in scan output for 6-decimal rounding and missing gas estimates.

### Changed

- `SUWAPPU_API_URL` must use HTTPS, except on localhost, because every quote carries the API key;
- an edge that does not survive the API's 6-decimal rounding is no longer promoted;
- Bun 1.4.5+ is required; TypeScript 7.1.2, commander 15.1.0, chalk 6.0.1, ora 10.0.0. Stray extra command-line words are now an error;
- Dependabot uses the `bun` ecosystem, so its pull requests keep `bun.lock` in step.

Saved monitor state and config fingerprints are unchanged.

## 2.0.0 — 2026-08-07

### Added

- durable, fail-closed scanner-qualified candidate state and bounded scan history;
- transition/cooldown alert deduplication with stable retry alert IDs;
- per-scan quote-call budgets and bounded quote concurrency;
- one-writer monitor locking across quote work, state updates, and delivery;
- machine-readable `scan --json` and local `history` output;
- optional `--fail-on-degraded` exit semantics for schedulers/health checks;
- configurable Suwappu request deadlines and metadata-only operation events;
- webhook hostname allowlisting, timeouts, and optional HMAC signatures;
- non-root container contract with persistent `/data` state;
- dependency-audit, build, container, and CodeQL release gates;
- an operations runbook and explicit paid-product economics guidance.

### Changed

- watch cadence is measured after a completed scan and backs off after repeated full scan failures;
- direct API errors no longer include upstream response bodies;
- the product is explicitly and permanently read-only: it has no signing, simulation submission, or execution code path.

## 1.1.0

- exact second-leg qualification using the buy quote's minimum output;
- conservative edge accounting, quote TTL checks, and partial-coverage reporting.
