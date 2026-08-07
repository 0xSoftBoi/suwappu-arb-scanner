# Security Policy

This repository is a **read-only quote scanner** built on the [Suwappu Agent API](https://github.com/0xSoftBoi/suwappubot). It requests prices/routes through `POST /v1/agent/quote` and can deliver qualified signals to a user-supplied HTTPS webhook. It does not sign, broadcast, or call managed execution endpoints.

## Reporting a vulnerability

Do not open a public issue for a security report.

- Use GitHub Private Vulnerability Reporting when enabled for this repository, or
- email `security@suwappu.bot`.

Include the affected file/version, reproduction steps, and impact assessment.

Issues in this repository's CLI, webhook handling, dependencies, or quote adapter belong here. Vulnerabilities in the Suwappu API, core bot, contracts, custody/key-management layer, or shared SDK belong under the [core Suwappu security policy](https://github.com/0xSoftBoi/suwappubot/security/policy).

## Threat model

Treat these as sensitive even though the scanner cannot move funds:

- `SUWAPPU_API_KEY` and any future service credentials,
- customer watchlists and thresholds,
- candidate/alert history,
- webhook URLs when they contain opaque routing identifiers.

Never commit credentials. Use separate Agent API keys per environment/customer when turning the example into a service, and scope logs so authorization headers never appear.

The CLI validates obvious unsafe webhook destinations and requires HTTPS. That check is **not** a complete SSRF defense: DNS can resolve or rebind after string validation. A multi-tenant service that accepts webhook URLs from untrusted users should use an outbound allowlist or SSRF-aware proxy, resolve/validate addresses at connection time, limit redirects, set timeouts/body limits, and block cloud metadata/private networks at the egress layer.

## Financial safety boundary

A quoted edge is not a realized return. The scanner intentionally has no execution path because a two-leg arbitrage workflow must handle inventory, quote expiry, sequencing, one-leg failure, idempotency, finality, and rebalancing.

If you build execution separately:

- use fresh wallet-bound quotes and simulation,
- require explicit policy/approval,
- cap notional and chain/token exposure,
- persist economic intent before submit,
- reconcile uncertain outcomes before retrying,
- define a one-leg failure/unwind policy,
- keep a kill switch and immutable audit history.

## Our commitment

- Acknowledge reports within 3 business days.
- Triage and assess severity within 7 business days.
- Coordinate disclosure with the reporter and provide credit unless anonymity is requested.

## Safe harbor

Good-faith research conducted under this policy, without privacy violations, data destruction, or service degradation, will not result in legal action from us. If in doubt, contact us before testing.
