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

function requireToken(value: unknown, field: string): string {
  if (typeof value === "object" && value !== null && "symbol" in value) {
    const symbol = (value as { symbol?: unknown }).symbol;
    if (typeof symbol === "string" && symbol.trim()) return symbol.trim().toUpperCase();
  }
  if (typeof value === "string" && value.trim()) return value.trim().toUpperCase();
  throw new Error(`Malformed Suwappu quote: missing ${field}`);
}

export class SuwappuQuoteReader implements QuoteReader {
  private readonly baseUrl: string;

  constructor(
    private readonly apiKey: string,
    baseUrl = process.env.SUWAPPU_API_URL ?? DEFAULT_API_BASE_URL,
    private readonly now: () => number = () => Date.now(),
    private readonly timeoutMs = operationTimeoutMs(),
  ) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    if (!Number.isFinite(timeoutMs) || timeoutMs < 100 || timeoutMs > 30_000) {
      throw new Error("Quote timeout must be between 100 and 30000 milliseconds");
    }
  }

  async getQuote(request: QuoteRequest): Promise<RouteQuote> {
    if (!Number.isFinite(request.amount) || request.amount <= 0 || request.amount > 1_000_000) {
      throw new Error("Quote amount must be > 0 and <= 1,000,000");
    }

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

    if (!response.ok) {
      emitApiEvent("http_error", startedAt, response.status);
      throw new Error(`Suwappu quote API error ${response.status}`);
    }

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
      const amountOut = requiredPositiveNumber(data.amount_out, "amount_out");
      const amountOutMin = requiredPositiveNumber(data.amount_out_min, "amount_out_min");
      if (amountOutMin > amountOut) {
        throw new Error("Malformed Suwappu quote: amount_out_min exceeds amount_out");
      }

      const expiresInSeconds = requiredPositiveNumber(
        data.expires_in_seconds,
        "expires_in_seconds",
      );
      const fromToken = requireToken(data.from_token, "from_token");
      const toToken = requireToken(data.to_token, "to_token");
      if (fromToken !== request.fromToken.trim().toUpperCase()) {
        throw new Error(`Malformed Suwappu quote: from_token ${fromToken} did not match request`);
      }
      if (toToken !== request.toToken.trim().toUpperCase()) {
        throw new Error(`Malformed Suwappu quote: to_token ${toToken} did not match request`);
      }
      const amountTolerance = Math.max(1e-9, Math.abs(request.amount) * 1e-9);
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
}
