import chalk from "chalk";
import Table from "cli-table3";
import type { Opportunity } from "./scanner.js";

export function validateWebhookUrl(url: string): void {
  const parsed = new URL(url);
  if (!["https:", "http:"].includes(parsed.protocol)) {
    throw new Error("Webhook URL must use http or https");
  }

  const hostname = parsed.hostname;
  const privateRanges = [
    /^127\./,
    /^10\./,
    /^172\.(1[6-9]|2\d|3[01])\./,
    /^192\.168\./,
    /^169\.254\./,
  ];

  if (privateRanges.some((range) => range.test(hostname)) || hostname === "localhost") {
    throw new Error(`Webhook URL hostname ${hostname} is not allowed (private IP)`);
  }
}

export function consoleReport(opportunities: Opportunity[]): void {
  if (opportunities.length === 0) {
    console.log(chalk.dim("No cross-chain spread candidates found."));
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
      chalk.bold("Gross/unit"),
    ],
    style: { head: [], border: [] },
  });

  for (const opportunity of opportunities) {
    const color =
      opportunity.spreadPct > 1
        ? chalk.green
        : opportunity.spreadPct > 0.5
          ? chalk.yellow
          : chalk.white;

    table.push([
      opportunity.token,
      opportunity.buyChain,
      opportunity.sellChain,
      `$${opportunity.buyPrice.toFixed(4)}`,
      `$${opportunity.sellPrice.toFixed(4)}`,
      color(`${opportunity.spreadPct.toFixed(2)}%`),
      color(`$${opportunity.grossSpreadPerUnit.toFixed(4)}`),
    ]);
  }

  console.log(
    `\n${chalk.bold("Cross-chain Spread Candidates")} (${new Date().toLocaleTimeString()})`
  );
  console.log(table.toString());
  console.log(chalk.dim(`Found ${opportunities.length} candidates\n`));
  console.log(
    chalk.dim("Gross spreads do not include gas, bridge costs, swap slippage, fees, or execution risk.")
  );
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
        opportunities: opportunities.map((opportunity) => ({
          token: opportunity.token,
          buyChain: opportunity.buyChain,
          sellChain: opportunity.sellChain,
          spreadPct: opportunity.spreadPct,
          grossSpreadPerUnit: opportunity.grossSpreadPerUnit,
        })),
      }),
    });
  } catch (error) {
    console.error(chalk.red(`Webhook failed: ${error}`));
  }
}
