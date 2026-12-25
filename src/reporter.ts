import { createHmac } from "node:crypto";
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

  const allowlistRaw = process.env.SUWAPPU_WEBHOOK_ALLOWED_HOSTS;
  if (allowlistRaw !== undefined) {
    const allowed = allowlistRaw
      .split(",")
      .map((value) => value.trim().replace(/\.$/, "").toLowerCase())
      .filter(Boolean);
    if (allowed.length === 0) {
      throw new Error("SUWAPPU_WEBHOOK_ALLOWED_HOSTS is set but contains no hosts");
    }
    if (!allowed.includes(hostname)) {
      throw new Error(`Webhook hostname ${hostname} is not in SUWAPPU_WEBHOOK_ALLOWED_HOSTS`);
    }
  }
}

function webhookTimeoutMs(): number {
  const value = Number(process.env.SUWAPPU_WEBHOOK_TIMEOUT_MS ?? "10000");
  if (!Number.isFinite(value) || value < 100 || value > 30_000) {
    throw new Error("SUWAPPU_WEBHOOK_TIMEOUT_MS must be between 100 and 30000 milliseconds");
  }
  return value;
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
      `${result.quoteAmount} ${result.quoteToken} notional · ${result.assetsCovered} asset(s) cross-chain covered · ${result.marketsCovered}/${result.marketsAttempted} markets covered · ${result.quoteRequests}/${result.maxQuoteCalls} quote calls · concurrency <=${result.maxConcurrentQuotes}`,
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

  for (const warning of result.warnings) {
    console.log(chalk.yellow(`Note: ${warning.asset}/${warning.chain}: ${warning.message}`));
  }

  console.log(
    chalk.dim(
      "Read-only screen only. It assumes pre-positioned inventory and does not model inventory rebalancing, bridge latency, MEV, partial fills, or final execution. Re-quote and simulate before any trade.",
    ),
  );
}

export interface WebhookDeliveryMetadata {
  configFingerprint: string;
  alertIds: string[];
}

export async function webhookReport(
  result: ScanResult,
  webhookUrl: string,
  metadata?: WebhookDeliveryMetadata,
): Promise<void> {
  validateWebhookUrl(webhookUrl);
  if (metadata && metadata.alertIds.length !== result.opportunities.length) {
    throw new Error("Webhook delivery metadata must contain one alert ID per opportunity");
  }
  const body = JSON.stringify({
      schemaVersion: 1,
      type: "suwappu.arb.quote_candidate",
      mode: "read_only",
      observedAt: result.observedAt,
      quoteToken: result.quoteToken,
      quoteAmount: result.quoteAmount,
      quoteRequests: result.quoteRequests,
      maxQuoteCalls: result.maxQuoteCalls,
      maxConcurrentQuotes: result.maxConcurrentQuotes,
      opportunities: result.opportunities.map((opportunity, index) => ({
        ...(metadata ? { alertId: metadata.alertIds[index] } : {}),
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
      ...(metadata ? { monitor: { configFingerprint: metadata.configFingerprint } } : {}),
    });

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const secret = process.env.SUWAPPU_WEBHOOK_SECRET;
  if (secret !== undefined) {
    if (secret.length < 16) throw new Error("SUWAPPU_WEBHOOK_SECRET must be at least 16 characters");
    const timestamp = Math.floor(Date.now() / 1_000).toString();
    headers["X-Suwappu-Timestamp"] = timestamp;
    headers["X-Suwappu-Signature"] = `sha256=${createHmac("sha256", secret)
      .update(`${timestamp}.${body}`)
      .digest("hex")}`;
  }

  let response: Response;
  try {
    response = await fetch(webhookUrl, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(webhookTimeoutMs()),
      headers,
      body,
    });
  } catch (error) {
    const timeout = error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name);
    throw new Error(`Webhook ${timeout ? "timed out" : "transport failed"}`);
  }

  if (!response.ok) {
    throw new Error(`Webhook returned HTTP ${response.status}`);
  }
}
