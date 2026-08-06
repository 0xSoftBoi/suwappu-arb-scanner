import type { PriceReader } from "./suwappu.js";

export interface PriceResult {
  token: string;
  chain: string;
  price: number;
}

export interface Opportunity {
  token: string;
  buyChain: string;
  sellChain: string;
  buyPrice: number;
  sellPrice: number;
  spreadPct: number;
  grossSpreadPerUnit: number;
}

export async function scanPair(
  token: string,
  chains: string[],
  prices: PriceReader
): Promise<PriceResult[]> {
  const settled = await Promise.all(
    chains.map(async (chain) => {
      try {
        return {
          token,
          chain,
          price: await prices.getPrice(token, chain),
        };
      } catch {
        return null;
      }
    })
  );

  return settled.filter((result): result is PriceResult => result !== null && result.price > 0);
}

export async function scanAll(
  tokens: string[],
  chains: string[],
  prices: PriceReader
): Promise<PriceResult[]> {
  const all: PriceResult[] = [];

  for (const token of tokens) {
    all.push(...(await scanPair(token, chains, prices)));
  }

  return all;
}

export function findOpportunities(
  results: PriceResult[],
  minSpreadPct: number
): Opportunity[] {
  const byToken = new Map<string, PriceResult[]>();

  for (const result of results) {
    const existing = byToken.get(result.token) ?? [];
    existing.push(result);
    byToken.set(result.token, existing);
  }

  const opportunities: Opportunity[] = [];

  for (const [token, prices] of byToken) {
    if (prices.length < 2) continue;

    for (let i = 0; i < prices.length; i++) {
      for (let j = i + 1; j < prices.length; j++) {
        const a = prices[i];
        const b = prices[j];
        const [buy, sell] = a.price < b.price ? [a, b] : [b, a];
        const grossSpreadPerUnit = sell.price - buy.price;
        const spreadPct = (grossSpreadPerUnit / buy.price) * 100;

        if (spreadPct >= minSpreadPct) {
          opportunities.push({
            token,
            buyChain: buy.chain,
            sellChain: sell.chain,
            buyPrice: buy.price,
            sellPrice: sell.price,
            spreadPct,
            grossSpreadPerUnit,
          });
        }
      }
    }
  }

  return opportunities.sort((a, b) => b.spreadPct - a.spreadPct);
}
