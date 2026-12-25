import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  listScanHistory,
  markAlertsDelivered,
  scannerFingerprint,
  updateMonitorState,
  withMonitorLock,
} from "../src/monitor.js";
import type {
  QualifiedOpportunity,
  ScanResult,
  ScannerConfig,
} from "../src/scanner.js";

let temporaryDirectory: string | undefined;

function useTemporaryState(): string {
  temporaryDirectory = mkdtempSync(join(tmpdir(), "suwappu-arb-test-"));
  process.env.SUWAPPU_ARB_STATE_DIR = temporaryDirectory;
  return temporaryDirectory;
}

afterEach(() => {
  delete process.env.SUWAPPU_ARB_STATE_DIR;
  delete process.env.SUWAPPU_ARB_HISTORY_LIMIT;
  if (temporaryDirectory) rmSync(temporaryDirectory, { recursive: true, force: true });
  temporaryDirectory = undefined;
});

function config(overrides: Partial<ScannerConfig> = {}): ScannerConfig {
  return {
    assets: ["ETH"],
    chains: ["base", "arbitrum"],
    quoteToken: "USDC",
    quoteAmount: 100,
    minEdgePct: 0.5,
    maxCandidates: 1,
    maxQuoteCalls: 10,
    maxConcurrentQuotes: 2,
    ...overrides,
  };
}

function opportunity(expiresAtMs: number): QualifiedOpportunity {
  return {
    asset: "ETH",
    quoteToken: "USDC",
    buyChain: "base",
    sellChain: "arbitrum",
    inputAmount: 100,
    buyExpectedAsset: 0.05,
    buyMinimumAsset: 0.049,
    sellExpectedQuote: 102,
    sellMinimumQuote: 101,
    estimatedGasUsd: 0.2,
    reportedRouteFeesUsd: 0,
    gasEstimateComplete: true,
    routeFeeEstimateComplete: true,
    expectedEdgeUsd: 1.8,
    expectedEdgePct: 1.8,
    conservativeEdgeUsd: 0.8,
    conservativeEdgePct: 0.8,
    expiresAtMs,
  };
}

function result(
  observedAtMs: number,
  opportunities: QualifiedOpportunity[],
  errors: ScanResult["errors"] = [],
): ScanResult {
  return {
    observedAt: new Date(observedAtMs).toISOString(),
    quoteToken: "USDC",
    quoteAmount: 100,
    quoteRequests: 5,
    maxQuoteCalls: 10,
    maxConcurrentQuotes: 2,
    assetsCovered: 1,
    marketsAttempted: 2,
    marketsCovered: 2,
    screened: [],
    opportunities,
    errors,
    warnings: [],
  };
}

describe("durable monitor state", () => {
  test("delivers on entry, suppresses a continuous candidate, and re-alerts on clean re-entry", () => {
    useTemporaryState();
    const start = 1_800_000_000_000;
    const cfg = config();

    const first = updateMonitorState(result(start, [opportunity(start + 60_000)]), cfg, 900, start);
    expect(first.entered).toBe(1);
    expect(first.deliveryKeys).toHaveLength(1);
    expect(first.deliveryIds).toHaveLength(1);
    markAlertsDelivered(first.deliveryKeys, new Date(start).toISOString());

    const continuous = updateMonitorState(
      result(start + 1_000, [opportunity(start + 61_000)]),
      cfg,
      900,
      start + 1_000,
    );
    expect(continuous.entered).toBe(0);
    expect(continuous.deliveryKeys).toEqual([]);

    const inactive = updateMonitorState(result(start + 2_000, []), cfg, 900, start + 2_000);
    expect(inactive.becameInactive).toBe(1);
    expect(inactive.active).toBe(0);

    const reentry = updateMonitorState(
      result(start + 3_000, [opportunity(start + 63_000)]),
      cfg,
      900,
      start + 3_000,
    );
    expect(reentry.entered).toBe(1);
    expect(reentry.deliveryKeys).toHaveLength(1);
  });

  test("does not manufacture decay or re-entry when coverage is degraded", () => {
    useTemporaryState();
    const start = 1_800_000_000_000;
    const cfg = config();
    const first = updateMonitorState(result(start, [opportunity(start + 60_000)]), cfg, 900, start);
    markAlertsDelivered(first.deliveryKeys, new Date(start).toISOString());

    const degraded = updateMonitorState(
      result(start + 1_000, [], [
        { asset: "ETH", chain: "arbitrum", leg: "buy", message: "unavailable" },
      ]),
      cfg,
      900,
      start + 1_000,
    );
    expect(degraded.active).toBe(1);
    expect(degraded.becameInactive).toBe(0);

    const recovered = updateMonitorState(
      result(start + 2_000, [opportunity(start + 62_000)]),
      cfg,
      900,
      start + 2_000,
    );
    expect(recovered.entered).toBe(0);
    expect(recovered.deliveryKeys).toEqual([]);
  });

  test("keeps an undelivered alert ID stable so receivers can deduplicate retries", () => {
    useTemporaryState();
    const start = 1_800_000_000_000;
    const cfg = config();
    const first = updateMonitorState(result(start, [opportunity(start + 60_000)]), cfg, 900, start);
    const retry = updateMonitorState(
      result(start + 1_000, [opportunity(start + 61_000)]),
      cfg,
      900,
      start + 1_000,
    );
    expect(retry.deliveryIds).toEqual(first.deliveryIds);
  });

  test("keeps a failed re-entry delivery ID stable across the new active epoch", () => {
    useTemporaryState();
    const start = 1_800_000_000_000;
    const cfg = config();
    const first = updateMonitorState(result(start, [opportunity(start + 60_000)]), cfg, 900, start);
    markAlertsDelivered(first.deliveryKeys, new Date(start).toISOString());
    updateMonitorState(result(start + 1_000, []), cfg, 900, start + 1_000);

    const reentry = updateMonitorState(
      result(start + 2_000, [opportunity(start + 62_000)]),
      cfg,
      900,
      start + 2_000,
    );
    const retry = updateMonitorState(
      result(start + 3_000, [opportunity(start + 63_000)]),
      cfg,
      900,
      start + 3_000,
    );

    expect(reentry.deliveryIds).toHaveLength(1);
    expect(retry.deliveryIds).toEqual(reentry.deliveryIds);
  });

  test("supports bounded cooldown re-alerts and bounded history", () => {
    useTemporaryState();
    process.env.SUWAPPU_ARB_HISTORY_LIMIT = "2";
    const start = 1_800_000_000_000;
    const cfg = config();
    const first = updateMonitorState(result(start, [opportunity(start + 60_000)]), cfg, 60, start);
    markAlertsDelivered(first.deliveryKeys, new Date(start).toISOString());

    const second = updateMonitorState(
      result(start + 61_000, [opportunity(start + 121_000)]),
      cfg,
      60,
      start + 61_000,
    );
    expect(second.deliveryKeys).toHaveLength(1);
    updateMonitorState(result(start + 62_000, []), cfg, 60, start + 62_000);

    const history = listScanHistory(10);
    expect(history).toHaveLength(2);
    expect(history[0].observedAt).toBe(new Date(start + 62_000).toISOString());
  });

  test("fingerprints normalized scan policy and fails closed on corrupt state", () => {
    const stateDir = useTemporaryState();
    expect(scannerFingerprint(config({ assets: [" eth "], chains: ["ARBITRUM", "base"] }))).toBe(
      scannerFingerprint(config({ assets: ["ETH"], chains: ["base", "arbitrum"] })),
    );

    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, "monitor-state.json"), "{not json", "utf-8");
    expect(() => listScanHistory()).toThrow("contains invalid JSON");
  });

  test("refuses overlapping scans that share a state directory", async () => {
    useTemporaryState();
    let release!: () => void;
    const blocker = new Promise<void>((resolve) => { release = resolve; });
    const first = withMonitorLock(async () => blocker);

    await expect(withMonitorLock(async () => undefined)).rejects.toThrow("another scan may be active");
    release();
    await first;
  });
});
