import type { SuwappuClient } from "@suwappu/sdk";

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
  estimatedProfit: number;
}

export async function scanPair(
  token: string,
  chains: string[],
  client: SuwappuClient
): Promise<PriceResult[]> {
  const results: PriceResult[] = [];

  const promises = chains.map(async (chain) => {
    try {
      const priceData = await client.getPrices(token, chain);
      return {
        token,
        chain,
        price: parseFloat(String(priceData.price ?? priceData.usd ?? 0)),
      };
    } catch {
      return null;
    }
  });

  const settled = await Promise.all(promises);
  for (const r of settled) {
    if (r && r.price > 0) results.push(r);
  }

  return results;
}

export async function scanAll(
  tokens: string[],
  chains: string[],
  client: SuwappuClient
): Promise<PriceResult[]> {
  const all: PriceResult[] = [];

  for (const token of tokens) {
    const prices = await scanPair(token, chains, client);
    all.push(...prices);
  }

  return all;
}

export function findOpportunities(
  results: PriceResult[],
  minProfit: number
): Opportunity[] {
  const byToken = new Map<string, PriceResult[]>();

  for (const r of results) {
    const existing = byToken.get(r.token) ?? [];
    existing.push(r);
    byToken.set(r.token, existing);
  }

  const opportunities: Opportunity[] = [];

  for (const [token, prices] of byToken) {
    if (prices.length < 2) continue;

    for (let i = 0; i < prices.length; i++) {
      for (let j = i + 1; j < prices.length; j++) {
        const a = prices[i];
        const b = prices[j];

        const [buy, sell] = a.price < b.price ? [a, b] : [b, a];
        const spreadPct = ((sell.price - buy.price) / buy.price) * 100;

        if (spreadPct >= minProfit) {
          opportunities.push({
            token,
            buyChain: buy.chain,
            sellChain: sell.chain,
            buyPrice: buy.price,
            sellPrice: sell.price,
            spreadPct,
            estimatedProfit: sell.price - buy.price,
          });
        }
      }
    }
  }

  return opportunities.sort((a, b) => b.spreadPct - a.spreadPct);
}
