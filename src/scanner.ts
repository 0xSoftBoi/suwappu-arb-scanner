import type { QuoteReader, RouteQuote } from "./suwappu.js";

export interface ScannerConfig {
  assets: string[];
  chains: string[];
  quoteToken: string;
  quoteAmount: number;
  minEdgePct: number;
  maxCandidates: number;
  maxQuoteCalls: number;
  maxConcurrentQuotes: number;
}

export interface ScanError {
  asset: string;
  chain: string;
  leg: "buy" | "sell_probe" | "qualify_sell";
  message: string;
}

/** A caveat about the evidence. Unlike an error, it does not mean coverage was lost. */
export interface ScanWarning {
  asset: string;
  chain: string;
  code: "output_rounding" | "gas_estimate_missing";
  message: string;
}

export interface ScreenCandidate {
  asset: string;
  buyChain: string;
  sellChain: string;
  screenEdgePct: number;
}

export interface QualifiedOpportunity {
  asset: string;
  quoteToken: string;
  buyChain: string;
  sellChain: string;
  inputAmount: number;
  buyExpectedAsset: number;
  buyMinimumAsset: number;
  sellExpectedQuote: number;
  sellMinimumQuote: number;
  estimatedGasUsd: number;
  reportedRouteFeesUsd: number;
  gasEstimateComplete: boolean;
  routeFeeEstimateComplete: boolean;
  expectedEdgeUsd: number;
  expectedEdgePct: number;
  conservativeEdgeUsd: number;
  conservativeEdgePct: number;
  expiresAtMs: number;
}

export interface ScanResult {
  observedAt: string;
  quoteToken: string;
  quoteAmount: number;
  quoteRequests: number;
  maxQuoteCalls: number;
  maxConcurrentQuotes: number;
  assetsCovered: number;
  marketsAttempted: number;
  marketsCovered: number;
  screened: ScreenCandidate[];
  opportunities: QualifiedOpportunity[];
  errors: ScanError[];
  warnings: ScanWarning[];
}

const MIN_QUOTE_TTL_MS = 5_000;
// The API prints output amounts with 6 decimals, whatever the token's own.
const OUTPUT_ROUNDING_ERROR = 0.5e-6;
const ROUNDING_WARNING_FLOOR_PCT = 0.01;

interface ChainQuotes {
  chain: string;
  buy: RouteQuote;
  sellProbe: RouteQuote;
}

interface InternalScreen extends ScreenCandidate {
  buy: RouteQuote;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** How far 6-decimal rounding alone can move this amount, in percent. */
function roundingErrorPct(amount: number): number {
  return (OUTPUT_ROUNDING_ERROR / amount) * 100;
}

function median(values: number[]): number {
  if (values.length === 0) throw new Error("Cannot calculate median of an empty list");
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle];
  return (sorted[middle - 1] + sorted[middle]) / 2;
}

async function mapWithConcurrency<T, R>(
  values: T[],
  concurrency: number,
  work: (value: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (nextIndex < values.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await work(values[index]);
    }
  }

  const workerCount = Math.min(concurrency, values.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

/** Worst case for one scan: a buy and a sell probe per market, then K exact quotes. */
export function maximumQuoteCalls(
  config: Pick<ScannerConfig, "assets" | "chains" | "maxCandidates">,
): number {
  return config.assets.length * config.chains.length * 2 + config.maxCandidates;
}

function normalizeConfig(config: ScannerConfig): ScannerConfig {
  const assets = [...new Set(config.assets.map((value) => value.trim().toUpperCase()).filter(Boolean))];
  const chains = [...new Set(config.chains.map((value) => value.trim().toLowerCase()).filter(Boolean))];
  const quoteToken = config.quoteToken.trim().toUpperCase();

  if (assets.length === 0) throw new Error("At least one asset is required");
  if (chains.length < 2) throw new Error("At least two chains are required");
  if (!quoteToken) throw new Error("A quote token is required");
  if (quoteToken !== "USDC") {
    throw new Error(
      "This scanner currently requires USDC as the quote token so USD gas estimates stay in one accounting unit",
    );
  }
  if (assets.includes(quoteToken)) {
    throw new Error("Assets must not include the quote token");
  }
  if (!Number.isFinite(config.quoteAmount) || config.quoteAmount <= 0 || config.quoteAmount > 1_000_000) {
    throw new Error("Quote amount must be > 0 and <= 1,000,000");
  }
  if (!Number.isFinite(config.minEdgePct) || config.minEdgePct < 0) {
    throw new Error("Minimum edge must be a non-negative percentage");
  }
  if (!Number.isInteger(config.maxCandidates) || config.maxCandidates < 1 || config.maxCandidates > 20) {
    throw new Error("maxCandidates must be an integer from 1 to 20");
  }

  if (!Number.isInteger(config.maxQuoteCalls) || config.maxQuoteCalls < 1 || config.maxQuoteCalls > 10_000) {
    throw new Error("maxQuoteCalls must be an integer from 1 to 10000");
  }
  if (
    !Number.isInteger(config.maxConcurrentQuotes)
    || config.maxConcurrentQuotes < 1
    || config.maxConcurrentQuotes > 32
  ) {
    throw new Error("maxConcurrentQuotes must be an integer from 1 to 32");
  }
  const predictedMaximum = maximumQuoteCalls({ ...config, assets, chains });
  if (predictedMaximum > config.maxQuoteCalls) {
    throw new Error(
      `Configured scan can request up to ${predictedMaximum} quotes, exceeding maxQuoteCalls=${config.maxQuoteCalls}`,
    );
  }

  return { ...config, assets, chains, quoteToken };
}

async function scanAsset(
  asset: string,
  config: ScannerConfig,
  reader: QuoteReader,
  errors: ScanError[],
  warnings: ScanWarning[],
): Promise<{ screens: InternalScreen[]; quoteRequests: number; covered: number }> {
  let quoteRequests = 0;

  const buyResults = await mapWithConcurrency(
    config.chains,
    config.maxConcurrentQuotes,
    async (chain) => {
      quoteRequests += 1;
      try {
        const buy = await reader.getQuote({
          fromToken: config.quoteToken,
          toToken: asset,
          amount: config.quoteAmount,
          chain,
        });
        return { chain, buy };
      } catch (error) {
        errors.push({ asset, chain, leg: "buy", message: errorMessage(error) });
        return null;
      }
    },
  );

  const buys = buyResults.filter(
    (value): value is { chain: string; buy: RouteQuote } => value !== null,
  );
  if (buys.length < 2) return { screens: [], quoteRequests, covered: 0 };

  const coarsest = buys.reduce((a, b) => (b.buy.amountOutMin < a.buy.amountOutMin ? b : a));
  const roundingPct = roundingErrorPct(coarsest.buy.amountOutMin);
  if (roundingPct >= Math.max(config.minEdgePct / 10, ROUNDING_WARNING_FLOOR_PCT)) {
    warnings.push({
      asset,
      chain: coarsest.chain,
      code: "output_rounding",
      message: `6-decimal rounding can move this quote by up to ${roundingPct.toFixed(3)}%; use a larger notional`,
    });
  }

  // Use one common, notional-sized asset amount for the cheap first-pass sell
  // matrix. Exact qualification below re-quotes the winning sell leg with the
  // first leg's conservative amount, so this approximation never becomes an
  // execution/profit claim.
  const probeAssetAmount = median(buys.map(({ buy }) => buy.amountOut));

  const sellResults = await mapWithConcurrency(
    buys,
    config.maxConcurrentQuotes,
    async ({ chain, buy }) => {
      quoteRequests += 1;
      try {
        const sellProbe = await reader.getQuote({
          fromToken: asset,
          toToken: config.quoteToken,
          amount: probeAssetAmount,
          chain,
        });
        return { chain, buy, sellProbe } satisfies ChainQuotes;
      } catch (error) {
        errors.push({ asset, chain, leg: "sell_probe", message: errorMessage(error) });
        return null;
      }
    },
  );

  const markets = sellResults.filter((value): value is ChainQuotes => value !== null);
  const screens: InternalScreen[] = [];

  for (const buyMarket of markets) {
    const effectiveBuy = config.quoteAmount / buyMarket.buy.amountOut;
    for (const sellMarket of markets) {
      if (sellMarket.chain === buyMarket.chain) continue;
      const effectiveSell = sellMarket.sellProbe.amountOut / sellMarket.sellProbe.amountIn;
      const screenEdgePct = ((effectiveSell - effectiveBuy) / effectiveBuy) * 100;
      if (screenEdgePct <= 0) continue;
      screens.push({
        asset,
        buyChain: buyMarket.chain,
        sellChain: sellMarket.chain,
        screenEdgePct,
        buy: buyMarket.buy,
      });
    }
  }

  screens.sort((a, b) => b.screenEdgePct - a.screenEdgePct);
  return { screens, quoteRequests, covered: markets.length };
}

async function qualify(
  screen: InternalScreen,
  config: ScannerConfig,
  reader: QuoteReader,
): Promise<QualifiedOpportunity> {
  // Feed the first leg's minimum output into the second quote. This is still a
  // pre-positioned-inventory screen: it does not pretend the asset magically
  // moves from buyChain to sellChain.
  const sell = await reader.getQuote({
    fromToken: screen.asset,
    toToken: config.quoteToken,
    amount: screen.buy.amountOutMin,
    chain: screen.sellChain,
  });

  // Li.Fi's routed amount_out already reflects route/platform fees. Do not
  // subtract feeCosts a second time. Gas is reported separately from token
  // output, so it is the explicit USD cost deducted here.
  const estimatedGasUsd = (screen.buy.estimatedGasUsd ?? 0) + (sell.estimatedGasUsd ?? 0);
  const reportedRouteFeesUsd = (screen.buy.bridgeFeeUsd ?? 0) + (sell.bridgeFeeUsd ?? 0);
  const expectedEdgeUsd = sell.amountOut - config.quoteAmount - estimatedGasUsd;
  const conservativeEdgeUsd = sell.amountOutMin - config.quoteAmount - estimatedGasUsd;

  return {
    asset: screen.asset,
    quoteToken: config.quoteToken,
    buyChain: screen.buyChain,
    sellChain: screen.sellChain,
    inputAmount: config.quoteAmount,
    buyExpectedAsset: screen.buy.amountOut,
    buyMinimumAsset: screen.buy.amountOutMin,
    sellExpectedQuote: sell.amountOut,
    sellMinimumQuote: sell.amountOutMin,
    estimatedGasUsd,
    reportedRouteFeesUsd,
    gasEstimateComplete: screen.buy.estimatedGasUsd !== null && sell.estimatedGasUsd !== null,
    routeFeeEstimateComplete: screen.buy.bridgeFeeUsd !== null && sell.bridgeFeeUsd !== null,
    expectedEdgeUsd,
    expectedEdgePct: (expectedEdgeUsd / config.quoteAmount) * 100,
    conservativeEdgeUsd,
    conservativeEdgePct: (conservativeEdgeUsd / config.quoteAmount) * 100,
    expiresAtMs: Math.min(screen.buy.expiresAtMs, sell.expiresAtMs),
  };
}

function requireLiveQuote(expiresAtMs: number): void {
  if (expiresAtMs <= Date.now() + MIN_QUOTE_TTL_MS) {
    throw new Error("quote expired before it could be qualified; scan fewer markets per minute");
  }
}

export async function scanQuotes(
  input: ScannerConfig,
  reader: QuoteReader,
): Promise<ScanResult> {
  const config = normalizeConfig(input);
  const errors: ScanError[] = [];
  const warnings: ScanWarning[] = [];
  const allScreens: InternalScreen[] = [];
  let quoteRequests = 0;
  let marketsCovered = 0;
  let assetsCovered = 0;

  // Run assets sequentially to keep each burst bounded by the chain count.
  for (const asset of config.assets) {
    const result = await scanAsset(asset, config, reader, errors, warnings);
    allScreens.push(...result.screens);
    quoteRequests += result.quoteRequests;
    marketsCovered += result.covered;
    if (result.covered >= 2) assetsCovered += 1;
  }

  allScreens.sort((a, b) => b.screenEdgePct - a.screenEdgePct);
  const opportunities: QualifiedOpportunity[] = [];

  for (const screen of allScreens.slice(0, config.maxCandidates)) {
    try {
      // A rate-limited scan can outlive its first-pass quotes. That is missing
      // evidence, not proof that the candidate disappeared.
      requireLiveQuote(screen.buy.expiresAtMs);
      quoteRequests += 1;
      const opportunity = await qualify(screen, config, reader);
      const roundingPct = roundingErrorPct(opportunity.buyMinimumAsset)
        + roundingErrorPct(opportunity.sellMinimumQuote);
      // Require the edge to survive the API's own rounding before promoting it.
      if (opportunity.conservativeEdgePct - roundingPct < config.minEdgePct) continue;
      requireLiveQuote(opportunity.expiresAtMs);
      if (!opportunity.gasEstimateComplete) {
        warnings.push({
          asset: screen.asset,
          chain: `${screen.buyChain}->${screen.sellChain}`,
          code: "gas_estimate_missing",
          message: "cleared the threshold before gas, but a leg has no gas estimate; not promoted",
        });
        continue;
      }
      opportunities.push(opportunity);
    } catch (error) {
      errors.push({
        asset: screen.asset,
        chain: screen.sellChain,
        leg: "qualify_sell",
        message: errorMessage(error),
      });
    }
  }

  opportunities.sort((a, b) => b.conservativeEdgePct - a.conservativeEdgePct);

  if (quoteRequests > config.maxQuoteCalls) {
    throw new Error(`Internal quote budget exceeded: ${quoteRequests} > ${config.maxQuoteCalls}`);
  }

  return {
    observedAt: new Date().toISOString(),
    quoteToken: config.quoteToken,
    quoteAmount: config.quoteAmount,
    quoteRequests,
    maxQuoteCalls: config.maxQuoteCalls,
    maxConcurrentQuotes: config.maxConcurrentQuotes,
    assetsCovered,
    marketsAttempted: config.assets.length * config.chains.length,
    marketsCovered,
    screened: allScreens.slice(0, config.maxCandidates).map(({ buy: _buy, ...screen }) => screen),
    opportunities,
    errors,
    warnings,
  };
}
