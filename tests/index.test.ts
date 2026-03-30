import { describe, it, expect } from "bun:test";

interface Opportunity {
  token: string;
  buyChain: string;
  sellChain: string;
  buyPrice: number;
  sellPrice: number;
  spreadPct: number;
}

function calculateSpread(buyPrice: number, sellPrice: number): number {
  return ((sellPrice - buyPrice) / buyPrice) * 100;
}

function findOpportunities(
  prices: Array<{ chain: string; price: number }>,
  minSpread: number
): Opportunity[] {
  const opps: Opportunity[] = [];
  for (let i = 0; i < prices.length; i++) {
    for (let j = 0; j < prices.length; j++) {
      if (i === j) continue;
      const spread = calculateSpread(prices[i].price, prices[j].price);
      if (spread >= minSpread) {
        opps.push({
          token: "ETH",
          buyChain: prices[i].chain,
          sellChain: prices[j].chain,
          buyPrice: prices[i].price,
          sellPrice: prices[j].price,
          spreadPct: spread,
        });
      }
    }
  }
  return opps;
}

describe("spread calculation", () => {
  it("should calculate positive spread", () => {
    expect(calculateSpread(2000, 2010)).toBeCloseTo(0.5, 1);
  });

  it("should calculate negative spread", () => {
    expect(calculateSpread(2010, 2000)).toBeLessThan(0);
  });

  it("should be zero for same price", () => {
    expect(calculateSpread(2000, 2000)).toBe(0);
  });
});

describe("opportunity detection", () => {
  const prices = [
    { chain: "ethereum", price: 2000 },
    { chain: "base", price: 2015 },
    { chain: "arbitrum", price: 1995 },
  ];

  it("should find opportunities above threshold", () => {
    const opps = findOpportunities(prices, 0.5);
    expect(opps.length).toBeGreaterThan(0);
  });

  it("should not find opportunities below threshold", () => {
    const opps = findOpportunities(prices, 5.0);
    expect(opps.length).toBe(0);
  });

  it("should not compare chain to itself", () => {
    const opps = findOpportunities(prices, 0);
    const selfCompare = opps.find(o => o.buyChain === o.sellChain);
    expect(selfCompare).toBeUndefined();
  });

  it("should identify buy chain as cheaper", () => {
    const opps = findOpportunities(prices, 0.5);
    for (const o of opps) {
      expect(o.sellPrice).toBeGreaterThan(o.buyPrice);
    }
  });
});
