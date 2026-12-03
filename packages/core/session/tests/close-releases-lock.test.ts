/**
 * Desktop quit budgets SIGKILL mid-VACUUM. close() must drop
 * sessions.write.lock before vacuum so a relaunch is not blocked.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createPersistentSessionStore,
  SESSIONS_WRITE_LOCK_FILENAME,
} from "../src/index.js";

const dirs: string[] = [];

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "xrk-close-lock-"));
  dirs.push(dir);
  return dir;
}

describe("persistent store close releases write lock", () => {
  it("drops sessions.write.lock so a second Host can open immediately", () => {
    const dir = tempDir();
    const first = createPersistentSessionStore(dir);
    const lockPath = path.join(dir, SESSIONS_WRITE_LOCK_FILENAME);
    expect(existsSync(lockPath)).toBe(true);
    expect(readFileSync(lockPath, "utf8")).toContain(String(process.pid));

    first.close();
    expect(existsSync(lockPath)).toBe(false);

    const second = createPersistentSessionStore(dir);
    expect(existsSync(lockPath)).toBe(true);
    second.close();
    expect(existsSync(lockPath)).toBe(false);
  });
});
