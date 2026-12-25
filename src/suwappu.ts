import { MAX_RETRY_AFTER_MS, QuoteRateLimiter, retryAfterMs } from "./rate-limit.js";
import { SOLANA_MINTS } from "./tokens.js";

export interface QuoteRequest {
  fromToken: string;
  toToken: string;
  amount: number;
  chain: string;
}

export interface RouteQuote {
  quoteId: string;
  fromToken: string;
  toToken: string;
  chain: string;
  amountIn: number;
  amountOut: number;
  amountOutMin: number;
  estimatedGasUsd: number | null;
  bridgeFeeUsd: number | null;
  priceImpactPct: number | null;
  route: string | null;
  expiresAtMs: number;
}

export interface QuoteReader {
  getQuote(request: QuoteRequest): Promise<RouteQuote>;
}

const DEFAULT_API_BASE_URL = "https://api.suwappu.bot";
const DEFAULT_OPERATION_TIMEOUT_MS = 25_000;
const MAX_RATE_LIMIT_REFUSALS = 3;

export function operationTimeoutMs(): number {
  const value = Number(process.env.SUWAPPU_OPERATION_TIMEOUT_MS ?? DEFAULT_OPERATION_TIMEOUT_MS);
  if (!Number.isFinite(value) || value < 100 || value > 30_000) {
    throw new Error("SUWAPPU_OPERATION_TIMEOUT_MS must be between 100 and 30000 milliseconds");
  }
  return value;
}

function emitApiEvent(
  outcome: "success" | "http_error" | "protocol_error" | "timeout" | "network_error",
  startedAt: number,
  status?: number,
): void {
  if (!/^(1|true)$/i.test(process.env.SUWAPPU_API_EVENTS ?? "")) return;
  const event: Record<string, string | number> = {
    operation: "quote",
    outcome,
    duration_ms: Math.round((performance.now() - startedAt) * 10) / 10,
  };
  if (status !== undefined) event.status = status;
  // Never emit API keys, tokens/chains/notional, quote IDs, bodies, or errors.
  console.error(`suwappu_api_event ${JSON.stringify(event)}`);
}

function requiredPositiveNumber(value: unknown, field: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Malformed Suwappu quote: ${field} must be a positive number`);
  }
  return parsed;
}

/** The API prints output amounts with 6 decimals, so tiny ones arrive as zero. */
function outputAmount(value: unknown, field: string): number {
  if (value !== undefined && value !== null && value !== "" && Number(value) === 0) {
    throw new Error(`Suwappu quote ${field} rounds to zero at 6 decimals; use a larger notional`);
  }
  return requiredPositiveNumber(value, field);
}

export function parseUsd(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const parsed = Number(String(value).replace(/[$,]/g, "").trim());
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return parsed;
}

function parsePercent(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const parsed = Number(String(value).replace(/%/g, "").trim());
  return Number.isFinite(parsed) ? parsed : null;
}

function isSolana(chain: string): boolean {
  return ["solana", "sol"].includes(chain.trim().toLowerCase());
}

/** The mint a Solana quote must carry; undefined on EVM chains. */
function expectedMint(symbol: string, chain: string): string | undefined {
  if (!isSolana(chain)) return undefined;
  const mint = SOLANA_MINTS[symbol];
  if (!mint) {
    throw new Error(
      `${symbol} cannot be verified on Solana; supported: ${Object.keys(SOLANA_MINTS).join(", ")}`,
    );
  }
  return mint;
}

function requireRequestedToken(
  value: unknown,
  field: string,
  symbol: string,
  mint: string | undefined,
): void {
  const token = (typeof value === "object" && value !== null ? value : { symbol: value }) as {
    symbol?: unknown;
    address?: unknown;
  };
  const [actual, expected] = mint === undefined
    ? [typeof token.symbol === "string" ? token.symbol.trim().toUpperCase() : "", symbol]
    : [typeof token.address === "string" ? token.address : "", mint];
  if (!actual) throw new Error(`Malformed Suwappu quote: missing ${field}`);
  if (actual !== expected) {
    throw new Error(`Malformed Suwappu quote: ${field} ${actual} did not match request`);
  }
}

/** The API floors the input to whole token units, so allow one unit of drift. */
function inputTolerance(amount: number, token: unknown): number {
  const decimals = (token as { decimals?: unknown } | null | undefined)?.decimals;
  const unit = Number.isInteger(decimals) && (decimals as number) >= 0 ? 10 ** -(decimals as number) : 0;
  return Math.max(1e-9, amount * 1e-9, Math.min(unit * 1.01, amount * 1e-3));
}

/** Every quote carries the API key, so it never travels in the clear. */
function requirePrivateTransport(baseUrl: string): void {
  const { protocol, hostname } = new URL(baseUrl);
  if (protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(hostname)) {
    throw new Error("SUWAPPU_API_URL must use HTTPS (HTTP is allowed only for localhost)");
  }
}

export class SuwappuQuoteReader implements QuoteReader {
  private readonly baseUrl: string;

  constructor(
    private readonly apiKey: string,
    baseUrl = process.env.SUWAPPU_API_URL ?? DEFAULT_API_BASE_URL,
    private readonly now: () => number = () => Date.now(),
    private readonly timeoutMs = operationTimeoutMs(),
    private readonly limiter = new QuoteRateLimiter(),
  ) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    requirePrivateTransport(this.baseUrl);
    if (!Number.isFinite(timeoutMs) || timeoutMs < 100 || timeoutMs > 30_000) {
      throw new Error("Quote timeout must be between 100 and 30000 milliseconds");
    }
  }

  async getQuote(request: QuoteRequest): Promise<RouteQuote> {
    if (!Number.isFinite(request.amount) || request.amount <= 0 || request.amount > 1_000_000) {
      throw new Error("Quote amount must be > 0 and <= 1,000,000");
    }
    const fromToken = request.fromToken.trim().toUpperCase();
    const toToken = request.toToken.trim().toUpperCase();
    const fromMint = expectedMint(fromToken, request.chain);
    const toMint = expectedMint(toToken, request.chain);

    // A 429 is refused before any quote work is done, so waiting it out and
    // asking again does not spend more than the one budgeted quote.
    let refusals = 0;
    let attempt = await this.post(request);
    while (attempt.response.status === 429) {
      refusals += 1;
      const waitMs = retryAfterMs(attempt.response.headers.get("Retry-After"), Date.now());
      this.limiter.pauseFor(waitMs);
      if (refusals >= MAX_RATE_LIMIT_REFUSALS || waitMs > MAX_RETRY_AFTER_MS) {
        throw new Error(
          `Suwappu quote API error 429 (rate limited; retry after ${Math.ceil(waitMs / 1_000)}s)`,
        );
      }
      attempt = await this.post(request);
    }
    const { response, text, startedAt } = attempt;

    let data: Record<string, unknown>;
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      emitApiEvent("protocol_error", startedAt, response.status);
      throw new Error("Malformed Suwappu quote: response was not JSON");
    }

    try {
      if (data.success !== true || typeof data.quote_id !== "string" || !data.quote_id) {
        throw new Error("Malformed Suwappu quote: missing success/quote_id");
      }

      const amountIn = requiredPositiveNumber(data.amount_in, "amount_in");
      const amountOut = outputAmount(data.amount_out, "amount_out");
      const amountOutMin = outputAmount(data.amount_out_min, "amount_out_min");
      if (amountOutMin > amountOut) {
        throw new Error("Malformed Suwappu quote: amount_out_min exceeds amount_out");
      }

      const expiresInSeconds = requiredPositiveNumber(
        data.expires_in_seconds,
        "expires_in_seconds",
      );
      requireRequestedToken(data.from_token, "from_token", fromToken, fromMint);
      requireRequestedToken(data.to_token, "to_token", toToken, toMint);
      const amountTolerance = inputTolerance(request.amount, data.from_token);
      if (Math.abs(amountIn - request.amount) > amountTolerance) {
        throw new Error("Malformed Suwappu quote: amount_in did not match request");
      }

      const quote = {
        quoteId: data.quote_id,
        fromToken,
        toToken,
        chain: request.chain,
        amountIn,
        amountOut,
        amountOutMin,
        estimatedGasUsd: parseUsd(data.estimated_gas_usd),
        bridgeFeeUsd: parseUsd(data.bridge_fee_usd),
        priceImpactPct: parsePercent(data.price_impact),
        route: typeof data.route === "string" && data.route ? data.route : null,
        expiresAtMs: this.now() + expiresInSeconds * 1_000,
      } satisfies RouteQuote;
      emitApiEvent("success", startedAt, response.status);
      return quote;
    } catch (error) {
      emitApiEvent("protocol_error", startedAt, response.status);
      throw error;
    }
  }

  private async post(
    request: QuoteRequest,
  ): Promise<{ response: Response; text: string; startedAt: number }> {
    await this.limiter.acquire();
    const startedAt = performance.now();
    let response: Response;
    let text: string;
    try {
      response = await fetch(`${this.baseUrl}/v1/agent/quote`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(this.timeoutMs),
        body: JSON.stringify({
          from_token: request.fromToken,
          to_token: request.toToken,
          amount: String(request.amount),
          chain: request.chain,
        }),
      });
      text = await response.text();
    } catch (error) {
      const timeout = error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name);
      emitApiEvent(timeout ? "timeout" : "network_error", startedAt);
      throw new Error(`Suwappu quote ${timeout ? "timed out" : "transport failed"}`);
    }

    this.limiter.observe(response.headers);
    if (!response.ok) {
      emitApiEvent("http_error", startedAt, response.status);
      if (response.status !== 429) throw new Error(`Suwappu quote API error ${response.status}`);
    }
    return { response, text, startedAt };
  }
}
