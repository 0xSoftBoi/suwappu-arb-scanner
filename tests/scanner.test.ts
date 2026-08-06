import { describe, expect, test } from "bun:test";
import type { PriceReader } from "../src/suwappu.js";
import { findOpportunities, scanPair, type PriceResult } from "../src/scanner.js";

class FakePrices implements PriceReader {
  constructor(private readonly values: Record<string, number>) {}

  async getPrice(token: string, chain: string): Promise<number> {
    const value = this.values[`${token}:${chain}`];
    if (value === undefined) throw new Error("price unavailable");
    return value;
  }
}

describe("arb scanner", () => {
  test("scanPair keeps valid chain prices and skips unavailable chains", async () => {
    const prices = new FakePrices({
      "ETH:base": 3400,
      "ETH:arbitrum": 3417,
    });

    await expect(scanPair("ETH", ["base", "arbitrum", "missing"], prices)).resolves.toEqual([
      { token: "ETH", chain: "base", price: 3400 },
      { token: "ETH", chain: "arbitrum", price: 3417 },
    ]);
  });

  test("findOpportunities reports gross spread instead of claiming net profit", () => {
    const results: PriceResult[] = [
      { token: "ETH", chain: "base", price: 3400 },
      { token: "ETH", chain: "arbitrum", price: 3434 },
    ];

    expect(findOpportunities(results, 0.5)).toEqual([
      {
        token: "ETH",
        buyChain: "base",
        sellChain: "arbitrum",
        buyPrice: 3400,
        sellPrice: 3434,
        spreadPct: 1,
        grossSpreadPerUnit: 34,
      },
    ]);
  });

  test("findOpportunities applies the spread threshold and sorts descending", () => {
    const results: PriceResult[] = [
      { token: "ETH", chain: "base", price: 100 },
      { token: "ETH", chain: "arbitrum", price: 102 },
      { token: "USDC", chain: "base", price: 1 },
      { token: "USDC", chain: "optimism", price: 1.005 },
    ];

    const opportunities = findOpportunities(results, 0.4);
    expect(opportunities.map((item) => item.token)).toEqual(["ETH", "USDC"]);
    expect(opportunities[0].spreadPct).toBe(2);
    expect(opportunities[1].spreadPct).toBeCloseTo(0.5);
  });
});
