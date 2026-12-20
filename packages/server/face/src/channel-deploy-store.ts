/**
 * Persist DeployManifest per channel workspace under `{XRK_HOME}/channel-deploys/`.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { sanitizeExtraWritableRoots } from "@xrkseek/server-config";
import {
  buildDeployManifest,
  CHANNEL_SEED_SPECS,
  channelSeedSpec,
  type ChannelDeployManifest,
  type ChannelToolSurfaceId,
} from "./channel-workspace.js";
import type { InjectProfileId } from "@xrkseek/workspace";

function dir(productHome: string): string {
  return path.join(path.resolve(productHome), "channel-deploys");
}

function fileFor(productHome: string, workspaceId: string): string {
  const id = workspaceId.trim().replace(/[^A-Za-z0-9._-]+/g, "_");
  return path.join(dir(productHome), `${id}.json`);
}

export function readChannelDeploy(
  productHome: string,
  workspaceId: string,
): ChannelDeployManifest | undefined {
  const seed = channelSeedSpec(workspaceId);
  const file = fileFor(productHome, workspaceId);
  if (existsSync(file)) {
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as ChannelDeployManifest;
      if (raw?.version === 1 && raw.workspaceId) return raw;
    } catch {
      /* fall through */
    }
  }
  return seed ? buildDeployManifest(seed) : undefined;
}

export function writeChannelDeploy(
  productHome: string,
  manifest: ChannelDeployManifest,
): void {
  mkdirSync(dir(productHome), { recursive: true });
  writeFileSync(
    fileFor(productHome, manifest.workspaceId),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
}

/**
 * Drop one desk's persisted DeployManifest (workspace.delete cleanup).
 * Only removes the file; built-in seeds still fall back to their spec in
 * {@link readChannelDeploy} until re-minted.
 */
export function deleteChannelDeploy(
  productHome: string,
  workspaceId: string,
): void {
  try {
    rmSync(fileFor(productHome, workspaceId), { force: true });
  } catch {
    /* best effort — missing file is fine */
  }
}

/** Ensure seed manifests exist on disk (idempotent). */
export function ensureSeedDeploys(productHome: string): void {
  for (const seed of CHANNEL_SEED_SPECS) {
    const file = fileFor(productHome, seed.workspaceId);
    if (existsSync(file)) continue;
    writeChannelDeploy(productHome, buildDeployManifest(seed));
  }
}

export function patchChannelDeploy(
  productHome: string,
  workspaceId: string,
  patch: {
    readonly members?: readonly string[];
    readonly toolSurface?: ChannelToolSurfaceId;
    readonly injectProfile?: InjectProfileId;
    readonly bridges?: ChannelDeployManifest["bridges"];
    readonly hang?: ChannelDeployManifest["hang"];
    readonly title?: string;
    readonly tools?: ChannelDeployManifest["tools"] | null;
    /** `[]` clears the desk-level whitelist (field dropped from the manifest). */
    readonly extraWritableRoots?: readonly string[];
  },
): ChannelDeployManifest | undefined {
  const prev = readChannelDeploy(productHome, workspaceId);
  if (!prev) return undefined;
  const { extraWritableRoots: prevRoots, ...prevBase } = prev;
  const roots = sanitizeExtraWritableRoots(
    patch.extraWritableRoots ?? prevRoots ?? [],
  );
  const base: ChannelDeployManifest = {
    ...prevBase,
    ...(patch.members ? { members: [...patch.members] } : {}),
    ...(patch.toolSurface ? { toolSurface: patch.toolSurface } : {}),
    ...(patch.injectProfile ? { injectProfile: patch.injectProfile } : {}),
    ...(patch.bridges ? { bridges: [...patch.bridges] } : {}),
    ...(patch.hang ? { hang: patch.hang } : {}),
    ...(patch.title?.trim() ? { title: patch.title.trim() } : {}),
    ...(roots.length > 0 ? { extraWritableRoots: roots } : {}),
  };
  if (patch.tools === null) {
    const { tools: _drop, ...rest } = base;
    void _drop;
    writeChannelDeploy(productHome, rest);
    return rest;
  }
  const next: ChannelDeployManifest = {
    ...base,
    ...(patch.tools ? { tools: patch.tools } : {}),
  };
  writeChannelDeploy(productHome, next);
  return next;
}
