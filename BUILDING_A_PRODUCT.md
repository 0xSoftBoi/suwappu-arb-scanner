# Build a Paid Arb Intelligence Product on Suwappu

The strongest product to build from this repository is not “a bot that guarantees arbitrage profit.” It is a **decision and operations layer** that reduces the work required to find, qualify, route, approve, and audit cross-chain opportunities.

Start read-only. You can test willingness to pay long before you ask a customer for execution authority.

## 1. Pick the job the customer is paying for

Three useful stages have increasingly strong retention—and increasingly serious operational obligations.

### Stage 1 — Quote-qualified monitor

Sell a reliable monitor for chosen assets, sizes, and chains:

- executable-quote screens instead of generic reference prices,
- conservative minimum-output qualification,
- configurable notional/edge thresholds,
- delivery to webhook, email, Slack, or a dashboard,
- history and “why this was rejected” diagnostics,
- API/market coverage visibility.

This stage needs no wallet and has no money-moving authority. Good paid boundaries are more saved monitors, higher cadence, longer history, more delivery destinations, exports, and team access.

Version 2.0 of this repository already supplies the hard-to-fake substrate for this stage: durable scanner-qualified state/history, transition/cooldown webhook delivery, stable retry IDs, machine-readable scan records, request/concurrency budgets, and a production runbook. A hosted product still needs customer tenancy, auth/billing, UI/delivery integrations, and durable service-grade storage.

### Stage 2 — Analyst / approval workspace

Add the workflow around a signal:

- snapshot both-chain inventory,
- refresh quotes at the customer's actual size,
- show minimum output, gas, route, TTL, and uncovered costs,
- record a human/risk-engine decision,
- keep comments, approvals, and an immutable intent history,
- generate the next-step execution plan without submitting it.

This is often more defensible than the raw signal. Customers pay for fewer false positives, faster decisions, auditability, and team coordination.

### Stage 3 — Bounded managed automation

Only after the workflow has retained users should you add capital movement. A two-leg arbitrage action is not one ordinary swap: either leg can succeed while the other fails.

Production automation needs, at minimum:

1. inventory and exposure caps per chain/token/customer;
2. fresh wallet-bound quotes for the intended notional;
3. simulation with `would_execute=true` for every leg;
4. an application-owned policy/approval boundary;
5. a durable economic intent and stable idempotency key **before** each submission;
6. a defined sequencing, hedge, cancel, or unwind policy for one-leg failure;
7. reconciliation from final swap/chain status—not HTTP acceptance;
8. inventory rebalance as its own measured economic action;
9. a kill switch and operator audit trail.

Do not bolt two `execute` calls onto the scanner loop and call that arbitrage.

## 2. Measure the funnel that creates value

A useful product funnel is:

```text
successful market coverage
  -> first-pass screen
  -> exact quote qualification
  -> delivered / saved candidate
  -> reviewed decision
  -> approved intent (optional)
  -> final reconciled execution (optional)
  -> retained monitor / team
```

Track the stages separately. That makes it possible to diagnose whether you have a market-data problem, a qualification problem, a delivery problem, or an execution problem.

Suggested product metrics:

| Layer | Metrics |
|---|---|
| Activation | first successful configured scan; first verified delivery destination |
| Signal quality | market coverage, quote failure rate, first-pass → qualified rate, qualification decay |
| Retention | active monitors/week, repeat sessions, saved monitors, team seats using a monitor |
| Delivery | alert success rate, delivery latency, duplicate alerts |
| Execution, if added | simulation-block rate, approval → submit, final completion, one-leg failures, reconciliation latency, duplicate economic actions |
| Business | paid conversion, ARPA, churn, API cost/customer, support cost/customer, contribution margin |

Do **not** define activation as “the customer found a profitable arb.” Real dislocations can be rare. Activation should prove that the customer's intended market is covered and their workflow is live.

## 3. Keep product revenue and trading P&L separate

There are two ledgers.

### Your product ledger

```text
builder contribution margin
  = subscription / usage revenue
  - Suwappu API cost
  - alert + storage + compute cost
  - payment fees
  - attributable support / operations cost
```

### The customer's strategy ledger

```text
realized strategy P&L
  = final proceeds
  - acquisition cost
  - realized gas / route / venue fees
  - inventory transfer or rebalance cost
  - hedge / unwind losses
```

A quote is not a fill. A conservative quoted edge is not realized P&L. Customer P&L is not your SaaS revenue.

This separation lets you price a useful monitoring/workflow product even when a user's strategy has no edge—and prevents you from hiding an unprofitable SaaS business behind hypothetical trading returns.

## 4. Budget Suwappu calls before choosing cadence

The scanner exposes `quoteRequests` because request economics are part of the product.

For `A` assets across `N` configured chains with at most `K` exact qualifications globally:

```text
maximum quote calls per scan = 2 × A × N + K

API cost per scan
  = charged quote calls
  × live quote credit weight
  × live credit USD value
```

With the default one asset, four chains, and three exact qualifications, that is at most 11 quote calls per scan. Actual work can be lower when coverage fails or no positive first-pass screen exists.

`--max-quote-calls` now enforces that worst-case bound **before the first request**. `--max-concurrent-quotes` is a separate burst/rate-pressure control; the default is eight simultaneous quote requests. `--max-quotes-per-minute` caps the rate below your plan's limit when several monitors share a key. Do not raise either merely to make a large monitor configuration fit. Make the customer/plan economics justify the larger budget first.

Suwappu pricing/rate limits can change. Query `GET /v1/agent/billing` and honor live rate-limit headers instead of hardcoding a dollar cost or requests/minute into your business model. Paid/bypass tiers can have very different marginal call economics from a metered free-tier key.

Before shipping a plan, calculate:

```text
monthly API cost/customer
  = calls/scan × scans/day × active days × charged cost/call

gross contribution/customer
  = customer revenue - all variable customer costs
```

Then add a margin buffer for retries, upstream errors, larger asset sets, and support.

## 5. Prevent “alert spam” from becoming your churn engine

Raw threshold alerts are easy to clone. This repository now implements the base stateful monitor contract:

- deduplicate the same normalized config + asset/buy/sell direction;
- alert on entry and optional cooldown rather than every poll;
- keep a stable `alertId` across uncertain webhook retries;
- retain bounded scan history, coverage, error count, quote usage, and config fingerprint;
- suppress promotion when required gas-cost coverage is incomplete;
- refuse to infer candidate decay from a degraded scan.

Useful hosted-product extensions are hysteresis with separate enter/exit thresholds, explicit “candidate decayed” duration analytics, user feedback labels, longer database-backed history, and multi-channel delivery. Do not describe those as implemented by this CLI until they are.

The durable state here is local single-writer state, not a multi-tenant database. A hosted service should use tenant-scoped storage/locks and an outbound webhook egress boundary; do not mount the same local state directory into multiple replicas.

## 6. Use OSS as the bar, not as a feature checklist

[Hummingbot's Arbitrage Executor](https://hummingbot.org/strategies/v2-strategies/executors/arbitrage-executor/) validates candidate markets, tracks orders, accounts for transaction costs, and owns execution state. The [XEMM Executor](https://hummingbot.org/strategies/v2-strategies/executors/xemm-executor/) adds live order management, balance validation, and changing profitability calculations.

That is the correct benchmark for claiming “execution engine.” This repository intentionally stops earlier. Its differentiation is:

- Suwappu-native route qualification,
- a permanently read-only integration surface,
- stateful/idempotent alert operations with bounded API work,
- a safe handoff into Suwappu quote/simulation/execution primitives,
- product-grade signal provenance and economics.

If you need strategy replay/paper/live promotion, use the [Suwappu Flywheel](https://github.com/0xSoftBoi/suwappu-flywheel) patterns rather than embedding an untested strategy promotion mechanism here.

## 7. A practical 30-day product validation

Do not start by building autonomous execution.

### Week 1 — Run the instrumented monitor

- Create one monitor per intended customer/segment.
- Export the built-in scan/history records and measure coverage, quote calls, errors, first-pass screens, and qualifications.
- Verify signed webhook delivery end-to-end so “configured” is not confused with “working.”

### Week 2 — Build the customer workflow

- Move tenant history beyond the CLI's local single-writer state when you need multi-replica service operation.
- Let users tune assets, chain pairs, notional, and edge.
- Ask users to label candidates useful / irrelevant and why.

### Week 3 — Test willingness to pay

- Charge for history, higher cadence, more monitors, or team delivery.
- Measure paid conversion and API/support cost per account.
- Interview churned or inactive users; do not infer value only from clicks.

### Week 4 — Decide the next moat

If users retain for intelligence, improve ranking, attribution, and integrations. If they repeatedly ask to act on candidates, build the approval workspace. Add automated execution only when you can state and test the one-leg failure and reconciliation contract.

The goal is not “more bot.” It is a workflow that users repeatedly trust enough to pay for.
