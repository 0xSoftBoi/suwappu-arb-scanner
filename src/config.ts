export interface ScannerConfig {
  apiKey: string;
}

export function loadConfig(): ScannerConfig {
  const apiKey = process.env.SUWAPPU_API_KEY;

  if (!apiKey || apiKey !== apiKey.trim()) {
    throw new Error(
      "Missing/invalid SUWAPPU_API_KEY env var. Get one at: POST https://api.suwappu.bot/v1/agent/register"
    );
  }

  return { apiKey };
}
