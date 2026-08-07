import { isIP } from "node:net";
import chalk from "chalk";
import Table from "cli-table3";
import type { QualifiedOpportunity, ScanResult } from "./scanner.js";

function isPrivateIp(hostname: string): boolean {
  const host = hostname.replace(/^\[/, "").replace(/\]$/, "").toLowerCase();
  const family = isIP(host);
  if (family === 4) {
    const [a, b] = host.split(".").map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    );
  }
  if (family === 6) {
    return (
      host === "::" ||
      host === "::1" ||
      host.startsWith("::ffff:") ||
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      host.startsWith("fe8") ||
      host.startsWith("fe9") ||
      host.startsWith("fea") ||
      host.startsWith("feb") ||
      host.startsWith("ff")
    );
  }
  return false;
}

export function validateWebhookUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Webhook URL is invalid");
  }

  if (parsed.protocol !== "https:") {
    throw new Error("Webhook URL must use https");
  }

  const hostname = parsed.hostname.replace(/\.$/, "").toLowerCase();
  if (
    !hostname ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    isPrivateIp(hostname)
  ) {
    throw new Error(`Webhook URL hostname ${hostname || "<empty>"} is not allowed`);
  }

  if (parsed.username || parsed.password) {
    throw new Error("Webhook URL must not contain embedded credentials");
  }
}

function money(value: number): string {
  const sign = value < 0 ? "-" : "";
  return `${sign}$${Math.abs(value).toFixed(2)}`;
}

function ttlSeconds(opportunity: QualifiedOpportunity): number {
  return Math.max(0, Math.floor((opportunity.expiresAtMs - Date.now()) / 1_000));
}

export function consoleReport(result: ScanResult): void {
  console.log(chalk.bold("\nSuwappu Quote-Qualified Arb Screen"));
  console.log(
    chalk.dim(
      `${result.quoteAmount} ${result.quoteToken} notional · ${result.assetsCovered} asset(s) cross-chain covered · ${result.marketsCovered}/${result.marketsAttempted} markets covered · ${result.quoteRequests} quote calls`,
    ),
  );

  if (result.opportunities.length === 0) {
    console.log(chalk.dim("No candidates passed the conservative quoted-edge threshold."));
    const top = result.screened[0];
    if (top) {
      console.log(
        chalk.dim(
          `Top first-pass screen: ${top.asset} ${top.buyChain} → ${top.sellChain} ${top.screenEdgePct.toFixed(2)}% (not qualified).`,
        ),
      );
    }
  } else {
    const table = new Table({
      head: [
        chalk.bold("Asset"),
        chalk.bold("Buy"),
        chalk.bold("Sell"),
        chalk.bold("Expected edge"),
        chalk.bold("Conservative"),
        chalk.bold("Est. gas"),
        chalk.bold("TTL"),
      ],
      style: { head: [], border: [] },
    });

    for (const opportunity of result.opportunities) {
      table.push([
        opportunity.asset,
        opportunity.buyChain,
        opportunity.sellChain,
        `${money(opportunity.expectedEdgeUsd)} (${opportunity.expectedEdgePct.toFixed(2)}%)`,
        `${money(opportunity.conservativeEdgeUsd)} (${opportunity.conservativeEdgePct.toFixed(2)}%)`,
        `${money(opportunity.estimatedGasUsd)}${opportunity.gasEstimateComplete ? "" : "*"}`,
        `${ttlSeconds(opportunity)}s`,
      ]);
    }
    console.log(table.toString());
  }

  if (result.errors.length > 0) {
    console.log(chalk.yellow(`Partial coverage: ${result.errors.length} quote requests failed.`));
    for (const error of result.errors.slice(0, 5)) {
      console.log(chalk.dim(`  ${error.asset}/${error.chain}/${error.leg}: ${error.message}`));
    }
    if (result.errors.length > 5) {
      console.log(chalk.dim(`  …and ${result.errors.length - 5} more`));
    }
  }

  console.log(
    chalk.dim(
      "Read-only screen only. It assumes pre-positioned inventory and does not model inventory rebalancing, bridge latency, MEV, partial fills, or final execution. Re-quote and simulate before any trade.",
    ),
  );
}

export async function webhookReport(result: ScanResult, webhookUrl: string): Promise<void> {
  validateWebhookUrl(webhookUrl);
  const response = await fetch(webhookUrl, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      schemaVersion: 1,
      type: "suwappu.arb.quote_candidate",
      mode: "read_only",
      observedAt: result.observedAt,
      quoteToken: result.quoteToken,
      quoteAmount: result.quoteAmount,
      quoteRequests: result.quoteRequests,
      opportunities: result.opportunities.map((opportunity) => ({
        asset: opportunity.asset,
        buyChain: opportunity.buyChain,
        sellChain: opportunity.sellChain,
        expectedEdgeUsd: opportunity.expectedEdgeUsd,
        expectedEdgePct: opportunity.expectedEdgePct,
        conservativeEdgeUsd: opportunity.conservativeEdgeUsd,
        conservativeEdgePct: opportunity.conservativeEdgePct,
        estimatedGasUsd: opportunity.estimatedGasUsd,
        reportedRouteFeesUsd: opportunity.reportedRouteFeesUsd,
        gasEstimateComplete: opportunity.gasEstimateComplete,
        routeFeeEstimateComplete: opportunity.routeFeeEstimateComplete,
        expiresAt: new Date(opportunity.expiresAtMs).toISOString(),
      })),
      assumptions: {
        prepositionedInventory: true,
        inventoryRebalancingModeled: false,
        executionPerformed: false,
      },
    }),
  });

  if (!response.ok) {
    throw new Error(`Webhook returned HTTP ${response.status}`);
  }
}
