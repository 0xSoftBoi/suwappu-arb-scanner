import { createHmac } from "node:crypto";
import { afterEach, describe, expect, test } from "bun:test";
import { validateWebhookUrl, webhookReport } from "../src/reporter.js";
import type { ScanResult } from "../src/scanner.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  delete process.env.SUWAPPU_WEBHOOK_ALLOWED_HOSTS;
  delete process.env.SUWAPPU_WEBHOOK_SECRET;
  delete process.env.SUWAPPU_WEBHOOK_TIMEOUT_MS;
});

function result(): ScanResult {
  return {
    observedAt: "2026-08-07T20:00:00.000Z",
    quoteToken: "USDC",
    quoteAmount: 100,
    quoteRequests: 5,
    maxQuoteCalls: 10,
    maxConcurrentQuotes: 2,
    assetsCovered: 1,
    marketsAttempted: 2,
    marketsCovered: 2,
    screened: [],
    opportunities: [],
    errors: [],
    warnings: [],
  };
}

describe("webhook destination validation", () => {
  test("accepts a public HTTPS destination", () => {
    expect(() => validateWebhookUrl("https://alerts.example.com/suwappu")).not.toThrow();
  });

  test("rejects insecure, credentialed, and obvious private destinations", () => {
    const rejected = [
      "http://alerts.example.com/hook",
      "https://localhost/hook",
      "https://127.0.0.1/hook",
      "https://10.1.2.3/hook",
      "https://[::1]/hook",
      "https://[::ffff:127.0.0.1]/hook",
      "https://user:pass@alerts.example.com/hook",
    ];

    for (const value of rejected) {
      expect(() => validateWebhookUrl(value)).toThrow();
    }
  });

  test("enforces an exact operator webhook hostname allowlist when configured", () => {
    process.env.SUWAPPU_WEBHOOK_ALLOWED_HOSTS = "alerts.example.com, hooks.example.net";
    expect(() => validateWebhookUrl("https://alerts.example.com/suwappu")).not.toThrow();
    expect(() => validateWebhookUrl("https://evil.example.com/suwappu")).toThrow("not in");
  });

  test("signs webhook bodies when a secret is configured", async () => {
    const secret = "0123456789abcdef0123456789abcdef";
    process.env.SUWAPPU_WEBHOOK_SECRET = secret;
    let init: RequestInit | undefined;
    globalThis.fetch = (async (_input: RequestInfo | URL, requestInit?: RequestInit) => {
      init = requestInit;
      return new Response("ok", { status: 200 });
    }) as typeof fetch;

    await webhookReport(result(), "https://alerts.example.com/suwappu", {
      configFingerprint: "abc123",
      alertIds: [],
    });
    const headers = init?.headers as Record<string, string>;
    const timestamp = headers["X-Suwappu-Timestamp"];
    const body = String(init?.body);
    const expected = createHmac("sha256", secret)
      .update(`${timestamp}.${body}`)
      .digest("hex");
    expect(headers["X-Suwappu-Signature"]).toBe(`sha256=${expected}`);
    expect(JSON.parse(body).maxQuoteCalls).toBe(10);
    expect(JSON.parse(body).monitor.configFingerprint).toBe("abc123");
  });

  test("fails closed on an undersized signing secret", async () => {
    process.env.SUWAPPU_WEBHOOK_SECRET = "too-short";
    await expect(webhookReport(result(), "https://alerts.example.com/suwappu")).rejects.toThrow(
      "at least 16 characters",
    );
  });
});
