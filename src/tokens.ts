// Defaults deliberately use a pair available on all four chains. Polygon is
// easy to add with WETH instead of ETH (`--assets WETH --chains ...polygon`).
export const DEFAULT_ASSETS = ["ETH"];

export const DEFAULT_QUOTE_TOKEN = "USDC";

export const DEFAULT_CHAINS = [
  "ethereum",
  "arbitrum",
  "base",
  "optimism",
];
