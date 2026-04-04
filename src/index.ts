#!/usr/bin/env bun
import { Command } from "commander";
import chalk from "chalk";
import ora from "ora";
import { loadConfig } from "./config.js";
import { scanAll, findOpportunities } from "./scanner.js";
import { consoleReport, webhookReport, validateWebhookUrl } from "./reporter.js";
import { DEFAULT_TOKENS, DEFAULT_CHAINS } from "./tokens.js";
import { createClient } from "@suwappu/sdk";

const program = new Command();

program
  .name("suwappu-arb")
  .description("Cross-chain arbitrage opportunity scanner using Suwappu DEX")
  .version("1.0.0");

program
  .command("scan")
  .description("One-time scan for arbitrage opportunities")
  .option("--min-profit <pct>", "Minimum profit %", "0.5")
  .option("--chains <chains>", "Chains to scan (comma-separated)")
  .option("--tokens <tokens>", "Tokens to scan (comma-separated)")
  .option("--webhook <url>", "Webhook URL for notifications")
  .action(async (opts) => {
    const config = loadConfig();
    const client = createClient({ apiKey: config.apiKey });
    const minProfit = parseFloat(opts.minProfit);

    if (minProfit <= 0) {
      console.error('--min-profit must be positive');
      process.exit(1);
    }

    if (opts.webhook) {
      validateWebhookUrl(opts.webhook);
    }

    const chains = opts.chains?.split(",") ?? DEFAULT_CHAINS;
    const tokens = opts.tokens?.split(",") ?? DEFAULT_TOKENS;

    const spinner = ora(`Scanning ${tokens.length} tokens across ${chains.length} chains...`).start();
    const results = await scanAll(tokens, chains, client);
    spinner.stop();

    const opportunities = findOpportunities(results, minProfit);
    consoleReport(opportunities);

    if (opts.webhook && opportunities.length > 0) {
      await webhookReport(opportunities, opts.webhook);
    }
  });

program
  .command("watch")
  .description("Continuously monitor for arbitrage opportunities")
  .option("--interval <seconds>", "Scan interval in seconds", "60")
  .option("--min-profit <pct>", "Minimum profit %", "0.5")
  .option("--chains <chains>", "Chains to scan (comma-separated)")
  .option("--tokens <tokens>", "Tokens to scan (comma-separated)")
  .option("--webhook <url>", "Webhook URL for notifications")
  .action(async (opts) => {
    const config = loadConfig();
    const client = createClient({ apiKey: config.apiKey });
    const interval = parseInt(opts.interval, 10) * 1000;
    const minProfit = parseFloat(opts.minProfit);

    if (minProfit <= 0) {
      console.error('--min-profit must be positive');
      process.exit(1);
    }

    if (opts.webhook) {
      validateWebhookUrl(opts.webhook);
    }

    const chains = opts.chains?.split(",") ?? DEFAULT_CHAINS;
    const tokens = opts.tokens?.split(",") ?? DEFAULT_TOKENS;

    console.log(chalk.bold("Arb Scanner — Watch Mode"));
    console.log(`  Tokens: ${tokens.join(", ")}`);
    console.log(`  Chains: ${chains.join(", ")}`);
    console.log(`  Min profit: ${minProfit}%`);
    console.log(`  Interval: ${opts.interval}s`);
    console.log(chalk.dim("\nPress Ctrl+C to stop.\n"));

    const scan = async () => {
      const results = await scanAll(tokens, chains, client);
      const opportunities = findOpportunities(results, minProfit);

      if (opportunities.length > 0) {
        consoleReport(opportunities);
        if (opts.webhook) {
          await webhookReport(opportunities, opts.webhook);
        }
      } else {
        console.log(chalk.dim(`[${new Date().toLocaleTimeString()}] No opportunities above ${minProfit}%`));
      }
    };

    await scan();
    setInterval(scan, interval);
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

program.parse();
