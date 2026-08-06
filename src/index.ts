#!/usr/bin/env bun
import { Command } from "commander";
import chalk from "chalk";
import ora from "ora";
import { loadConfig } from "./config.js";
import { scanAll, findOpportunities } from "./scanner.js";
import { consoleReport, webhookReport, validateWebhookUrl } from "./reporter.js";
import { DEFAULT_TOKENS, DEFAULT_CHAINS } from "./tokens.js";
import { SuwappuPriceReader } from "./suwappu.js";

const program = new Command();

program
  .name("suwappu-arb")
  .description("Read-only cross-chain gross-spread scanner using Suwappu")
  .version("1.0.0");

function spreadThreshold(opts: { minSpread?: string; minProfit?: string }): number {
  const value = Number.parseFloat(opts.minProfit ?? opts.minSpread ?? "0.5");
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error("--min-spread must be a positive number");
  }
  return value;
}

program
  .command("scan")
  .description("One-time scan for cross-chain price discrepancies")
  .option("--min-spread <pct>", "Minimum gross spread %", "0.5")
  .option("--min-profit <pct>", "Deprecated alias for --min-spread")
  .option("--chains <chains>", "Chains to scan (comma-separated)")
  .option("--tokens <tokens>", "Tokens to scan (comma-separated)")
  .option("--webhook <url>", "Webhook URL for notifications")
  .action(async (opts) => {
    const config = loadConfig();
    const prices = new SuwappuPriceReader(config.apiKey);
    const minSpread = spreadThreshold(opts);

    if (opts.webhook) {
      validateWebhookUrl(opts.webhook);
    }

    const chains = opts.chains?.split(",") ?? DEFAULT_CHAINS;
    const tokens = opts.tokens?.split(",") ?? DEFAULT_TOKENS;

    const spinner = ora(`Scanning ${tokens.length} tokens across ${chains.length} chains...`).start();
    const results = await scanAll(tokens, chains, prices);
    spinner.stop();

    const opportunities = findOpportunities(results, minSpread);
    consoleReport(opportunities);

    if (opts.webhook && opportunities.length > 0) {
      await webhookReport(opportunities, opts.webhook);
    }
  });

program
  .command("watch")
  .description("Continuously monitor cross-chain price discrepancies")
  .option("--interval <seconds>", "Scan interval in seconds", "60")
  .option("--min-spread <pct>", "Minimum gross spread %", "0.5")
  .option("--min-profit <pct>", "Deprecated alias for --min-spread")
  .option("--chains <chains>", "Chains to scan (comma-separated)")
  .option("--tokens <tokens>", "Tokens to scan (comma-separated)")
  .option("--webhook <url>", "Webhook URL for notifications")
  .action(async (opts) => {
    const config = loadConfig();
    const prices = new SuwappuPriceReader(config.apiKey);
    const intervalSeconds = Number.parseInt(opts.interval, 10);
    const minSpread = spreadThreshold(opts);

    if (!Number.isFinite(intervalSeconds) || intervalSeconds <= 0) {
      throw new Error("--interval must be a positive number of seconds");
    }

    if (opts.webhook) {
      validateWebhookUrl(opts.webhook);
    }

    const chains = opts.chains?.split(",") ?? DEFAULT_CHAINS;
    const tokens = opts.tokens?.split(",") ?? DEFAULT_TOKENS;

    console.log(chalk.bold("Arb Scanner — Watch Mode"));
    console.log(`  Tokens: ${tokens.join(", ")}`);
    console.log(`  Chains: ${chains.join(", ")}`);
    console.log(`  Min gross spread: ${minSpread}%`);
    console.log(`  Interval: ${intervalSeconds}s`);
    console.log(chalk.dim("\nPress Ctrl+C to stop.\n"));

    const scan = async () => {
      const results = await scanAll(tokens, chains, prices);
      const opportunities = findOpportunities(results, minSpread);

      if (opportunities.length > 0) {
        consoleReport(opportunities);
        if (opts.webhook) {
          await webhookReport(opportunities, opts.webhook);
        }
      } else {
        console.log(
          chalk.dim(
            `[${new Date().toLocaleTimeString()}] No candidates above ${minSpread}% gross spread`
          )
        );
      }
    };

    await scan();
    setInterval(() => void scan(), intervalSeconds * 1000);
    await new Promise(() => {});
  });

program
  .command("tokens")
  .description("List monitored token/chain pairs")
  .action(() => {
    console.log(chalk.bold("Monitored Tokens:"));
    console.log(`  ${DEFAULT_TOKENS.join(", ")}`);
    console.log(chalk.bold("\nMonitored Chains:"));
    console.log(`  ${DEFAULT_CHAINS.join(", ")}`);
  });

program.parseAsync().catch((error: unknown) => {
  console.error(chalk.red(error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
});
