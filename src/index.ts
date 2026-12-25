#!/usr/bin/env bun
import { Command } from "commander";
import chalk from "chalk";
import ora from "ora";
import { loadConfig } from "./config.js";
import { maximumQuoteCalls, scanQuotes, type ScannerConfig } from "./scanner.js";
import { consoleReport, webhookReport, validateWebhookUrl } from "./reporter.js";
import {
  listScanHistory,
  markAlertsDelivered,
  updateMonitorState,
  withMonitorLock,
} from "./monitor.js";
import { DEFAULT_ASSETS, DEFAULT_CHAINS, DEFAULT_QUOTE_TOKEN } from "./tokens.js";
import { QuoteRateLimiter } from "./rate-limit.js";
import { SuwappuQuoteReader } from "./suwappu.js";

interface ScanOptions {
  minEdge?: string;
  minSpread?: string;
  minProfit?: string;
  notional?: string;
  assets?: string;
  tokens?: string;
  chains?: string;
  maxCandidates?: string;
  maxQuoteCalls?: string;
  maxConcurrentQuotes?: string;
  maxQuotesPerMinute?: string;
  alertCooldown?: string;
  webhook?: string;
  json?: boolean;
  failOnDegraded?: boolean;
}

const program = new Command();

program
  .name("suwappu-arb")
  .description("Stateful, read-only cross-chain opportunity monitoring with Suwappu quotes")
  .version("2.1.0");

function csv(value: string | undefined, fallback: string[]): string[] {
  if (!value) return fallback;
  return value.split(",").map((item) => item.trim()).filter(Boolean);
}

function positiveNumber(value: string | undefined, fallback: number, label: string): number {
  const parsed = Number(value ?? fallback);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${label} must be a positive number`);
  }
  return parsed;
}

function boundedInteger(
  value: string | undefined,
  fallback: number,
  label: string,
  minimum: number,
  maximum: number,
): number {
  const parsed = Number(value ?? fallback);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(`${label} must be an integer from ${minimum} to ${maximum}`);
  }
  return parsed;
}

function nonNegativeNumber(value: string | undefined, fallback: number, label: string): number {
  const parsed = Number(value ?? fallback);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`${label} must be a non-negative number`);
  }
  return parsed;
}

function buildScannerConfig(opts: ScanOptions): ScannerConfig {
  const minEdgePct = Number(opts.minProfit ?? opts.minSpread ?? opts.minEdge ?? "0.5");
  if (!Number.isFinite(minEdgePct) || minEdgePct < 0) {
    throw new Error("--min-edge must be a non-negative percentage");
  }

  const maxCandidates = boundedInteger(opts.maxCandidates, 3, "--max-candidates", 1, 20);
  const maxQuoteCalls = boundedInteger(opts.maxQuoteCalls, 100, "--max-quote-calls", 1, 10_000);
  const maxConcurrentQuotes = boundedInteger(
    opts.maxConcurrentQuotes,
    8,
    "--max-concurrent-quotes",
    1,
    32,
  );

  return {
    assets: csv(opts.tokens ?? opts.assets, DEFAULT_ASSETS),
    chains: csv(opts.chains, DEFAULT_CHAINS),
    quoteToken: DEFAULT_QUOTE_TOKEN,
    quoteAmount: positiveNumber(opts.notional, 100, "--notional"),
    minEdgePct,
    maxCandidates,
    maxQuoteCalls,
    maxConcurrentQuotes,
  };
}

// One limiter per process: watch scans share the same rolling minute.
function buildRateLimiter(opts: ScanOptions): QuoteRateLimiter {
  const cap = opts.maxQuotesPerMinute === undefined
    ? undefined
    : boundedInteger(opts.maxQuotesPerMinute, 0, "--max-quotes-per-minute", 1, 10_000);
  return new QuoteRateLimiter(cap, (waitMs) => {
    console.error(chalk.dim(`Waiting ${Math.ceil(waitMs / 1_000)}s for the Suwappu request limit...`));
  });
}

function addScanOptions(command: Command): Command {
  return command
    .option("--min-edge <pct>", "Minimum conservative quoted edge %", "0.5")
    .option("--min-spread <pct>", "Deprecated alias for --min-edge")
    .option("--min-profit <pct>", "Deprecated alias for --min-edge")
    .option("--notional <amount>", "Quote-token notional per first leg", "100")
    .option("--assets <list>", "Comma-separated assets")
    .option("--tokens <list>", "Deprecated alias for --assets")
    .option("--chains <list>", "Comma-separated chain keys")
    .option("--max-candidates <n>", "Exact-qualify at most N first-pass candidates", "3")
    .option("--max-quote-calls <n>", "Fail before scanning if the worst-case quote count exceeds N", "100")
    .option("--max-concurrent-quotes <n>", "Bound simultaneous Suwappu quote requests", "8")
    .option("--max-quotes-per-minute <n>", "Pace quote requests below your plan's limit (default: the limit the API reports, 30 until known)")
    .option("--alert-cooldown <seconds>", "Re-alert an active candidate after this many seconds; 0 means transitions only", "900")
    .option("--webhook <url>", "HTTPS webhook for newly active/cooldown-qualified candidates")
    .option("--json", "emit a machine-readable scan record", false)
    .option("--fail-on-degraded", "exit non-zero when any quote request fails", false);
}

async function runScan(
  opts: ScanOptions,
  limiter: QuoteRateLimiter,
  webhookFailureIsFatal: boolean,
): Promise<void> {
  if (opts.webhook) validateWebhookUrl(opts.webhook);
  const runtime = loadConfig();
  const scannerConfig = buildScannerConfig(opts);
  const alertCooldownSeconds = nonNegativeNumber(opts.alertCooldown, 900, "--alert-cooldown");
  if (alertCooldownSeconds > 86_400) throw new Error("--alert-cooldown must be <= 86400 seconds");

  // Wait before taking the lock: a watch stopped while idle must not leave it behind.
  await limiter.waitForRoom(maximumQuoteCalls(scannerConfig));
  await withMonitorLock(async () => {
    const reader = new SuwappuQuoteReader(runtime.apiKey, undefined, undefined, undefined, limiter);
    const spinner = opts.json ? undefined : ora(
      `Quoting ${scannerConfig.assets.length} asset(s) across ${scannerConfig.chains.length} chains...`,
    ).start();

    let result: Awaited<ReturnType<typeof scanQuotes>>;
    try {
      result = await scanQuotes(scannerConfig, reader);
    } finally {
      spinner?.stop();
    }

    const monitor = updateMonitorState(result, scannerConfig, alertCooldownSeconds);
    if (opts.json) {
      console.log(JSON.stringify({
        schemaVersion: 1,
        type: "suwappu.arb.scan",
        mode: "read_only",
        ...result,
        monitor: {
          configFingerprint: monitor.configFingerprint,
          active: monitor.active,
          entered: monitor.entered,
          becameInactive: monitor.becameInactive,
          deliveryCandidates: monitor.deliveryKeys.length,
        },
      }));
    } else {
      consoleReport(result);
      console.log(chalk.dim(
        `Monitor ${monitor.configFingerprint}: ${monitor.active} active · ${monitor.entered} entered · ${monitor.becameInactive} became inactive · ${monitor.deliveryKeys.length} due for delivery`,
      ));
    }

    if (result.assetsCovered === 0) {
      throw new Error("Scan had no asset with at least two fully quoted chains; refusing to report healthy coverage");
    }

    if (opts.webhook && monitor.deliveryOpportunities.length > 0) {
      const deliveryResult = { ...result, opportunities: monitor.deliveryOpportunities };
      try {
        await webhookReport(deliveryResult, opts.webhook, {
          configFingerprint: monitor.configFingerprint,
          alertIds: monitor.deliveryIds,
        });
        markAlertsDelivered(monitor.deliveryKeys);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (webhookFailureIsFatal) throw new Error(`Alert delivery failed: ${message}`);
        console.error(chalk.red(`Alert delivery failed: ${message}`));
      }
    }

    if (opts.failOnDegraded && result.errors.length > 0) {
      throw new Error(`Scan degraded: ${result.errors.length} quote request(s) failed`);
    }
  });
}

addScanOptions(
  program.command("scan").description("Run one read-only quote screen and exact-qualify top candidates"),
).action(async (opts: ScanOptions) => {
  await runScan(opts, buildRateLimiter(opts), true);
});

addScanOptions(
  program.command("watch").description("Repeat quote screens without overlapping in-flight scans"),
)
  .option("--interval <seconds>", "Base cooldown after each completed scan", "60")
  .action(async (opts: ScanOptions & { interval?: string }) => {
    const intervalSeconds = positiveNumber(opts.interval, 60, "--interval");
    const limiter = buildRateLimiter(opts);

    console.log(chalk.bold("Arb Scanner — Watch Mode"));
    console.log(`  Interval: ${intervalSeconds}s`);
    console.log(chalk.dim("  Read-only quote requests only. Press Ctrl+C to stop.\n"));

    let consecutiveFailures = 0;
    while (true) {
      try {
        await runScan(opts, limiter, false);
        consecutiveFailures = 0;
      } catch (error) {
        consecutiveFailures += 1;
        console.error(chalk.red(error instanceof Error ? error.message : String(error)));
      }

      const backoffMultiplier = Math.min(2 ** Math.max(0, consecutiveFailures - 1), 8);
      const waitMs = intervalSeconds * 1_000 * backoffMultiplier;
      if (consecutiveFailures > 1) {
        console.error(chalk.dim(
          `Backing off ${waitMs / 1_000}s after ${consecutiveFailures} consecutive scan failures.`,
        ));
      }
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  });

program
  .command("history")
  .description("Inspect durable read-only scan history without using API credits")
  .option("--limit <n>", "number of recent scans", (value) => Number.parseInt(value, 10), 20)
  .option("--json", "emit machine-readable history", false)
  .action((opts) => {
    const history = listScanHistory(opts.limit);
    if (opts.json) {
      console.log(JSON.stringify(history, null, 2));
      return;
    }
    for (const item of history) {
      const state = item.degraded ? "DEGRADED" : "OK";
      console.log(
        `${item.observedAt} ${state} qualified=${item.opportunityCount} coverage=${item.marketsCovered}/${item.marketsAttempted} quotes=${item.quoteRequests}/${item.maxQuoteCalls} monitor=${item.configFingerprint}`,
      );
    }
    if (history.length === 0) console.log("No scan history recorded yet.");
  });

program
  .command("markets")
  .alias("tokens")
  .description("Show the default quote market and chains")
  .action(() => {
    console.log(chalk.bold("Default quote market:"));
    console.log(`  Assets: ${DEFAULT_ASSETS.join(", ")}`);
    console.log(`  Quote token: ${DEFAULT_QUOTE_TOKEN}`);
    console.log(chalk.bold("\nDefault chains:"));
    console.log(`  ${DEFAULT_CHAINS.join(", ")}`);
    console.log(chalk.dim("\nUse --assets WETH and add polygon when you need the common wrapped asset."));
  });

program.parseAsync().catch((error: unknown) => {
  console.error(chalk.red(error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
});
