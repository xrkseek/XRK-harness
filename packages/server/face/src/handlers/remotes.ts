import {
  executeFaceCommand,
  listFaceCommandDescriptors,
} from "../slash.js";
import { listFaceAgentPresetGroups } from "../plugin-agent-presets.js";
import { isNpmViewHttpUrl, normalizeNpmViewNet } from "@xrkseek/server-http";
import {
  ensurePluginUpdateProbe,
  getPluginUpdateProbeCache,
  refreshPluginUpdateProbeAfterMutate,
} from "../plugin-check-updates.js";
import {
  listFacePluginInventory,
  resolveManagedPluginDir,
  resolveManagedPluginUpdateSpec,
  resolveManagedPluginsDir,
  setFacePluginInventoryEnabled,
  isOptionalProductBundle,
  clearSoftDisabledIdsAt,
  lookupManagedPluginSourceAt,
  reconcileManagedClientBoot,
} from "../plugin-inventory.js";
import { ensureClientBootUrlRev } from "../plugin-boot.js";
import { openNativePath } from "../host-open-path.js";
import { buildFaceChannelDiscover, resolveImGatewayWired } from "../process-channels.js";
import { publishRemoteEvent } from "../remote-event.js";
import { entryNotFoundMessage, sessionNotFoundMessage } from "../face-error-text.js";
import { sessionFeedbackRecord } from "../session-feedback.js";
import { remoteArgs, type FaceHandler } from "./types.js";

/** Ids / aliases Face should force-remount after disk mutate. */
function reloadIdsForEntry(entry: {
  readonly entryId: string;
  readonly moduleName?: string;
}): string[] {
  const ids = [entry.entryId];
  if (entry.moduleName?.trim()) ids.push(entry.moduleName.trim());
  return ids;
}

/** Face install / checkUpdates / update `--registry` / `--proxy` (shared with npm view). */
const isHttpUrl = isNpmViewHttpUrl;

/**
 * Apply Cordis / host.mjs halves once per unique package name (best-effort).
 * Returns honest notes when the optional community adapter is missing or
 * host.mjs apply fails — process half may still be installed.
 */
async function applyCordisHostHalves(
  runtime: Parameters<FaceHandler>[0],
  names: readonly string[],
): Promise<string[]> {
  const notes: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const name = raw.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    try {
      const result = await runtime.cordisHostBridge?.applyHostHalf?.(name);
      if (result && result.ok === false && result.message) {
        notes.push(`${name}: ${result.message}`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      notes.push(`${name}: ${message}`);
    }
  }
  return notes;
}

/** Dispose Cordis / host.mjs halves (best-effort; never fail the Face RPC). */
async function stopCordisHostHalves(
  runtime: Parameters<FaceHandler>[0],
  names: readonly string[],
): Promise<void> {
  const seen = new Set<string>();
  for (const raw of names) {
    const name = raw.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    try {
      await runtime.cordisHostBridge?.stopHostHalf?.(name);
    } catch {
      /* optional community bridge */
    }
  }
}

/** Best-effort package name from a CLI install spec (`name`, `name@ver`, `@scope/name@ver`). */
function packageNameFromInstallSpec(spec: string): string | undefined {
  const trimmed = spec.trim();
  if (!trimmed) return undefined;
  if (
    trimmed.startsWith("github:") ||
    trimmed.startsWith("file:") ||
    trimmed.startsWith(".") ||
    trimmed.startsWith("/") ||
    /^[A-Za-z]:[\\/]/.test(trimmed)
  ) {
    return undefined;
  }
  if (trimmed.startsWith("@")) {
    const m = trimmed.match(/^(@[^/]+\/[^@]+)(?:@|$)/);
    return m?.[1];
  }
  const at = trimmed.indexOf("@");
  return at === -1 ? trimmed : trimmed.slice(0, at);
}

/** Match inventory rows that an install spec likely updated. */
function reloadIdsForInstallSpec(
  runtime: Parameters<FaceHandler>[0],
  spec: string,
): string[] {
  const bare = packageNameFromInstallSpec(spec);
  const out = new Set<string>();
  for (const entry of listFacePluginInventory(runtime)) {
    if (!entry.managed) continue;
    const hit =
      entry.source === spec ||
      entry.entryId === spec ||
      entry.moduleName === spec ||
      (bare !== undefined &&
        (entry.entryId === bare || entry.moduleName === bare));
    if (!hit) continue;
    for (const id of reloadIdsForEntry(entry)) out.add(id);
  }
  if (bare) out.add(bare);
  return [...out];
}

/** Append honest community-adapter notes into the Settings install log. */
function withHostHalfNotes<T extends { readonly output: string }>(
  log: T,
  notes: readonly string[],
): T & { readonly hostHalfNotes?: readonly string[] } {
  if (notes.length === 0) return log;
  const block = notes.map((line) => `host-half: ${line}`).join("\n");
  return {
    ...log,
    output: log.output.length > 0 ? `${log.output}\n${block}` : block,
    hostHalfNotes: [...notes],
  };
}

/** Merge Host CLI mutate streams for Settings TerminalBlock. */
function mutateLogFromResult(
  command: string,
  result: {
    readonly ok: boolean;
    readonly stdout?: string;
    readonly stderr?: string;
  },
): { readonly command: string; readonly output: string; readonly exitCode: number } {
  const stdout = result.stdout?.trimEnd() ?? "";
  const stderr = result.stderr?.trimEnd() ?? "";
  const output =
    stdout.length > 0 && stderr.length > 0
      ? `${stdout}\n${stderr}`
      : stdout.length > 0
        ? stdout
        : stderr;
  return {
    command,
    output,
    exitCode: result.ok ? 0 : 1,
  };
}

function sessionFromAgentId(
  runtime: Parameters<FaceHandler>[0],
  agentId: string,
): { ok: true } | { ok: false; error: { code: string; message: string } } {
  if (!agentId) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "agentId required" },
    };
  }
  if (!runtime.store.has(agentId)) {
    return {
      ok: false,
      error: { code: "session-not-found", message: sessionNotFoundMessage(agentId) },
    };
  }
  return { ok: true };
}

/** DSH `POST /api/commands/list` — `{ args: { agentId } }`. */
export const commandsList: FaceHandler = async (runtime, _rpcId, payload) => {
  const args = remoteArgs(payload);
  const agentId = String(args.agentId ?? "");
  const session = sessionFromAgentId(runtime, agentId);
  if (!session.ok) return session;
  // Plugin commands are per session (a plugin registers on `session.start`),
  // so the panel has to ask this session's agent rather than a global table.
  const agent = await runtime.resolveAgent(agentId).catch(() => undefined);
  const commands = await listFaceCommandDescriptors(
    runtime.loadSlashRecipes,
    runtime.plugins,
    agent?.pluginCommands?.list(),
  );
  return { ok: true, value: commands };
};

/** DSH `POST /api/commands/execute` — `{ args: { agentId, line } }`. */
export const commandsExecute: FaceHandler = async (runtime, _rpcId, payload) => {
  const args = remoteArgs(payload);
  const agentId = String(args.agentId ?? "");
  const line = String(args.line ?? "");
  const session = sessionFromAgentId(runtime, agentId);
  if (!session.ok) return session;
  const execution = await executeFaceCommand(runtime, agentId, line);
  return { ok: true, value: execution };
};

/** DSH `pluginInventory/list` — global entries + session badge compositions. */
export const pluginInventoryList: FaceHandler = async (runtime) => ({
  ok: true,
  value: {
    entries: listFacePluginInventory(runtime),
    agentPresets: listFaceAgentPresetGroups(runtime),
  },
});

/**
 * Live user-overlay client boot rows for product soft remount (no full HMR).
 * Empty when Host has no overlay or the getter is unwired.
 * Normalizes legacy boot rows missing / stale `?rev=` so soft remount cache-busts.
 */
export const pluginInventoryClientBoot: FaceHandler = async (runtime) => {
  const raw = runtime.clientBootOverlay?.() ?? { rev: "none", entries: [] };
  const entries = raw.entries.map((e) => {
    const rev = e.rev || "0";
    return { ...e, rev, url: ensureClientBootUrlRev(e.url, rev) };
  });
  return { ok: true, value: { rev: raw.rev, entries } };
};

/**
 * Probe managed plugins for newer npm versions.
 * Returns Host cache when warm; `force: true` re-runs.
 * Optional `registry` / `proxy` match Settings install-row (same as `plugin add`).
 * - registry source: `npm view` by install source (miss → `checkFailed`)
 * - local: advisory `npm view` by package id when the id is registry-safe
 *   (miss stays quiet — local-only packages need not be published)
 * - engine / vcs: no network (`updateAvailable: false`)
 */
export const pluginInventoryCheckUpdates: FaceHandler = async (runtime, _rpcId, payload) => {
  const args = remoteArgs(payload);
  const force = args.force === true;
  const registryRaw = String(args.registry ?? "").trim();
  const proxyRaw = String(args.proxy ?? "").trim();
  if (registryRaw && !isHttpUrl(registryRaw)) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "registry must be an http(s) URL" },
    };
  }
  if (proxyRaw && !isHttpUrl(proxyRaw)) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "proxy must be an http(s) URL" },
    };
  }
  const net = normalizeNpmViewNet({
    registry: registryRaw,
    proxy: proxyRaw,
  });
  const rawIds = args.entryIds;
  const entryIds = Array.isArray(rawIds)
    ? rawIds.map((id) => String(id ?? "").trim()).filter(Boolean)
    : undefined;

  // Fast path: UI poll while Host warm probe is still running (same mirror key).
  if (!force) {
    const cached = getPluginUpdateProbeCache(runtime, net);
    if (cached.status === "ready" && !entryIds?.length) {
      return { ok: true, value: cached };
    }
    if (cached.status === "checking" && !entryIds?.length) {
      return { ok: true, value: cached };
    }
  }

  const snapshot = await ensurePluginUpdateProbe(runtime, {
    force,
    ...(entryIds?.length ? { entryIds } : {}),
    ...net,
  });
  return { ok: true, value: snapshot };
};

/** Soft-disable / re-enable a managed (user) plugin in the inventory UI. */
export const pluginInventorySetEnabled: FaceHandler = async (runtime, _rpcId, payload) => {
  const args = remoteArgs(payload);
  const entryId = String(args.entryId ?? "").trim();
  const enabled = args.enabled === true;
  if (!entryId) {
    return { ok: false, error: { code: "invalid-payload", message: "entryId required" } };
  }
  if (entryId.startsWith("mcp:")) {
    const { setFaceMcpServerEnabled } = await import("../settings-credentials.js");
    const result = await setFaceMcpServerEnabled(
      runtime,
      entryId.slice("mcp:".length),
      enabled,
    );
    if (!result.ok) {
      return { ok: false, error: { code: "refused", message: result.error } };
    }
    return { ok: true, value: { entryId, enabled } };
  }
  const before = listFacePluginInventory(runtime).find((e) => e.entryId === entryId);
  const result = setFacePluginInventoryEnabled(runtime, entryId, enabled);
  if (!result.ok) {
    return { ok: false, error: { code: "refused", message: result.error } };
  }
  // Process half applies in-process; client half still needs a page reload.
  await runtime.syncManagedProcessPlugins?.();
  // Community Cordis host halves (WB / OFM / host.mjs) live outside the
  // process-plugin loader — soft-disable must dispose / re-apply them here.
  const hostNames = reloadIdsForEntry(before ?? { entryId });
  let hostHalfNotes: string[] = [];
  if (enabled) {
    hostHalfNotes = await applyCordisHostHalves(runtime, hostNames);
  } else {
    await stopCordisHostHalves(runtime, hostNames);
  }
  return {
    ok: true,
    value: {
      entryId,
      enabled,
      ...(hostHalfNotes.length > 0 ? { hostHalfNotes } : {}),
    },
  };
};

/** Remove a managed user plugin via Host CLI mutate when wired. */
export const pluginInventoryRemove: FaceHandler = async (runtime, _rpcId, payload) => {
  const args = remoteArgs(payload);
  const entryId = String(args.entryId ?? "").trim();
  if (!entryId) {
    return { ok: false, error: { code: "invalid-payload", message: "entryId required" } };
  }
  const entry = listFacePluginInventory(runtime).find((e) => e.entryId === entryId);
  if (!entry) {
    return { ok: false, error: { code: "not-found", message: entryNotFoundMessage(entryId) } };
  }
  if (!entry.managed) {
    return {
      ok: false,
      error: { code: "refused", message: "builtin plugins cannot be removed here" },
    };
  }
  if (isOptionalProductBundle(entryId)) {
    return {
      ok: false,
      error: {
        code: "refused",
        message: "optional product bundle — enable or disable instead of remove",
      },
    };
  }
  if (!runtime.removeUserPlugin) {
    return {
      ok: false,
      error: {
        code: "unavailable",
        message: `Use: xrk-harness plugin remove ${entryId}`,
      },
    };
  }
  const result = await runtime.removeUserPlugin(entryId);
  if (!result.ok) {
    return {
      ok: false,
      error: {
        code: "failed",
        message: result.error ?? `plugin remove failed for ${entryId}`,
      },
    };
  }
  // Refresh boot overlay; orphan soft-disable markers are pruned here too.
  reconcileManagedClientBoot(runtime);
  await runtime.syncManagedProcessPlugins?.();
  await stopCordisHostHalves(runtime, reloadIdsForEntry(entry));
  return { ok: true, value: { entryId, removed: true as const } };
};

/** Reinstall / bump a managed plugin from its inventory source (or name@latest). */
export const pluginInventoryUpdate: FaceHandler = async (runtime, rpcId, payload) => {
  const args = remoteArgs(payload);
  const entryId = String(args.entryId ?? "").trim();
  const requestId = String(args.requestId ?? rpcId).trim() || rpcId;
  const registryRaw = String(args.registry ?? "").trim();
  const proxyRaw = String(args.proxy ?? "").trim();
  if (!entryId) {
    return { ok: false, error: { code: "invalid-payload", message: "entryId required" } };
  }
  if (registryRaw && !isHttpUrl(registryRaw)) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "registry must be an http(s) URL" },
    };
  }
  if (proxyRaw && !isHttpUrl(proxyRaw)) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "proxy must be an http(s) URL" },
    };
  }
  const net = normalizeNpmViewNet({
    registry: registryRaw,
    proxy: proxyRaw,
  });
  const entry = listFacePluginInventory(runtime).find((e) => e.entryId === entryId);
  if (!entry) {
    return { ok: false, error: { code: "not-found", message: entryNotFoundMessage(entryId) } };
  }
  if (!entry.managed) {
    return {
      ok: false,
      error: { code: "refused", message: "builtin plugins cannot be updated here" },
    };
  }
  if (!runtime.updateUserPlugin) {
    const hintParts = ["xrkh plugin add"];
    if (net.registry) hintParts.push("--registry", net.registry);
    if (net.proxy) hintParts.push("--proxy", net.proxy);
    hintParts.push(`${entryId}@latest`);
    return {
      ok: false,
      error: {
        code: "unavailable",
        message: `Use: ${hintParts.join(" ")}`,
      },
    };
  }
  const pluginsDir = resolveManagedPluginsDir(runtime);
  const source = lookupManagedPluginSourceAt(
    pluginsDir,
    entryId,
    entry.moduleName,
  );
  const spec = resolveManagedPluginUpdateSpec(entryId, source);
  const onChunk = (chunk: {
    readonly stream: "stdout" | "stderr";
    readonly text: string;
  }): void => {
    publishRemoteEvent(runtime.bus, "plugin-inventory/install-log", [
      requestId,
      chunk.stream,
      chunk.text,
    ]);
  };
  const mutateOpts = {
    onChunk,
    ...net,
  };
  const result = await runtime.updateUserPlugin(spec, mutateOpts);
  const commandParts = ["xrkh plugin add"];
  if (net.registry) commandParts.push("--registry", net.registry);
  if (net.proxy) commandParts.push("--proxy", net.proxy);
  commandParts.push(spec);
  const log = mutateLogFromResult(commandParts.join(" "), result);
  if (!result.ok) {
    return {
      ok: false,
      error: {
        code: "failed",
        message: result.error ?? `plugin update failed for ${entryId}`,
        details: { ...log },
      },
    };
  }
  // Re-enable after a successful update so the new build is bootable
  // (clear entryId + moduleName aliases via shared soft-disable helper).
  clearSoftDisabledIdsAt(
    pluginsDir,
    entryId,
    entry.moduleName,
  );
  reconcileManagedClientBoot(runtime);
  const reloadIds = reloadIdsForEntry(entry);
  await runtime.syncManagedProcessPlugins?.({
    reloadIds,
  });
  // Cordis / host.mjs half (OFM, WB, …) — same path as inventory reload.
  const hostHalfNotes = await applyCordisHostHalves(runtime, reloadIds);
  // Drop stale →version badges before Settings re-lists.
  void refreshPluginUpdateProbeAfterMutate(runtime, {
    entryIds: reloadIds,
    ...net,
  }).catch(() => {
    /* badge refresh is advisory */
  });
  return {
    ok: true,
    value: {
      entryId,
      updated: true as const,
      ...withHostHalfNotes(log, hostHalfNotes),
    },
  };
};

/**
 * Remount a managed process plugin from disk without reinstalling
 * (Settings “reload” / local edit hot path).
 */
export const pluginInventoryReload: FaceHandler = async (runtime, _rpcId, payload) => {
  const args = remoteArgs(payload);
  const entryId = String(args.entryId ?? "").trim();
  if (!entryId) {
    return { ok: false, error: { code: "invalid-payload", message: "entryId required" } };
  }
  const entry = listFacePluginInventory(runtime).find((e) => e.entryId === entryId);
  if (!entry) {
    return { ok: false, error: { code: "not-found", message: entryNotFoundMessage(entryId) } };
  }
  if (!entry.managed) {
    return {
      ok: false,
      error: { code: "refused", message: "builtin plugins cannot be reloaded here" },
    };
  }
  if (!runtime.syncManagedProcessPlugins) {
    return {
      ok: false,
      error: {
        code: "unavailable",
        message: "Host process-plugin sync is not wired",
      },
    };
  }
  const reloadIds = reloadIdsForEntry(entry);
  await runtime.syncManagedProcessPlugins({
    reloadIds,
  });
  // Remount staged Cordis / host.mjs half when present (no-op if none).
  await stopCordisHostHalves(runtime, reloadIds);
  const hostHalfNotes = await applyCordisHostHalves(runtime, reloadIds);
  return {
    ok: true,
    value: {
      entryId,
      reloaded: true as const,
      ...(hostHalfNotes.length > 0 ? { hostHalfNotes } : {}),
    },
  };
};

/**
 * Install a plugin by CLI-compatible spec (registry name, `name@version`,
 * `github:…`, path). Same Host path as Settings update / `xrkh plugin add`.
 */
export const pluginInventoryInstall: FaceHandler = async (runtime, rpcId, payload) => {
  const args = remoteArgs(payload);
  const spec = String(args.spec ?? "").trim();
  const registryRaw = String(args.registry ?? "").trim();
  const proxyRaw = String(args.proxy ?? "").trim();
  const requestId = String(args.requestId ?? rpcId).trim() || rpcId;
  if (!spec) {
    return { ok: false, error: { code: "invalid-payload", message: "spec required" } };
  }
  if (registryRaw && !isHttpUrl(registryRaw)) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "registry must be an http(s) URL" },
    };
  }
  if (proxyRaw && !isHttpUrl(proxyRaw)) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "proxy must be an http(s) URL" },
    };
  }
  const net = normalizeNpmViewNet({
    registry: registryRaw,
    proxy: proxyRaw,
  });
  if (!runtime.updateUserPlugin) {
    const hintParts = ["xrkh plugin add"];
    if (net.registry) hintParts.push("--registry", net.registry);
    if (net.proxy) hintParts.push("--proxy", net.proxy);
    hintParts.push(spec);
    return {
      ok: false,
      error: {
        code: "unavailable",
        message: `Use: ${hintParts.join(" ")}`,
      },
    };
  }
  const onChunk = (chunk: {
    readonly stream: "stdout" | "stderr";
    readonly text: string;
  }): void => {
    publishRemoteEvent(runtime.bus, "plugin-inventory/install-log", [
      requestId,
      chunk.stream,
      chunk.text,
    ]);
  };
  const mutateOpts = {
    onChunk,
    ...net,
  };
  const result = await runtime.updateUserPlugin(spec, mutateOpts);
  const commandParts = ["xrkh plugin add"];
  if (net.registry) commandParts.push("--registry", net.registry);
  if (net.proxy) commandParts.push("--proxy", net.proxy);
  commandParts.push(spec);
  const command = commandParts.join(" ");
  const log = mutateLogFromResult(command, result);
  if (!result.ok) {
    return {
      ok: false,
      error: {
        code: "failed",
        message: result.error ?? `plugin install failed for ${spec}`,
        details: { ...log },
      },
    };
  }
  reconcileManagedClientBoot(runtime);
  const reloadIds = reloadIdsForInstallSpec(runtime, spec);
  await runtime.syncManagedProcessPlugins?.({
    reloadIds,
  });
  // Disk mutate alone leaves Cordis host half cold — apply when staged.
  const hostHalfNotes = await applyCordisHostHalves(runtime, reloadIds);
  void refreshPluginUpdateProbeAfterMutate(runtime, {
    entryIds: reloadIds,
    ...net,
  }).catch(() => {
    /* badge refresh is advisory */
  });
  return {
    ok: true,
    value: {
      spec,
      installed: true as const,
      ...withHostHalfNotes(log, hostHalfNotes),
    },
  };
};

/** Open the on-disk install folder for a managed plugin (Settings “edit”). */
export const pluginInventoryOpen: FaceHandler = async (runtime, _rpcId, payload) => {
  const args = remoteArgs(payload);
  const entryId = String(args.entryId ?? "").trim();
  if (!entryId) {
    return { ok: false, error: { code: "invalid-payload", message: "entryId required" } };
  }
  const entry = listFacePluginInventory(runtime).find((e) => e.entryId === entryId);
  if (!entry) {
    return { ok: false, error: { code: "not-found", message: entryNotFoundMessage(entryId) } };
  }
  if (!entry.managed) {
    return {
      ok: false,
      error: { code: "refused", message: "builtin plugins cannot be edited here" },
    };
  }
  const dir = resolveManagedPluginDir(runtime, entry.entryId, entry.moduleName);
  if (!dir) {
    return {
      ok: false,
      error: {
        code: "not-found",
        message: `plugin folder not found for ${entryId}`,
      },
    };
  }
  if (runtime.openNativePath) {
    await runtime.openNativePath(dir);
  } else {
    await openNativePath(dir);
  }
  return { ok: true, value: { entryId, opened: true as const } };
};

/** DSH `processChannels/list` — plugin channel contributions + IM vendor stubs. */
export const processChannelsList: FaceHandler = async (runtime) => ({
  ok: true,
  value: buildFaceChannelDiscover(runtime.plugins, {
    imGatewayWired: resolveImGatewayWired(),
  }),
});

/** DSH Typert `messageFeedback/list` — nested `{ ok, value|error }`. */
export const messageFeedbackList: FaceHandler = async (runtime, _rpcId, payload) => {
  const args = remoteArgs(payload);
  return runtime.messageFeedback.list(
    runtime.store,
    String(args.sessionId ?? ""),
  );
};

/** DSH Typert `messageFeedback/put` — create/replace with CAS. */
export const messageFeedbackPut: FaceHandler = async (runtime, _rpcId, payload) => {
  const args = remoteArgs(payload);
  return runtime.messageFeedback.put(runtime.store, {
    sessionId: String(args.sessionId ?? ""),
    messageId: String(args.messageId ?? ""),
    rating: args.rating,
    note: args.note,
    notePresent: Object.prototype.hasOwnProperty.call(args, "note"),
    ifVersion: args.ifVersion,
  });
};

/** DSH Typert `messageFeedback/delete` — retract with CAS. */
export const messageFeedbackDelete: FaceHandler = async (
  runtime,
  _rpcId,
  payload,
) => {
  const args = remoteArgs(payload);
  return runtime.messageFeedback.delete(runtime.store, {
    sessionId: String(args.sessionId ?? ""),
    messageId: String(args.messageId ?? ""),
    ifVersion: args.ifVersion,
  });
};

/** DSH Typert `sessionFeedback/record` — session-level remark (+ optional slice). */
export const sessionFeedbackRecordHandler: FaceHandler = async (
  runtime,
  _rpcId,
  payload,
) => {
  const args = remoteArgs(payload);
  return sessionFeedbackRecord(
    runtime.store,
    {
      sessionId: String(args.sessionId ?? ""),
      text: args.text,
      category: args.category,
    },
    {
      ...(runtime.feedbackSlicesDir !== undefined
        ? { slicesDir: runtime.feedbackSlicesDir }
        : {}),
    },
  );
};
