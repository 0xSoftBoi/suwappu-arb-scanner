/** Fail-closed local state persistence for the read-only monitor. */
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "fs";
import { randomUUID } from "node:crypto";
import { dirname } from "path";

export class StateFileError extends Error {
  constructor(readonly path: string, reason: string) {
    super(`State file ${path} ${reason}; refusing to replace monitor history`);
    this.name = "StateFileError";
  }
}

export class StateLockError extends Error {
  constructor(readonly path: string) {
    super(`Monitor lock ${path} already exists; another scan may be active. Prove the owning process is gone before clearing a stale lock`);
    this.name = "StateLockError";
  }
}

export function readJsonFile<T>(
  path: string,
  fallback: () => T,
  validate: (value: unknown) => boolean,
): T {
  if (!existsSync(path)) return fallback();
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    throw new StateFileError(path, "contains invalid JSON");
  }
  if (!validate(parsed)) throw new StateFileError(path, "has an unexpected schema");
  return parsed as T;
}

export function writeJsonAtomic(path: string, value: unknown): void {
  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);

  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  let fd: number | undefined;
  try {
    fd = openSync(temporary, "wx", 0o600);
    writeFileSync(fd, JSON.stringify(value, null, 2), "utf-8");
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(temporary, path);
    chmodSync(path, 0o600);
    try {
      const dirFd = openSync(dir, "r");
      try {
        fsyncSync(dirFd);
      } finally {
        closeSync(dirFd);
      }
    } catch {
      // Directory fsync is not available on every platform.
    }
  } catch (error) {
    if (fd !== undefined) closeSync(fd);
    if (existsSync(temporary)) unlinkSync(temporary);
    throw error;
  }
}

export async function withExclusiveFileLock<T>(path: string, work: () => Promise<T>): Promise<T> {
  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  let fd: number;
  try {
    fd = openSync(path, "wx", 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new StateLockError(path);
    throw error;
  }

  try {
    writeFileSync(fd, JSON.stringify({ pid: process.pid, acquiredAt: new Date().toISOString() }), "utf-8");
    fsyncSync(fd);
    return await work();
  } finally {
    closeSync(fd);
    unlinkSync(path);
  }
}
