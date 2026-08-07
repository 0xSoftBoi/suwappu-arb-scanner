import { createHash } from "crypto";
import { homedir } from "os";
import { join } from "path";
import type { QualifiedOpportunity, ScanResult, ScannerConfig } from "./scanner.js";
import { readJsonFile, withExclusiveFileLock, writeJsonAtomic } from "./storage.js";

interface CandidateState {
  key: string;
  configFingerprint: string;
  asset: string;
  buyChain: string;
  sellChain: string;
  active: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
  conservativeEdgePct: number;
  expiresAt: string;
  lastDeliveredAt?: string;
  becameInactiveAt?: string;
}

export interface ScanHistoryEntry {
  observedAt: string;
  configFingerprint: string;
  quoteAmount: number;
  quoteRequests: number;
  maxQuoteCalls: number;
  maxConcurrentQuotes: number;
  assetsCovered: number;
  marketsAttempted: number;
  marketsCovered: number;
  opportunityCount: number;
  errorCount: number;
  degraded: boolean;
  opportunityKeys: string[];
}

interface MonitorState {
  schemaVersion: 1;
  candidates: Record<string, CandidateState>;
  history: ScanHistoryEntry[];
}

export interface MonitorUpdate {
  configFingerprint: string;
  deliveryOpportunities: QualifiedOpportunity[];
  deliveryKeys: string[];
  deliveryIds: string[];
  entered: number;
  becameInactive: number;
  active: number;
}

function stateDir(): string {
  return process.env.SUWAPPU_ARB_STATE_DIR ?? join(homedir(), ".suwappu-arb-scanner");
}

function stateFile(): string {
  return join(stateDir(), "monitor-state.json");
}

export function withMonitorLock<T>(work: () => Promise<T>): Promise<T> {
  return withExclusiveFileLock(join(stateDir(), "monitor.lock"), work);
}

function historyLimit(): number {
  const raw = process.env.SUWAPPU_ARB_HISTORY_LIMIT ?? "5000";
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 100_000) {
    throw new Error("SUWAPPU_ARB_HISTORY_LIMIT must be an integer between 1 and 100000");
  }
  return value;
}

function isCandidateState(value: unknown): value is CandidateState {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<CandidateState>;
  return typeof item.key === "string"
    && typeof item.configFingerprint === "string"
    && typeof item.asset === "string"
    && typeof item.buyChain === "string"
    && typeof item.sellChain === "string"
    && typeof item.active === "boolean"
    && typeof item.firstSeenAt === "string"
    && typeof item.lastSeenAt === "string"
    && Number.isFinite(item.conservativeEdgePct)
    && typeof item.expiresAt === "string"
    && (item.lastDeliveredAt === undefined || typeof item.lastDeliveredAt === "string")
    && (item.becameInactiveAt === undefined || typeof item.becameInactiveAt === "string");
}

function isHistoryEntry(value: unknown): value is ScanHistoryEntry {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<ScanHistoryEntry>;
  return typeof item.observedAt === "string"
    && typeof item.configFingerprint === "string"
    && Number.isFinite(item.quoteAmount)
    && Number.isFinite(item.quoteRequests)
    && Number.isFinite(item.maxQuoteCalls)
    && Number.isFinite(item.maxConcurrentQuotes)
    && Number.isFinite(item.assetsCovered)
    && Number.isFinite(item.marketsAttempted)
    && Number.isFinite(item.marketsCovered)
    && Number.isFinite(item.opportunityCount)
    && Number.isFinite(item.errorCount)
    && typeof item.degraded === "boolean"
    && Array.isArray(item.opportunityKeys)
    && item.opportunityKeys.every((key) => typeof key === "string");
}

function isMonitorState(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const state = value as Partial<MonitorState>;
  return state.schemaVersion === 1
    && !!state.candidates
    && typeof state.candidates === "object"
    && !Array.isArray(state.candidates)
    && Object.values(state.candidates).every(isCandidateState)
    && Array.isArray(state.history)
    && state.history.every(isHistoryEntry);
}

function loadState(): MonitorState {
  return readJsonFile<MonitorState>(
    stateFile(),
    () => ({ schemaVersion: 1, candidates: {}, history: [] }),
    isMonitorState,
  );
}

function saveState(state: MonitorState): void {
  writeJsonAtomic(stateFile(), state);
}

export function scannerFingerprint(config: ScannerConfig): string {
  const canonical = JSON.stringify({
    assets: [...new Set(config.assets.map((v) => v.trim().toUpperCase()))].sort(),
    chains: [...new Set(config.chains.map((v) => v.trim().toLowerCase()))].sort(),
    quoteToken: config.quoteToken.trim().toUpperCase(),
    quoteAmount: config.quoteAmount,
    minEdgePct: config.minEdgePct,
    maxCandidates: config.maxCandidates,
    maxQuoteCalls: config.maxQuoteCalls,
    maxConcurrentQuotes: config.maxConcurrentQuotes,
  });
  return createHash("sha256").update(canonical).digest("hex").slice(0, 16);
}

function candidateKey(fingerprint: string, opportunity: QualifiedOpportunity): string {
  return [
    fingerprint,
    opportunity.asset.toUpperCase(),
    opportunity.buyChain.toLowerCase(),
    opportunity.sellChain.toLowerCase(),
  ].join(":");
}

export function updateMonitorState(
  result: ScanResult,
  config: ScannerConfig,
  alertCooldownSeconds: number,
  now = Date.now(),
): MonitorUpdate {
  if (!Number.isFinite(alertCooldownSeconds) || alertCooldownSeconds < 0 || alertCooldownSeconds > 86_400) {
    throw new Error("Alert cooldown must be between 0 and 86400 seconds");
  }
  const state = loadState();
  const fingerprint = scannerFingerprint(config);
  const observedAt = result.observedAt;
  const seen = new Set<string>();
  const deliveryOpportunities: QualifiedOpportunity[] = [];
  const deliveryKeys: string[] = [];
  const deliveryIds: string[] = [];
  let entered = 0;

  for (const opportunity of result.opportunities) {
    const key = candidateKey(fingerprint, opportunity);
    seen.add(key);
    const existing = state.candidates[key];
    const isEntry = !existing?.active;
    if (isEntry) entered += 1;

    const lastDeliveryMs = existing?.lastDeliveredAt
      ? Date.parse(existing.lastDeliveredAt)
      : Number.NaN;
    const cooldownElapsed = alertCooldownSeconds > 0
      && Number.isFinite(lastDeliveryMs)
      && now - lastDeliveryMs >= alertCooldownSeconds * 1_000;
    if (isEntry || !Number.isFinite(lastDeliveryMs) || cooldownElapsed) {
      const deliveryEpoch = isEntry
        ? observedAt
        : !Number.isFinite(lastDeliveryMs)
          ? existing?.firstSeenAt ?? observedAt
          : existing!.lastDeliveredAt!;
      deliveryOpportunities.push(opportunity);
      deliveryKeys.push(key);
      deliveryIds.push(
        `arb_${createHash("sha256").update(`${key}|${deliveryEpoch}`).digest("hex").slice(0, 24)}`,
      );
    }

    state.candidates[key] = {
      key,
      configFingerprint: fingerprint,
      asset: opportunity.asset,
      buyChain: opportunity.buyChain,
      sellChain: opportunity.sellChain,
      active: true,
      firstSeenAt: isEntry ? observedAt : existing.firstSeenAt,
      lastSeenAt: observedAt,
      conservativeEdgePct: opportunity.conservativeEdgePct,
      expiresAt: new Date(opportunity.expiresAtMs).toISOString(),
      // A clean re-entry starts a new alert epoch. Carrying the previous
      // epoch's delivery time would change the retry ID after a failed
      // re-entry delivery and defeat downstream idempotency.
      ...(!isEntry && existing?.lastDeliveredAt ? { lastDeliveredAt: existing.lastDeliveredAt } : {}),
    };
  }

  // If any quote failed, absence is ambiguous. Keep existing active state so a
  // partial-coverage scan cannot manufacture a decay/re-entry alert cycle.
  let becameInactive = 0;
  if (result.errors.length === 0) {
    for (const candidate of Object.values(state.candidates)) {
      if (candidate.configFingerprint !== fingerprint || !candidate.active || seen.has(candidate.key)) continue;
      candidate.active = false;
      candidate.becameInactiveAt = observedAt;
      becameInactive += 1;
    }
  }

  state.history.push({
    observedAt,
    configFingerprint: fingerprint,
    quoteAmount: result.quoteAmount,
    quoteRequests: result.quoteRequests,
    maxQuoteCalls: result.maxQuoteCalls,
    maxConcurrentQuotes: result.maxConcurrentQuotes,
    assetsCovered: result.assetsCovered,
    marketsAttempted: result.marketsAttempted,
    marketsCovered: result.marketsCovered,
    opportunityCount: result.opportunities.length,
    errorCount: result.errors.length,
    degraded: result.errors.length > 0 || result.assetsCovered === 0,
    opportunityKeys: [...seen],
  });
  state.history = state.history.slice(-historyLimit());
  saveState(state);

  const active = Object.values(state.candidates)
    .filter((candidate) => candidate.configFingerprint === fingerprint && candidate.active).length;
  return {
    configFingerprint: fingerprint,
    deliveryOpportunities,
    deliveryKeys,
    deliveryIds,
    entered,
    becameInactive,
    active,
  };
}

export function markAlertsDelivered(keys: string[], deliveredAt = new Date().toISOString()): void {
  if (keys.length === 0) return;
  const state = loadState();
  for (const key of keys) {
    const candidate = state.candidates[key];
    if (candidate?.active) candidate.lastDeliveredAt = deliveredAt;
  }
  saveState(state);
}

export function listScanHistory(limit = 50): ScanHistoryEntry[] {
  if (!Number.isInteger(limit) || limit <= 0) throw new Error("History limit must be a positive integer");
  return loadState().history.slice(-limit).reverse();
}
