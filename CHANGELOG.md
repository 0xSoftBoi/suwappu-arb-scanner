# Changelog

All notable changes to this repository are documented here.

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
