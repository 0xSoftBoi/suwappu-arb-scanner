import { describe, expect, test } from "bun:test";
import { validateWebhookUrl } from "../src/reporter.js";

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
});
