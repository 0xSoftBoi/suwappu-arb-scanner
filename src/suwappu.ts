export interface PriceReader {
  getPrice(token: string, chain: string): Promise<number>;
}

const DEFAULT_API_BASE_URL = "https://api.suwappu.bot";

export class SuwappuPriceReader implements PriceReader {
  private readonly baseUrl: string;

  constructor(
    private readonly apiKey: string,
    baseUrl = process.env.SUWAPPU_API_URL ?? DEFAULT_API_BASE_URL,
  ) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
  }

  async getPrice(token: string, chain: string): Promise<number> {
    const search = new URLSearchParams({ symbols: token, chain });
    const response = await fetch(
      `${this.baseUrl}/v1/agent/prices?${search.toString()}`,
      {
        headers: { Authorization: `Bearer ${this.apiKey}` },
      },
    );

    const text = await response.text();
    if (!response.ok) {
      throw new Error(
        `Suwappu price API error ${response.status}: ${text || response.statusText}`,
      );
    }

    const data = JSON.parse(text) as {
      prices?: Record<string, { usd?: string | number }>;
    };
    const info = data.prices?.[token] ?? data.prices?.[token.toUpperCase()];
    const price = Number(info?.usd);
    if (!Number.isFinite(price) || price <= 0) {
      throw new Error(`No valid USD price returned for ${token} on ${chain}`);
    }
    return price;
  }
}
