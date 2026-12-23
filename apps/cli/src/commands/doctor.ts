import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { stat } from "node:fs/promises";
import { resolveXrkHome } from "@xrkseek/server-config";
import {
  configureCostMeterHome,
  costMeterGetState,
  costMeterLedgerPath,
  peekSettingsYamlSection,
} from "@xrkseek/server-face";
import { probeSandboxEnvironment } from "@xrkseek/exec-sandbox";
import {
  getOutboundAllowlistAuditLog,
  parseOutboundAllowlistHosts,
  pinAgentBrowserEnv,
  resolveAgentBrowserBin,
  resolveAgentBrowserExecutable,
} from "@xrkseek/exec-web";
import { probeHttpExecEnvironment } from "@xrkseek/exec-environment";
import { probeSshTarget, resolveSshConfig } from "@xrkseek/exec-ssh";
import { describeVoiceAccess } from "@xrkseek/exec-voice";
import { resolveMemoryProvider } from "@xrkseek/exec-memory";
import { runSkillCurator } from "@xrkseek/workspace";
import {
  pinAgentDesktopEnv,
  resolveAgentDesktopBin,
} from "@xrkseek/exec-computer-use";
import {
  IM_GATEWAY_CONTRACT_VERSION,
  IM_GATEWAY_HOST_LOCAL_WS_PATH,
  IM_GATEWAY_HOST_RELAY_PATH,
  probeImGatewaySidecar,
  readImGatewaySidecarConfig,
} from "@xrkseek/im-gateway-contract";
import { resolveA2aInboundEnabled } from "@xrkseek/server-host";
import {
  PRODUCT_SHELL_BUILD_HINT,
  harnessAppsRoot,
  resolveProductWebDist,
} from "../product-paths.js";
import {
  establishProductHomeSeeds,
  formatHomeSeedDoctorDetail,
} from "../user-skill-seeds.js";
import { isDshCompatStageComplete } from "../plugin/stage-dsh-compat.js";

export interface DoctorResult {
  readonly ok: boolean;
  readonly checks: readonly { name: string; ok: boolean; detail: string }[];
}

function countStagedCommunityClients(pluginsRoot: string): number {
  if (!existsSync(pluginsRoot)) return 0;
  let count = 0;
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      try {
        if (!statSync(full).isDirectory()) continue;
      } catch {
        continue;
      }
      if (existsSync(path.join(full, "client.js"))) {
        count += 1;
        continue;
      }
      walk(full);
    }
  };
  walk(pluginsRoot);
  return count;
}

function communityEnvSummary(): string {
  const parts: string[] = [];
  if (process.env.XRK_IM_GATEWAY_WS_URL?.trim()) {
    parts.push("IM WS");
  } else if (process.env.XRK_IM_GATEWAY_URL?.trim()) {
    parts.push("IM sidecar");
  }
  if (process.env.XRK_MEMORY_EMBED_URL?.trim()) parts.push("memory sidecar");
  if (process.env.XRK_GENUI_NPM_ALLOWLIST?.trim()) parts.push("genui npm");
  if (process.env.XRK_TONGFLOW_PYTHON?.trim()) parts.push("tongflow python");
  return parts.length > 0 ? parts.join(" · ") : "none (embedded defaults)";
}

export async function runDoctor(workspace: string): Promise<DoctorResult> {
  const checks: { name: string; ok: boolean; detail: string }[] = [];

  const nodeMajor = Number(process.versions.node.split(".")[0] ?? 0);
  const execPath = process.execPath;
  const hasAbortAny = typeof AbortSignal.any === "function";
  checks.push({
    name: "node",
    ok: nodeMajor >= 26 && hasAbortAny,
    detail: hasAbortAny
      ? `v${process.versions.node} LTS surface (need >=26) ${execPath}`
      : `v${process.versions.node} missing AbortSignal.any (need >=26 LTS) ${execPath}`,
  });

  const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  const pnpm = spawnSync(pnpmCmd, ["--version"], {
    encoding: "utf8",
  });
  checks.push({
    name: "pnpm",
    ok: true,
    detail:
      pnpm.status === 0
        ? String(pnpm.stdout).trim()
        : "not on PATH (ok for a built bin)",
  });

  let wsOk = false;
  try {
    wsOk = (await stat(workspace)).isDirectory();
  } catch {
    /* missing or inaccessible */
  }
  checks.push({
    name: "workspace",
    ok: wsOk,
    detail: wsOk ? workspace : `not a directory: ${workspace}`,
  });

  const web = await resolveProductWebDist();
  checks.push({
    name: "product-ui",
    ok: Boolean(web),
    detail:
      web ??
      (existsSync(path.join(harnessAppsRoot(), "web", "package.json"))
        ? `missing — monorepo serve will build (${PRODUCT_SHELL_BUILD_HINT})`
        : "missing — reinstall CLI (product-web) or set XRK_WEB_DIST"),
  });

  const xrkHome = resolveXrkHome();
  const xrkHomeOk = existsSync(xrkHome);
  checks.push({
    name: "xrk-home",
    ok: true,
    detail: xrkHomeOk
      ? xrkHome
      : `${xrkHome} (created on first serve/web)`,
  });

  configureCostMeterHome(xrkHome);
  const ledgerPath = costMeterLedgerPath();
  try {
    const state = costMeterGetState();
    const trendDays = [...(state.history ?? [])].length;
    checks.push({
      name: "cost-ledger",
      ok: true,
      detail: existsSync(ledgerPath)
        ? `${ledgerPath} · today $${state.today.cost.toFixed(4)} · total $${state.total.cost.toFixed(4)} · history ${trendDays}d (same Host ledger as Status billing + export cost.json)`
        : `${ledgerPath} (empty until first billed turn; Session events → Face costUsage → Host ledger)`,
    });
  } catch (err) {
    checks.push({
      name: "cost-ledger",
      ok: false,
      detail: `${ledgerPath}: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  const seeded = await establishProductHomeSeeds(xrkHome);
  checks.push({
    name: "user-home-seeds",
    ok: true,
    detail: formatHomeSeedDoctorDetail(xrkHome, seeded),
  });

  const pluginsRoot = path.join(xrkHome, "plugins", "web", "plugins");
  const communityCount = countStagedCommunityClients(pluginsRoot);
  checks.push({
    name: "community-plugins",
    ok: true,
    detail:
      communityCount > 0
        ? `${communityCount} client package(s) under ${pluginsRoot}`
        : `none staged — xrkh plugin add <pkg> then xrkh restart`,
  });

  {
    let resolved = false;
    try {
      // Spec as variable so CLI need not depend on the optional package at build time.
      const spec = "@xrkseek/dsh-compat";
      await import(spec);
      resolved = true;
    } catch {
      /* optional package */
    }
    // Process install lives under {XRK_HOME}/plugins/@xrkseek/dsh-compat
    // (not web/plugins — that tree is community client.js only).
    const stageDir = path.join(xrkHome, "plugins", "@xrkseek", "dsh-compat");
    const stagedPresent = existsSync(path.join(stageDir, "xrk.plugin.json"));
    const stageComplete = stagedPresent && isDshCompatStageComplete(stageDir);
    if (!resolved && stageComplete) {
      // Host path-imports staged process install; doctor treats that as ready.
      resolved = true;
    }
    // Staged but missing vendored deps → sticky Settings「待重启」; fail doctor.
    if (stagedPresent && !stageComplete) {
      checks.push({
        name: "dsh-compat-host",
        ok: false,
        detail:
          "@xrkseek/dsh-compat staged but incomplete (missing node_modules/@xrkseek/xrk-home-paths) — re-run: xrkh plugin add @xrkseek/dsh-compat",
      });
    } else {
      // Optional like better-sidebar — missing is not a Host failure.
      checks.push({
        name: "dsh-compat-host",
        ok: true,
        detail: resolved
          ? stageComplete
            ? "@xrkseek/dsh-compat ready (staged under plugins)"
            : "@xrkseek/dsh-compat resolved (optional community bridge)"
          : "optional — not installed (Settings → Plugins recommend, or xrkh plugin add @xrkseek/dsh-compat)",
      });
    }
  }

  checks.push({
    name: "community-env",
    ok: true,
    detail: communityEnvSummary(),
  });

  {
    const wsUrl = process.env.XRK_IM_GATEWAY_WS_URL?.trim();
    const sidecar = readImGatewaySidecarConfig();
    const mockPlugin = path.join(
      workspace,
      "extensions",
      "example-im-mock-sidecar",
      "xrk.plugin.json",
    );
    const sampleHint = existsSync(mockPlugin)
      ? " · extensions/example-im-mock-sidecar"
      : " · packages/im-gateway-contract/examples/mock-sidecar.mjs";
    if (wsUrl) {
      checks.push({
        name: "im-gateway",
        ok: true,
        detail: `ws-client ${wsUrl} · contract v${IM_GATEWAY_CONTRACT_VERSION} · local ${IM_GATEWAY_HOST_LOCAL_WS_PATH} · relay ${IM_GATEWAY_HOST_RELAY_PATH}${sampleHint}`,
      });
    } else if (sidecar) {
      const probe = await probeImGatewaySidecar(sidecar, 3000);
      checks.push({
        name: "im-gateway",
        ok: probe.ok,
        detail: probe.ok
          ? `sidecar reachable ${sidecar.url}` +
            (probe.contractVersion
              ? ` · contract ${probe.contractVersion}`
              : ` · contract v${IM_GATEWAY_CONTRACT_VERSION}`) +
            ` · relay ${IM_GATEWAY_HOST_RELAY_PATH}${sampleHint}`
          : `sidecar unreachable ${sidecar.url}: ${probe.error ?? "probe failed"} · contract v${IM_GATEWAY_CONTRACT_VERSION}${sampleHint}`,
      });
    } else {
      checks.push({
        name: "im-gateway",
        ok: true,
        detail: `bridge · local ${IM_GATEWAY_HOST_LOCAL_WS_PATH} + relay ${IM_GATEWAY_HOST_RELAY_PATH} · contract v${IM_GATEWAY_CONTRACT_VERSION} · Face telegram/discord=discover stubs (no vendor SDK)${sampleHint}`,
      });
    }
  }

  {
    const a2aProduct = peekSettingsYamlSection(xrkHome, "a2a-inbound");
    const a2aOn = resolveA2aInboundEnabled(process.env, {
      enabled: a2aProduct?.enabled === true,
      ...(typeof a2aProduct?.sessionId === "string"
        ? { sessionId: a2aProduct.sessionId }
        : {}),
      ...(typeof a2aProduct?.timeoutMs === "number"
        ? { timeoutMs: a2aProduct.timeoutMs }
        : {}),
    });
    checks.push({
      name: "a2a-inbound",
      ok: true,
      detail: a2aOn
        ? "on · Agent Card + POST /a2a → Face inject · tasks get/list/cancel · GET /a2a/health (no SSE/push)"
        : "off (Settings Plugins → A2A inbound or XRK_A2A_INBOUND=1)",
    });
  }

  {
    const ext = peekSettingsYamlSection(xrkHome, "external-agent");
    const acp =
      String(process.env.XRK_ACP_AGENT ?? "").trim() ||
      (typeof ext?.acpAgent === "string" ? ext.acpAgent.trim() : "");
    const appServer =
      String(process.env.XRK_CODEX_APP_SERVER ?? "").trim() ||
      (typeof ext?.codexAppServer === "string"
        ? ext.codexAppServer.trim()
        : "") ||
      "codex app-server (default)";
    const claude =
      String(process.env.XRK_CLAUDE_CODE ?? "").trim() ||
      (typeof ext?.claudeCode === "string" ? ext.claudeCode.trim() : "") ||
      "claude (default)";
    checks.push({
      name: "external-agent",
      ok: true,
      detail: acp
        ? `acp=${acp} · app-server=${appServer} · claude-code=${claude}`
        : `acp unset (Settings Plugins → External agents or XRK_ACP_AGENT) · app-server=${appServer} · claude-code=${claude}`,
    });
  }

  const sandboxProbe = probeSandboxEnvironment({ workspaceRoot: workspace });
  for (const row of sandboxProbe.checks) {
    checks.push({
      name: row.name,
      ok: row.ok,
      detail: row.detail,
    });
  }

  const allowHosts = parseOutboundAllowlistHosts(
    process.env.XRK_WEB_FETCH_ALLOWLIST,
  );
  const auditTail = getOutboundAllowlistAuditLog().slice(-5);
  const auditDetail =
    auditTail.length === 0
      ? "audit ring empty"
      : `recent ${auditTail.length}: ${auditTail
          .map((e) => `${e.decision}:${e.host}`)
          .join(", ")}`;
  checks.push({
    name: "web-fetch-allowlist",
    ok: true,
    detail:
      allowHosts.length === 0
        ? `open (XRK_WEB_FETCH_ALLOWLIST unset; private hosts still blocked; ${auditDetail})`
        : `allowlist (${allowHosts.length}): ${allowHosts.slice(0, 12).join(", ")}${allowHosts.length > 12 ? ", …" : ""}; ${auditDetail}`,
  });

  const execKind = String(process.env.XRK_EXEC_ENVIRONMENT ?? "local")
    .trim()
    .toLowerCase();
  // Product Settings no longer owns SSH; env `XRK_SSH_HOST` is CI / headless only.
  let sshConfigured = false;
  try {
    const sshConfig = resolveSshConfig(process.env);
    if (sshConfig) {
      sshConfigured = true;
      const probe = await probeSshTarget({
        config: sshConfig,
        timeoutMs: 12_000,
      });
      checks.push({
        name: "ssh-remote",
        ok: probe.ok,
        detail: probe.ok
          ? `${probe.detail} (XRK_SSH_HOST env; takes precedence over XRK_EXEC_ENVIRONMENT=http)`
          : `SSH probe failed: ${probe.detail}`,
      });
    } else {
      checks.push({
        name: "ssh-remote",
        ok: true,
        detail: "off (set XRK_SSH_HOST+XRK_SSH_WORKSPACE for CI remote cwd; product remotes → MCP)",
      });
    }
  } catch (err) {
    checks.push({
      name: "ssh-remote",
      ok: false,
      detail: `SSH config: ${err instanceof Error ? err.message : String(err)}`,
    });
    sshConfigured = true;
  }

  if (execKind === "http") {
    const url = String(process.env.XRK_EXEC_ENVIRONMENT_URL ?? "").trim();
    let httpOk = false;
    let httpDetail = url
      ? `XRK_EXEC_ENVIRONMENT=http url=${url}`
      : "XRK_EXEC_ENVIRONMENT=http but XRK_EXEC_ENVIRONMENT_URL unset";
    if (sshConfigured) {
      httpDetail +=
        " · note: SSH remote is configured — Host will prefer SSH over HTTP";
    }
    if (url) {
      try {
        httpOk = await probeHttpExecEnvironment({ baseUrl: url });
        httpDetail += httpOk ? " · /health ok" : " · /health failed";
      } catch (err) {
        httpDetail += ` · probe error: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
    checks.push({
      name: "exec-environment-http",
      ok: sshConfigured ? true : Boolean(url) && httpOk,
      detail: httpDetail,
    });
  } else if (execKind === "memory") {
    checks.push({
      name: "exec-environment",
      ok: true,
      detail: sshConfigured
        ? "ssh-remote (XRK_EXEC_ENVIRONMENT=memory ignored while SSH is on)"
        : "memory (in-process fs+subprocess; CI / tests)",
    });
  } else {
    checks.push({
      name: "exec-environment",
      ok: true,
      detail: sshConfigured
        ? `ssh-remote (XRK_EXEC_ENVIRONMENT=${execKind || "local"} ignored while SSH is on)`
        : `local (XRK_EXEC_ENVIRONMENT=${execKind || "local"})`,
    });
  }

  const asrPrefs = peekSettingsYamlSection(xrkHome, "asr");
  const voice = describeVoiceAccess(process.env, {
    direction: "asr",
    ...(typeof asrPrefs?.engine === "string" ? { engine: asrPrefs.engine } : {}),
  });
  checks.push({
    name: "voice",
    // Missing key with openai/env enabled is a real misconfig; off is fine.
    ok: voice.kind !== "openai-missing-key",
    detail: voice.summary,
  });

  {
    // Auto-review probe lives in optional @xrkseek/dsh-compat — skip when absent.
    try {
      const spec = "@xrkseek/dsh-compat";
      const dsh = (await import(spec)) as {
        describeAutoReviewAccess: (
          env: NodeJS.ProcessEnv,
          product: { readonly classifierUrl?: string },
        ) => { readonly summary: string };
        probeAutoReviewClassifier: (args: {
          readonly env: NodeJS.ProcessEnv;
          readonly product: { readonly classifierUrl?: string };
        }) => Promise<{ readonly ok: boolean; readonly detail: string }>;
      };
      const arProduct = peekSettingsYamlSection(xrkHome, "auto-review");
      const product = {
        ...(typeof arProduct?.classifierUrl === "string"
          ? { classifierUrl: arProduct.classifierUrl }
          : {}),
      };
      const desc = dsh.describeAutoReviewAccess(process.env, product);
      const probe = await dsh.probeAutoReviewClassifier({
        env: process.env,
        product,
      });
      checks.push({
        name: "auto-review",
        ok: probe.ok,
        detail: `${desc.summary} · ${probe.detail}`,
      });
    } catch {
      checks.push({
        name: "auto-review",
        ok: true,
        detail:
          "skipped — @xrkseek/dsh-compat not installed (optional community bridge)",
      });
    }
  }

  try {
    const mem = resolveMemoryProvider();
    const kind = String(process.env.XRK_MEMORY_PROVIDER ?? "file")
      .trim()
      .toLowerCase() || "file";
    checks.push({
      name: "memory-provider",
      ok: mem.isAvailable() !== false,
      detail: `XRK_MEMORY_PROVIDER=${kind} → ${mem.providerName}`,
    });
  } catch (err) {
    checks.push({
      name: "memory-provider",
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  try {
    const curator = await runSkillCurator({
      workspaceRoot: workspace,
      dryRun: true,
    });
    checks.push({
      name: "skill-curator",
      ok: true,
      detail:
        curator.candidates.length === 0
          ? `dry-run ok · no stale skills under ${curator.skillsRoot}`
          : `dry-run ok · ${curator.candidates.length} stale candidate(s) (≥${90}d) under ${curator.skillsRoot}`,
    });
  } catch (err) {
    checks.push({
      name: "skill-curator",
      ok: true,
      detail: `skip: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  const llm = Boolean(process.env.XRK_LLM_PRESET?.trim());
  checks.push({
    name: "llm-preset",
    ok: true,
    detail: llm
      ? `XRK_LLM_PRESET=${process.env.XRK_LLM_PRESET}`
      : "unset (run/serve use replay until set)",
  });

  {
    pinAgentBrowserEnv(process.env);
    pinAgentDesktopEnv(process.env);
    const browserBin = resolveAgentBrowserBin(process.env);
    const desktopBin = resolveAgentDesktopBin(process.env);
    const browserOk = path.isAbsolute(browserBin) && existsSync(browserBin);
    const desktopOk = path.isAbsolute(desktopBin) && existsSync(desktopBin);
    checks.push({
      name: "agent-browser-cli",
      ok: browserOk,
      detail: browserOk
        ? browserBin
        : "missing — Desktop Host ships it; CLI: `xrkh prepare-tools` (or npm i -g agent-browser)",
    });
    checks.push({
      name: "agent-desktop-cli",
      ok: desktopOk,
      detail: desktopOk
        ? desktopBin
        : "missing — Desktop Host ships it; CLI: `xrkh prepare-tools` (or npm i -g agent-desktop)",
    });
    const chrome = resolveAgentBrowserExecutable(process.env, "auto");
    checks.push({
      name: "system-browser",
      ok: Boolean(chrome),
      detail: chrome
        ? chrome
        : "no Chrome/Edge — install one, or `agent-browser install` + Settings → Browser executable",
    });
  }

  return {
    ok: checks
      .filter(
        (c) =>
          c.name !== "llm-preset" &&
          c.name !== "pnpm" &&
          c.name !== "product-ui" &&
          c.name !== "xrk-home" &&
          c.name !== "user-home-seeds" &&
          c.name !== "community-plugins" &&
          c.name !== "community-env" &&
          c.name !== "dsh-compat-host" &&
          c.name !== "web-fetch-allowlist" &&
          c.name !== "voice" &&
          c.name !== "exec-environment" &&
          c.name !== "cost-ledger" &&
          // Soft: clean CLI without prepare-tools still doctors other surfaces.
          c.name !== "agent-browser-cli" &&
          c.name !== "agent-desktop-cli" &&
          c.name !== "system-browser" &&
          // sandbox-backend is always ok; sandbox-helper fails closed when backend needs a helper
          c.name !== "sandbox-backend",
      )
      .every((c) => c.ok),
    checks,
  };
}
