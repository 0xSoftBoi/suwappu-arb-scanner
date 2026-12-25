import { describe, expect, test } from "bun:test";
import { scanQuotes, type ScannerConfig } from "../src/scanner.js";
import type { QuoteReader, QuoteRequest, RouteQuote } from "../src/suwappu.js";

// Quotes are checked against the real clock, so a fixed date would expire.
const NOW = Date.now();

function routeQuote(
  request: QuoteRequest,
  amountOut: number,
  amountOutMin: number,
  costs: { gas?: number | null; bridge?: number | null } = {},
): RouteQuote {
  return {
    quoteId: `q-${request.chain}-${request.fromToken}-${request.toToken}-${request.amount}`,
    fromToken: request.fromToken,
    toToken: request.toToken,
    chain: request.chain,
    amountIn: request.amount,
    amountOut,
    amountOutMin,
    estimatedGasUsd: costs.gas === undefined ? 0.1 : costs.gas,
    bridgeFeeUsd: costs.bridge === undefined ? 0 : costs.bridge,
    priceImpactPct: 0.05,
    route: "Li.Fi",
    expiresAtMs: NOW + 60_000,
  };
}

class FakeQuoteReader implements QuoteReader {
  readonly requests: QuoteRequest[] = [];

  constructor(
    private readonly handler: (request: QuoteRequest, requestNumber: number) => RouteQuote,
  ) {}

  async getQuote(request: QuoteRequest): Promise<RouteQuote> {
    this.requests.push(request);
    return this.handler(request, this.requests.length);
  }
}

function config(overrides: Partial<ScannerConfig> = {}): ScannerConfig {
  return {
    assets: ["ETH"],
    chains: ["base", "arbitrum"],
    quoteToken: "USDC",
    quoteAmount: 100,
    minEdgePct: 0.5,
    maxCandidates: 1,
    maxQuoteCalls: 100,
    maxConcurrentQuotes: 8,
    ...overrides,
  };
}

function twoChainReader(options: { conservativeSell?: number; missingCost?: boolean } = {}) {
  return new FakeQuoteReader((request) => {
    if (request.fromToken === "USDC" && request.toToken === "ETH") {
      if (request.chain === "base") return routeQuote(request, 0.05, 0.0495);
      return routeQuote(request, 0.048, 0.0475);
    }

    if (request.fromToken === "ETH" && request.toToken === "USDC") {
      const isExactQualification = Math.abs(request.amount - 0.0495) < 1e-10;
      if (request.chain === "base") return routeQuote(request, 97, 96.5);
      if (isExactQualification) {
        return routeQuote(
          request,
          102,
          options.conservativeSell ?? 101,
          options.missingCost ? { gas: null, bridge: null } : undefined,
        );
      }
      return routeQuote(request, 100.5, 100);
    }

    throw new Error(`unexpected request ${JSON.stringify(request)}`);
  });
}

describe("quote-qualified arb scan", () => {
  test("exact-qualifies the best direction with the buy leg minimum output", async () => {
    const reader = twoChainReader();
    const result = await scanQuotes(config(), reader);

    expect(result.quoteRequests).toBe(5);
    expect(result.assetsCovered).toBe(1);
    expect(result.marketsAttempted).toBe(2);
    expect(result.marketsCovered).toBe(2);
    expect(result.errors).toEqual([]);
    expect(result.screened).toHaveLength(1);

    const opportunity = result.opportunities[0];
    expect(opportunity.buyChain).toBe("base");
    expect(opportunity.sellChain).toBe("arbitrum");
    expect(opportunity.buyMinimumAsset).toBe(0.0495);
    expect(opportunity.sellMinimumQuote).toBe(101);
    expect(opportunity.estimatedGasUsd).toBeCloseTo(0.2);
    expect(opportunity.reportedRouteFeesUsd).toBe(0);
    expect(opportunity.expectedEdgeUsd).toBeCloseTo(1.8);
    expect(opportunity.conservativeEdgeUsd).toBeCloseTo(0.8);
    expect(opportunity.conservativeEdgePct).toBeCloseTo(0.8);

    const exactSell = reader.requests.at(-1)!;
    expect(exactSell).toEqual({
      fromToken: "ETH",
      toToken: "USDC",
      amount: 0.0495,
      chain: "arbitrum",
    });
  });

  test("does not promote a positive first-pass screen when conservative exact economics fail", async () => {
    const reader = twoChainReader({ conservativeSell: 99 });
    const result = await scanQuotes(config(), reader);

    expect(result.screened[0].screenEdgePct).toBeGreaterThan(0);
    expect(result.opportunities).toEqual([]);
  });

  test("surfaces partial market coverage instead of silently treating failed quotes as prices", async () => {
    const reader = new FakeQuoteReader((request) => {
      if (request.chain === "optimism") throw new Error("route unavailable");
      if (request.fromToken === "USDC") {
        return routeQuote(request, request.chain === "base" ? 0.05 : 0.048, 0.047);
      }
      return routeQuote(request, request.chain === "arbitrum" ? 101 : 97, 96);
    });

    const result = await scanQuotes(
      config({ chains: ["base", "arbitrum", "optimism"], minEdgePct: 100 }),
      reader,
    );

    expect(result.marketsAttempted).toBe(3);
    expect(result.marketsCovered).toBe(2);
    expect(result.errors).toEqual([
      expect.objectContaining({ asset: "ETH", chain: "optimism", leg: "buy" }),
    ]);
  });

  test("marks missing reported costs instead of pretending the estimate is complete", async () => {
    const reader = twoChainReader({ missingCost: true });
    const result = await scanQuotes(config({ minEdgePct: 0 }), reader);

    expect(result.opportunities).toEqual([]);
    expect(result.screened).not.toEqual([]);
  });

  test("normalizes duplicate assets/chains and rejects the quote token as an asset", async () => {
    const reader = twoChainReader();
    const result = await scanQuotes(
      config({ assets: [" eth ", "ETH"], chains: ["BASE", "base", "ARBITRUM"] }),
      reader,
    );
    expect(result.marketsAttempted).toBe(2);

    await expect(scanQuotes(config({ assets: ["USDC"] }), reader)).rejects.toThrow(
      "Assets must not include the quote token",
    );
    await expect(scanQuotes(config({ quoteToken: "DAI" }), reader)).rejects.toThrow(
      "requires USDC as the quote token",
    );
  });

  test("rejects a scan that can exceed its quote budget before making a request", async () => {
    const reader = twoChainReader();
    await expect(scanQuotes(config({ maxQuoteCalls: 4 }), reader)).rejects.toThrow(
      "can request up to 5 quotes",
    );
    expect(reader.requests).toHaveLength(0);
  });

  test("bounds simultaneous quote requests", async () => {
    let active = 0;
    let peak = 0;
    const reader: QuoteReader = {
      async getQuote(request) {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active -= 1;
        if (request.fromToken === "USDC") return routeQuote(request, 0.05, 0.049);
        return routeQuote(request, 100, 99.5);
      },
    };

    await scanQuotes(
      config({
        chains: ["ethereum", "arbitrum", "base", "optimism"],
        maxQuoteCalls: 20,
        maxConcurrentQuotes: 2,
        minEdgePct: 100,
      }),
      reader,
    );

    expect(peak).toBeLessThanOrEqual(2);
  });
});
