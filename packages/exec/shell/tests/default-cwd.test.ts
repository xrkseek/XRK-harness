import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createBashTools, createLocalShell } from "../src/index.js";
import type { SubprocessService } from "@xrkseek/exec-subprocess";

function stubSubprocess() {
  const spawn = vi.fn(async () => ({
    stdout: "ok",
    stderr: "",
    exitCode: 0,
    killed: false,
  }));
  const start = vi.fn(() => ({
    kill: () => {},
    result: async () => ({
      stdout: "",
      stderr: "",
      exitCode: 0,
      killed: false,
    }),
  }));
  const service = { spawn, start } as unknown as SubprocessService;
  return { service, spawn, start };
}

describe("shell defaultCwd (workspace root)", () => {
  it("createLocalShell uses defaultCwd when startJob omits cwd", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-shell-cwd-"));
    const { service, start } = stubSubprocess();
    const shell = createLocalShell({
      subprocess: service,
      backend: "bash",
      defaultCwd: root,
    });
    await shell.startJob("pwd");
    expect(start).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({ cwd: root }),
    );
  });

  it("createBashTools passes defaultCwd into shell.startJob", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-bash-cwd-"));
    const startJob = vi.fn(async () => ({ id: "bash-1" }));
    const shell = {
      startJob,
      listJobs: async () => [],
      listJobsNow: () => [
        {
          id: "bash-1",
          kind: "bash",
          command: "pwd",
          status: "exited",
          startedAt: 0,
          exitCode: 0,
          reported: true,
        },
      ],
      killJob: async () => "requested" as const,
      startManagedJob: () => ({ id: "x" }),
      readJobOutput: () => `${root}\n`,
      waitJob: async () => {},
      attachForegroundWait: () => new AbortController().signal,
      detachForegroundWait: () => true,
      markJobReported: () => {},
      onJobsChanged: () => () => {},
      dispose: async () => {},
    };
    const bash = createBashTools(shell, {
      defaultCwd: root,
    }).find((t) => t.name === "bash")!;
    await bash.execute({ command: "pwd" });
    expect(startJob).toHaveBeenCalledWith(
      "pwd",
      root,
      expect.anything(),
    );
  });

  it("relative workdir joins defaultCwd", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "xrk-shell-rel-"));
    const nested = path.join(root, "src");
    await mkdir(nested);
    const { service, start } = stubSubprocess();
    const shell = createLocalShell({
      subprocess: service,
      backend: "bash",
      defaultCwd: root,
    });
    await shell.startJob("ls", "src");
    expect(start.mock.calls[0]![1].cwd).toBe(nested);
  });

  it("refuses a missing spawn cwd with an honest directory error", async () => {
    const missing = path.join(
      await mkdtemp(path.join(tmpdir(), "xrk-shell-miss-")),
      "gone",
    );
    const { service, start } = stubSubprocess();
    const shell = createLocalShell({
      subprocess: service,
      backend: "bash",
      defaultCwd: missing,
    });
    await expect(shell.startJob("pwd")).rejects.toThrow(
      /directory does not exist:/,
    );
    expect(start).not.toHaveBeenCalled();
  });
});
