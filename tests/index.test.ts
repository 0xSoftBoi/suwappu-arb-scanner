import { afterEach, describe, expect, test } from "bun:test";
import { QuoteRateLimiter } from "../src/rate-limit.js";
import { operationTimeoutMs, parseUsd, SuwappuQuoteReader } from "../src/suwappu.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  delete process.env.SUWAPPU_OPERATION_TIMEOUT_MS;
  delete process.env.SUWAPPU_API_EVENTS;
});

function quoteResponse(overrides: Record<string, unknown> = {}) {
  return {
    success: true,
    quote_id: "q_test",
    from_chain: "Base",
    to_chain: "Base",
    from_token: { symbol: "USDC", decimals: 6 },
    to_token: { symbol: "ETH", decimals: 18 },
    amount_in: "100",
    amount_out: "0.0305",
    amount_out_min: "0.0295",
    estimated_gas_usd: "$0.04",
    bridge_fee_usd: "$0.00",
    price_impact: "0.12%",
    route: "Li.Fi",
    expires_in_seconds: 60,
    ...overrides,
  };
}

describe("SuwappuQuoteReader", () => {
  test("uses the production quote contract and never adds wallet/execution fields", async () => {
    let requestUrl = "";
    let requestInit: RequestInit | undefined;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requestUrl = String(input);
      requestInit = init;
      return new Response(JSON.stringify(quoteResponse()), { status: 200 });
    }) as typeof fetch;

    const reader = new SuwappuQuoteReader("suwappu_sk_test", "https://api.test/", () => 1_000);
    const quote = await reader.getQuote({
      fromToken: "USDC",
      toToken: "ETH",
      amount: 100,
      chain: "base",
    });

    expect(requestUrl).toBe("https://api.test/v1/agent/quote");
    expect(requestInit?.method).toBe("POST");
    expect(requestInit?.headers).toEqual({
      Authorization: "Bearer suwappu_sk_test",
      "Content-Type": "application/json",
    });
    expect(JSON.parse(String(requestInit?.body))).toEqual({
      from_token: "USDC",
      to_token: "ETH",
      amount: "100",
      chain: "base",
    });
    expect(quote).toEqual({
      quoteId: "q_test",
      fromToken: "USDC",
      toToken: "ETH",
      chain: "base",
      amountIn: 100,
      amountOut: 0.0305,
      amountOutMin: 0.0295,
      estimatedGasUsd: 0.04,
      bridgeFeeUsd: 0,
      priceImpactPct: 0.12,
      route: "Li.Fi",
      expiresAtMs: 61_000,
    });
  });

  test("fails closed on HTTP errors and malformed minimum output", async () => {
    globalThis.fetch = (async () =>
      new Response("upstream unavailable", { status: 503 })) as unknown as typeof fetch;
    const reader = new SuwappuQuoteReader("test", "https://api.test");
    await expect(
      reader.getQuote({ fromToken: "USDC", toToken: "ETH", amount: 100, chain: "base" }),
    ).rejects.toThrow("Suwappu quote API error 503");

    globalThis.fetch = (async () =>
      new Response(JSON.stringify(quoteResponse({ amount_out_min: "0.0400" })), {
        status: 200,
      })) as unknown as typeof fetch;
    await expect(
      reader.getQuote({ fromToken: "USDC", toToken: "ETH", amount: 100, chain: "base" }),
    ).rejects.toThrow("amount_out_min exceeds amount_out");
  });

  test("does not include an upstream response body in HTTP errors", async () => {
    globalThis.fetch = (async () =>
      new Response("credential-looking-upstream-body", { status: 503 })) as unknown as typeof fetch;
    const reader = new SuwappuQuoteReader("test", "https://api.test");
    try {
      await reader.getQuote({ fromToken: "USDC", toToken: "ETH", amount: 100, chain: "base" });
      throw new Error("expected request to fail");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      expect(message).toBe("Suwappu quote API error 503");
      expect(message).not.toContain("credential-looking-upstream-body");
    }
  });

  test("waits out a 429 and repeats the same request, then gives up after three refusals", async () => {
    const bodies: string[] = [];
    let refusals = 1;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(String(init?.body));
      return bodies.length <= refusals
        ? new Response("{}", { status: 429, headers: { "Retry-After": "0" } })
        : new Response(JSON.stringify(quoteResponse()), { status: 200 });
    }) as typeof fetch;
    const request = { fromToken: "USDC", toToken: "ETH", amount: 100, chain: "base" };
    await new SuwappuQuoteReader("test", "https://api.test").getQuote(request);
    expect(bodies).toEqual([bodies[0], bodies[0]]);

    bodies.length = 0;
    refusals = 9;
    await expect(
      new SuwappuQuoteReader("test", "https://api.test").getQuote(request),
    ).rejects.toThrow("rate limited");
    expect(bodies).toHaveLength(3);
  });

  test("checks a Solana quote by mint address, not by its display name", async () => {
    const usdc = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
    const sol = "So11111111111111111111111111111111111111112";
    const reply = (mint: string) => {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify(quoteResponse({
          from_token: { symbol: "USD Coin", address: usdc, decimals: 6 },
          to_token: { symbol: "Solana", address: mint, decimals: 9 },
        })), { status: 200 })) as unknown as typeof fetch;
    };
    const reader = new SuwappuQuoteReader("test", "https://api.test");
    const request = { fromToken: "USDC", toToken: "SOL", amount: 100, chain: "solana" };
    reply(sol);
    expect((await reader.getQuote(request)).toToken).toBe("SOL");
    reply(usdc);
    await expect(reader.getQuote(request)).rejects.toThrow("did not match request");
  });

  test("never sends the API key in the clear", () => {
    expect(() => new SuwappuQuoteReader("test", "http://api.test")).toThrow("must use HTTPS");
    expect(() => new SuwappuQuoteReader("test", "http://127.0.0.1:3000")).not.toThrow();
  });

  test("a wall-clock step does not stall request pacing", async () => {
    const waits: number[] = [];
    const limiter = new QuoteRateLimiter(1, (waitMs) => waits.push(waitMs));
    const realNow = Date.now;
    try {
      await limiter.acquire();
      Date.now = () => realNow() - 3_600_000;
      void limiter.acquire();
      expect(waits[0]).toBeLessThanOrEqual(60_500);
    } finally {
      Date.now = realNow;
    }
  });

  test("validates the operator-configured quote deadline", () => {
    process.env.SUWAPPU_OPERATION_TIMEOUT_MS = "99";
    expect(() => operationTimeoutMs()).toThrow("between 100 and 30000");
    process.env.SUWAPPU_OPERATION_TIMEOUT_MS = "2500";
    expect(operationTimeoutMs()).toBe(2500);
  });

  test("parses dollar-formatted cost fields without turning unknown values into zero", () => {
    expect(parseUsd("$1,234.56")).toBe(1234.56);
    expect(parseUsd("0")).toBe(0);
    expect(parseUsd(undefined)).toBeNull();
    expect(parseUsd("unknown")).toBeNull();
  });
});
