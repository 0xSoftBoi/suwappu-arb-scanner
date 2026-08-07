#!/usr/bin/env bun
import { Command } from "commander";
import chalk from "chalk";
import ora from "ora";
import { loadConfig } from "./config.js";
import { scanQuotes, type ScannerConfig } from "./scanner.js";
import { consoleReport, webhookReport, validateWebhookUrl } from "./reporter.js";
import { DEFAULT_ASSETS, DEFAULT_CHAINS, DEFAULT_QUOTE_TOKEN } from "./tokens.js";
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
  webhook?: string;
}

const program = new Command();

program
  .name("suwappu-arb")
  .description("Read-only, quote-qualified cross-chain arb screening with Suwappu")
  .version("1.1.0");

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

function buildScannerConfig(opts: ScanOptions): ScannerConfig {
  const minEdgePct = Number(opts.minProfit ?? opts.minSpread ?? opts.minEdge ?? "0.5");
  if (!Number.isFinite(minEdgePct) || minEdgePct < 0) {
    throw new Error("--min-edge must be a non-negative percentage");
  }

  const maxCandidates = Number(opts.maxCandidates ?? "3");
  if (!Number.isInteger(maxCandidates) || maxCandidates < 1 || maxCandidates > 20) {
    throw new Error("--max-candidates must be an integer from 1 to 20");
  }

  return {
    assets: csv(opts.tokens ?? opts.assets, DEFAULT_ASSETS),
    chains: csv(opts.chains, DEFAULT_CHAINS),
    quoteToken: DEFAULT_QUOTE_TOKEN,
    quoteAmount: positiveNumber(opts.notional, 100, "--notional"),
    minEdgePct,
    maxCandidates,
  };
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
    .option("--webhook <url>", "HTTPS webhook for qualified candidates");
}

async function runScan(opts: ScanOptions, webhookFailureIsFatal: boolean): Promise<void> {
  if (opts.webhook) validateWebhookUrl(opts.webhook);
  const runtime = loadConfig();
  const reader = new SuwappuQuoteReader(runtime.apiKey);
  const scannerConfig = buildScannerConfig(opts);
  const spinner = ora(
    `Quoting ${scannerConfig.assets.length} asset(s) across ${scannerConfig.chains.length} chains...`,
  ).start();

  let result;
  try {
    result = await scanQuotes(scannerConfig, reader);
  } finally {
    spinner.stop();
  }

  consoleReport(result);

  if (result.assetsCovered === 0) {
    throw new Error("Scan had no asset with at least two fully quoted chains; refusing to report healthy coverage");
  }

  if (opts.webhook && result.opportunities.length > 0) {
    try {
      await webhookReport(result, opts.webhook);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (webhookFailureIsFatal) throw new Error(`Alert delivery failed: ${message}`);
      console.error(chalk.red(`Alert delivery failed: ${message}`));
    }
  }
}

addScanOptions(
  program.command("scan").description("Run one read-only quote screen and exact-qualify top candidates"),
).action(async (opts: ScanOptions) => {
  await runScan(opts, true);
});

addScanOptions(
  program.command("watch").description("Repeat quote screens without overlapping in-flight scans"),
)
  .option("--interval <seconds>", "Seconds between scan starts", "60")
  .action(async (opts: ScanOptions & { interval?: string }) => {
    const intervalSeconds = positiveNumber(opts.interval, 60, "--interval");

    console.log(chalk.bold("Arb Scanner — Watch Mode"));
    console.log(`  Interval: ${intervalSeconds}s`);
    console.log(chalk.dim("  Read-only quote requests only. Press Ctrl+C to stop.\n"));

    while (true) {
      const startedAt = Date.now();
      try {
        await runScan(opts, false);
      } catch (error) {
        console.error(chalk.red(error instanceof Error ? error.message : String(error)));
      }

      const elapsedMs = Date.now() - startedAt;
      const waitMs = Math.max(0, intervalSeconds * 1_000 - elapsedMs);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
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
