# Contributing

Thanks for improving the Suwappu Arb Scanner. The product boundary is intentionally narrow: **read-only opportunity intelligence**. Changes that add signing, transaction broadcast, or managed execution belong in a separately reviewed execution product.

## Development

Requires Bun 1.3.14+.

```bash
bun install --frozen-lockfile
bun run typecheck
bun test
bun run build
bun audit --audit-level=high
```

Tests must use fake readers or mocked HTTP. They must not spend Suwappu credits or move funds.

## Pull-request bar

A change is ready when it:

- preserves the read-only authority boundary;
- fails closed on malformed economic or persistent state;
- keeps quote work within an explicit budget and concurrency bound;
- does not log credentials, raw upstream bodies, quote IDs, or customer market parameters from metadata events;
- proves state/retry/delivery semantics with regression tests when those paths change;
- updates `README.md`, `BUILDING_A_PRODUCT.md`, and `docs/OPERATIONS.md` when the operator or monetization contract changes;
- passes typecheck, tests, build, dependency audit, container build, and CodeQL.

For economic changes, distinguish **quoted edge**, **realized customer P&L**, and **builder contribution margin**. They are separate claims and separate ledgers.

## Security

Do not put vulnerability details in a public issue. Follow [SECURITY.md](SECURITY.md).
