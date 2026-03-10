import chalk from "chalk";
import Table from "cli-table3";
import type { Opportunity } from "./scanner.js";

export function consoleReport(opportunities: Opportunity[]): void {
  if (opportunities.length === 0) {
    console.log(chalk.dim("No arbitrage opportunities found."));
    return;
  }

  const table = new Table({
    head: [
      chalk.bold("Token"),
      chalk.bold("Buy Chain"),
      chalk.bold("Sell Chain"),
      chalk.bold("Buy Price"),
      chalk.bold("Sell Price"),
      chalk.bold("Spread"),
      chalk.bold("Profit/unit"),
    ],
    style: { head: [], border: [] },
  });

  for (const opp of opportunities) {
    const color =
      opp.spreadPct > 1 ? chalk.green : opp.spreadPct > 0.5 ? chalk.yellow : chalk.white;

    table.push([
      opp.token,
      opp.buyChain,
      opp.sellChain,
      `$${opp.buyPrice.toFixed(4)}`,
      `$${opp.sellPrice.toFixed(4)}`,
      color(`${opp.spreadPct.toFixed(2)}%`),
      color(`$${opp.estimatedProfit.toFixed(4)}`),
    ]);
  }

  console.log(`\n${chalk.bold("Arbitrage Opportunities")} (${new Date().toLocaleTimeString()})`);
  console.log(table.toString());
  console.log(chalk.dim(`Found ${opportunities.length} opportunities\n`));
}

export async function webhookReport(
  opportunities: Opportunity[],
  webhookUrl: string
): Promise<void> {
  try {
    await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        timestamp: new Date().toISOString(),
        count: opportunities.length,
        opportunities: opportunities.map((o) => ({
          token: o.token,
          buyChain: o.buyChain,
          sellChain: o.sellChain,
          spreadPct: o.spreadPct,
          estimatedProfit: o.estimatedProfit,
        })),
      }),
    });
  } catch (err) {
    console.error(chalk.red(`Webhook failed: ${err}`));
  }
}
