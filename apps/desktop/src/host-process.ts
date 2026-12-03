/**
 * Upstream-Node Desktop Host child: lifecycle IPC + loopback Face Fetch (ADR-0008).
 *
 * DSH Desktop posture — Host listens on 127.0.0.1; Electron proxies Face
 * through `xrk-app://` Fetch (renderer stays on the custom protocol).
 * No Electron framed Face pipes (Win32 ConPTY must not inherit them).
 */

import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import {
  DESKTOP_HOST_PROTOCOL_VERSION,
  type DesktopHostCommand,
  type DesktopHostEvent,
} from "./host-protocol.js";

/** Cap Host stderr retained for post-ready death forensics (OOM fingerprinted). */
export const DESKTOP_HOST_STDERR_TAIL_MAX = 64 * 1024;

/** How a Desktop Host child died (readable after ready — `fail()` alone is a no-op then). */
export interface DesktopHostDeath {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stderrTail: string;
  readonly reason?: string;
}

export interface DesktopHostProcessOptions {
  /** Optional loopback inspector port for development. */
  readonly inspectPort?: number;
  /**
   * Absolute path to the desktop-host entry script.
   * Default: `{projectDir}/node_modules/@xrkseek/harness-desktop-host/dist/index.js`
   */
  readonly entry?: string;
  /**
   * Extra env merged into the child after scrubbing packaging secrets.
   * Use for product knobs Host reads (`XRK_HOME`, `XRK_WEB_DIST`, …).
   */
  readonly env?: NodeJS.ProcessEnv;
  /**
   * Fired once the child is spawned — before IPC `ready`.
   * Splash uses this to advance past sticky "Starting Host…" into wiring.
   */
  readonly onSpawned?: () => void;
  /**
   * Fail `start()` if the child never sends IPC `ready` (default 120s).
   * `0` disables the timeout.
   */
  readonly readyTimeoutMs?: number;
  /**
   * Fired synchronously on child exit / fatal so main can clear Fetch before
   * `waitForExit` Promise microtasks run (shrinks the stale-ready window).
   */
  readonly onEarlyDeath?: (death: DesktopHostDeath) => void;
}

/** Ready facts reported by one Desktop Host child. */
export interface DesktopHostReady {
  readonly protocolVersion: typeof DESKTOP_HOST_PROTOCOL_VERSION;
  readonly hostVersion: string;
  /** Loopback Face origin (Host listen; shell Fetch bridge target). */
  readonly origin: string;
}

function isDesktopHostEvent(message: unknown): message is DesktopHostEvent {
  if (typeof message !== "object" || message === null || !("type" in message)) {
    return false;
  }
  const candidate = message as Record<string, unknown>;
  switch (candidate.type) {
    case "ready":
      return (
        candidate.protocolVersion === DESKTOP_HOST_PROTOCOL_VERSION &&
        typeof candidate.hostVersion === "string" &&
        typeof candidate.origin === "string" &&
        /^https?:\/\/127\.0\.0\.1(?::\d+)?$/u.test(
          candidate.origin.replace(/\/$/u, ""),
        )
      );
    case "fatal":
      return typeof candidate.message === "string";
    default:
      return false;
  }
}

function errorOf(reason: unknown, fallback: string): Error {
  return reason instanceof Error ? reason : new Error(fallback);
}

/** IPC channel closed between `connected` check and `child.send` (EPIPE race). */
function isIpcClosedError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "EPIPE"
  );
}

async function exitsWithin(
  exit: Promise<void>,
  milliseconds: number,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      resolve(false);
    }, milliseconds);
    timer.unref();
  });
  try {
    return await Promise.race([exit.then(() => true), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Prepend a directory onto the process env PATH (not the string helper in
 * `cli-command.ts`). Vendored `npm` next to Host Node must win over PATH.
 */
export function prependDirToEnvPath(
  env: NodeJS.ProcessEnv,
  entry: string,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const pathKey =
    platform === "win32"
      ? (Object.keys(env).find((name) => name.toLowerCase() === "path") ??
        "Path")
      : "PATH";
  const current = env[pathKey] ?? "";
  const parts = current.split(path.delimiter).filter((part) => part.length > 0);
  if (parts.includes(entry)) return env;
  return { ...env, [pathKey]: [entry, ...parts].join(path.delimiter) };
}

function childEnv(
  nodeExecutable: string,
  extra?: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const base = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        name !== "NODE_OPTIONS" &&
        // Upstream Node Host must not inherit Electron's process identity —
        // native addons (node-pty / ConPTY) crash the child when
        // ELECTRON_RUN_AS_NODE / related vars leak from the shell main.
        !/^ELECTRON_/u.test(name) &&
        !/^XRK_DESKTOP_/u.test(name) &&
        !/^(?:npm|pnpm|corepack)_/iu.test(name),
    ),
  );
  const merged = extra === undefined ? base : { ...base, ...extra };
  // Bundled Node 26 ships npm beside node.exe — plugin mutate must see it
  // even when the user machine has no system Node on PATH.
  return prependDirToEnvPath(
    merged,
    path.dirname(path.resolve(nodeExecutable)),
  );
}

function defaultHostEntry(projectDir: string): string {
  return path.join(
    projectDir,
    "node_modules",
    "@xrkseek",
    "harness-desktop-host",
    "dist",
    "index.js",
  );
}

export function appendUtf8StderrTail(previous: string, chunk: string): string {
  const next = previous + chunk;
  if (next.length <= DESKTOP_HOST_STDERR_TAIL_MAX) return next;
  return next.slice(next.length - DESKTOP_HOST_STDERR_TAIL_MAX);
}

/** True when stderr (or a formatted death line) looks like a V8 heap OOM. */
export function isDesktopHostOomFingerprint(text: string): boolean {
  return (
    /JavaScript heap out of memory/u.test(text) ||
    /heap limit/iu.test(text) ||
    /^\[OOM\]/u.test(text.trim())
  );
}

/** Prefix OOM fingerprints for shell / Face failure copy. */
export function formatDesktopHostDeathMessage(death: DesktopHostDeath): string {
  const tail = death.stderrTail.trim();
  const oom = isDesktopHostOomFingerprint(tail);
  const codePart =
    death.code !== null && death.code !== 0
      ? `exit ${String(death.code)}`
      : death.signal !== null
        ? `signal ${death.signal}`
        : death.reason ?? "stopped";
  const body = tail === "" ? codePart : `${codePart}: ${tail}`;
  const clipped = body.length <= 500 ? body : `${body.slice(0, 500)}…`;
  return oom ? `[OOM] ${clipped}` : clipped;
}

/** One Desktop Host running under a bundled (or test) upstream Node.js executable. */
export class DesktopHostProcess {
  private child: ChildProcess | undefined;
  /** Loopback Face origin from IPC `ready`. */
  private origin: string | undefined;
  private readyResolve!: (ready: DesktopHostReady) => void;
  private readyReject!: (error: Error) => void;
  private readonly readyPromise = new Promise<DesktopHostReady>(
    (resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    },
  );
  private exitPromise: Promise<void> | undefined;
  private stderr = "";
  private deathRecorded = false;
  private lastDeathValue: DesktopHostDeath | undefined;
  private readonly inspectPort: number | undefined;
  private readonly entry: string;
  private readonly childEnvironment: NodeJS.ProcessEnv | undefined;
  private readonly onSpawned: (() => void) | undefined;
  private readonly onEarlyDeath: ((death: DesktopHostDeath) => void) | undefined;
  private readonly readyTimeoutMs: number;
  private readyTimer: ReturnType<typeof setTimeout> | undefined;
  /** Set by {@link stop} so attach logic can skip auto-restart on quit. */
  private stopRequested = false;
  /** Single-flight stop so quit + rebring + attach detach share one teardown. */
  private stopPromise: Promise<void> | undefined;

  constructor(
    private readonly node: string,
    private readonly projectDir: string,
    options: DesktopHostProcessOptions = {},
  ) {
    this.inspectPort = options.inspectPort;
    this.entry = options.entry ?? defaultHostEntry(projectDir);
    this.childEnvironment = options.env;
    this.onSpawned = options.onSpawned;
    this.onEarlyDeath = options.onEarlyDeath;
    this.readyTimeoutMs = options.readyTimeoutMs ?? 120_000;
  }

  /** True after {@link stop} was called (intentional teardown, not a crash). */
  get stopWasRequested(): boolean {
    return this.stopRequested;
  }

  /** Loopback Face origin after {@link start} resolves; `undefined` before ready. */
  get faceOrigin(): string | undefined {
    return this.origin;
  }

  /** Last exit / fatal facts (set even after a successful ready). */
  get lastDeath(): DesktopHostDeath | undefined {
    return this.lastDeathValue;
  }

  /**
   * Resolves when the Host child exits (crash, shutdown, or never-started).
   * Safe to await after {@link start}; if start never ran, resolves immediately.
   */
  waitForExit(): Promise<void> {
    return this.exitPromise ?? Promise.resolve();
  }

  /** Start the child once; resolve after IPC `ready` (includes loopback `origin`). */
  async start(): Promise<DesktopHostReady> {
    if (this.child !== undefined) return this.readyPromise;
    // Logs + IPC only — no Face framed pipes (fds 3/4).
    const child = spawn(
      this.node,
      [
        ...(this.inspectPort === undefined
          ? []
          : [`--inspect=127.0.0.1:${String(this.inspectPort)}`]),
        this.entry,
        this.projectDir,
      ],
      {
        cwd: this.projectDir,
        env: childEnv(this.node, this.childEnvironment),
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        windowsHide: true,
      },
    );
    this.child = child;
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      this.stderr = appendUtf8StderrTail(this.stderr, chunk);
    });
    child.stdout?.pipe(process.stdout);
    child.on("message", (message: unknown) => {
      if (!isDesktopHostEvent(message)) {
        this.fail(new Error("xrk desktop host sent an invalid IPC event"));
        child.kill("SIGTERM");
        return;
      }
      this.handleMessage(message);
    });
    child.on("error", (error) => {
      if (!isIpcClosedError(error)) this.fail(error);
    });
    child.on("disconnect", () => {
      this.fail(new Error("xrk desktop host IPC disconnected"));
      if (this.stopRequested) return;
      if (child.exitCode !== null || child.signalCode !== null) return;
      try {
        child.kill("SIGTERM");
      } catch {
        // already gone
      }
    });
    this.exitPromise = new Promise<void>((resolve) => {
      child.once("exit", (code, signal) => {
        this.recordDeath({
          code,
          signal,
          stderrTail: this.stderr,
          reason:
            code !== 0 && code !== null
              ? `exited with ${String(code)}`
              : "stopped",
        });
        const suffix =
          this.stderr.trim() === "" ? "" : `: ${this.stderr.trim()}`;
        if (code !== 0 && code !== null) {
          this.fail(
            new Error(`xrk desktop host exited with ${String(code)}${suffix}`),
          );
        } else {
          this.fail(new Error(`xrk desktop host stopped${suffix}`));
        }
        resolve();
      });
    });
    if (this.readyTimeoutMs > 0) {
      this.readyTimer = setTimeout(() => {
        const suffix =
          this.stderr.trim() === "" ? "" : `: ${this.stderr.trim()}`;
        this.fail(
          new Error(
            `xrk desktop host ready timed out after ${String(this.readyTimeoutMs)}ms${suffix}`,
          ),
        );
        child.kill("SIGTERM");
      }, this.readyTimeoutMs);
      this.readyTimer.unref?.();
    }
    try {
      this.onSpawned?.();
    } catch (error) {
      this.fail(errorOf(error, "xrk desktop host onSpawned failed"));
    }
    return this.readyPromise;
  }

  /**
   * Forward one Fetch to the Host loopback origin (smoke / protocol bridge).
   * Rewrites `xrk-app://…` paths onto `http://127.0.0.1:<port>/…`.
   */
  async fetch(request: Request): Promise<Response> {
    const ready = await this.start();
    const child = this.child;
    if (child === undefined || !child.connected || this.origin === undefined) {
      throw new Error("xrk desktop host is unavailable");
    }
    const incoming = new URL(request.url);
    const pathWithQuery = `${incoming.pathname}${incoming.search}`;
    const target = new URL(pathWithQuery, ready.origin);
    // Mark Electron Host Fetch so temporary share PIN does not lock the shell.
    // Must match DESKTOP_SHELL_MARK_HEADER in server-http mobile-gate-kit.
    const headers = new Headers(request.headers);
    headers.set("x-xrk-desktop-shell", "1");
    const init: RequestInit = {
      method: request.method,
      headers,
      body: request.body,
      signal: request.signal,
    };
    if (request.body !== null) {
      (init as RequestInit & { duplex: "half" }).duplex = "half";
    }
    return globalThis.fetch(new Request(target, init));
  }

  /**
   * Request graceful teardown, then wait for child exit.
   * Quit path passes tighter budgets so `sessions.write.lock` frees before a
   * fast relaunch (default stays generous for update-restart / tests).
   * Concurrent callers share one in-flight stop (first options win).
   */
  async stop(options?: {
    readonly gracefulMs?: number;
    readonly termMs?: number;
    readonly killMs?: number;
  }): Promise<void> {
    this.stopRequested = true;
    if (this.stopPromise !== undefined) return this.stopPromise;
    this.stopPromise = this.runStop(options);
    return this.stopPromise;
  }

  private async runStop(options?: {
    readonly gracefulMs?: number;
    readonly termMs?: number;
    readonly killMs?: number;
  }): Promise<void> {
    const child = this.child;
    if (child === undefined) return;
    try {
      if (child.connected) this.send({ type: "shutdown" });
    } catch {
      // already gone
    }
    const exited = this.exitPromise ?? Promise.resolve();
    const gracefulMs = options?.gracefulMs ?? 10_000;
    const termMs = options?.termMs ?? 5_000;
    const killMs = options?.killMs ?? 5_000;
    if (!(await exitsWithin(exited, gracefulMs))) child.kill("SIGTERM");
    if (!(await exitsWithin(exited, termMs))) {
      child.kill("SIGKILL");
      if (!(await exitsWithin(exited, killMs))) {
        throw new Error("xrk desktop host did not exit after SIGKILL");
      }
    }
    this.child = undefined;
  }

  private send(message: DesktopHostCommand | DesktopHostEvent): void {
    const child = this.child;
    if (child === undefined || !child.connected) {
      throw new Error("xrk desktop host IPC is unavailable");
    }
    try {
      child.send(message, (error) => {
        if (error !== null && !isIpcClosedError(error)) {
          this.fail(errorOf(error, "xrk desktop host IPC send failed"));
        }
      });
    } catch (error) {
      if (isIpcClosedError(error)) return;
      throw error;
    }
  }

  private handleMessage(message: DesktopHostEvent): void {
    switch (message.type) {
      case "ready":
        if (this.readyTimer !== undefined) {
          clearTimeout(this.readyTimer);
          this.readyTimer = undefined;
        }
        this.origin = message.origin.replace(/\/$/u, "");
        this.readyResolve({
          protocolVersion: message.protocolVersion,
          hostVersion: message.hostVersion,
          origin: this.origin,
        });
        return;
      case "fatal": {
        this.recordDeath({
          code: null,
          signal: null,
          stderrTail: this.stderr,
          reason: message.message,
        });
        this.fail(new Error(message.message));
        const child = this.child;
        if (child !== undefined && child.exitCode === null && child.signalCode === null) {
          try {
            child.kill("SIGTERM");
          } catch {
            // already gone
          }
        }
        return;
      }
      default:
        message satisfies never;
    }
  }

  private recordDeath(death: DesktopHostDeath): void {
    if (this.deathRecorded) return;
    this.deathRecorded = true;
    this.lastDeathValue = death;
    try {
      this.onEarlyDeath?.(death);
    } catch {
      // never block exit path
    }
  }

  private fail(error: Error): void {
    if (this.readyTimer !== undefined) {
      clearTimeout(this.readyTimer);
      this.readyTimer = undefined;
    }
    this.readyReject(error);
  }
}
