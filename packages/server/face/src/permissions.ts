/**
 * Face permission presets — DSH permission-presets over session knobs.
 * Projection `permissions` + `/permission` write path; approval `never`
 * rejects residual asks without prompting (DSH user-approval).
 */

import { readSessionEvents, type SessionStore } from "@xrkseek/core-session";
import {
  foldPermissionKnobs,
  type ApprovalPolicy,
  type PermissionKnobState,
  type SandboxMode,
  type SessionEvent,
} from "@xrkseek/protocol";
import {
  AUTO_PERMISSION_PRESET,
  FACE_PERMISSION_PRESETS,
  isFacePermissionPreset,
  isFacePermissionSettingsPreset,
  type FacePermissionPreset,
} from "./face-schema.js";
import type { FacePermissionAutoGate } from "./permission-auto.js";
import type { FaceRuntime } from "./context.js";
import { isChannelWorkspaceId } from "./channel-workspace.js";
import { isLockedFullAccessWorkspaceId } from "./xiangyang-workspace.js";

export const CUSTOM_PERMISSION_PRESET = "custom" as const;

/** @deprecated Prefer {@link AUTO_PERMISSION_PRESET}; DSH alias. */
export const AUTO_PRESET = AUTO_PERMISSION_PRESET;

export interface PermissionPresetSpec {
  readonly sandbox: SandboxMode;
  readonly approval: ApprovalPolicy;
  readonly name: string;
  readonly description: string;
}

/**
 * Fixed execution bundle for Auto (DSH `AUTO_PRESET_SPEC`): full sandbox with
 * `ask` so reviewer denials still surface to the user.
 */
export const AUTO_PRESET_SPEC: PermissionPresetSpec = {
  sandbox: "danger-full-access",
  approval: "ask",
  // DSH product name; Codex status/permission chrome says "Approve for me".
  name: "Auto review",
  description:
    "path=open · shell confine off · per-call Auto Review (denials still ask).",
};

/**
 * User-facing permission line for `/status` and Status chrome (Codex
 * `Workspace (Approve for me)` class — Auto is a whole preset here).
 * Machine id stays `auto` on the snapshot; only the display string is remapped.
 */
export function formatPermissionStatusLabel(permission: string): string {
  if (permission === AUTO_PERMISSION_PRESET) {
    // Codex "Approve for me" + DSH Auto review; explicit no-sandbox / per-call.
    return "Auto review (Approve for me) · no sandbox · per-call review";
  }
  return permission;
}

export interface PermissionSelectOption {
  readonly value: string;
  readonly name: string;
  readonly description?: string;
}

export interface PermissionSelect {
  readonly options: readonly PermissionSelectOption[];
  readonly currentValue: string;
}

/** Same table ids as settings `permission.defaultPreset`. */
export const FACE_PERMISSION_TABLE: Readonly<
  Record<FacePermissionPreset, PermissionPresetSpec>
> = {
  "read-only": {
    sandbox: "read-only",
    approval: "ask",
    name: "read-only",
    description:
      "path=allowlisted · shell confine on · read tools only. Writes, bash, and mutating terminals are denied.",
  },
  "workspace-write": {
    sandbox: "workspace-write",
    approval: "ask",
    name: "workspace-write",
    description:
      "path=allowlisted · shell confine on (Settings → Sandbox Provider). Outside paths need allowlist or overreach approval.",
  },
  "danger-full-access": {
    sandbox: "danger-full-access",
    approval: "never",
    name: "danger-full-access",
    description:
      "path=open · shell confine off · approval never (residual asks reject, no prompt). fs/bash share the open gate; relative paths still resolve under cwd.",
  },
};

/** Resolve a configured table entry or the live Auto bundle. */
export function resolvePermissionPresetSpec(
  name: string,
  autoLive: boolean,
): PermissionPresetSpec | undefined {
  if (isFacePermissionPreset(name)) return FACE_PERMISSION_TABLE[name];
  if (name === AUTO_PERMISSION_PRESET && autoLive) return AUTO_PRESET_SPEC;
  return undefined;
}

function optionOf(name: string): PermissionSelectOption {
  if (name === CUSTOM_PERMISSION_PRESET) {
    return {
      value: CUSTOM_PERMISSION_PRESET,
      name: "Custom",
      description:
        "Current sandbox and approval settings do not match a preset.",
    };
  }
  if (name === AUTO_PERMISSION_PRESET) {
    return {
      value: AUTO_PERMISSION_PRESET,
      name: AUTO_PRESET_SPEC.name,
      description: AUTO_PRESET_SPEC.description,
    };
  }
  const spec = FACE_PERMISSION_TABLE[name as FacePermissionPreset];
  if (!spec) {
    throw new Error(`permission: unknown preset "${name}"`);
  }
  return {
    value: name,
    name: spec.name,
    description: spec.description,
  };
}

function matches(
  spec: PermissionPresetSpec,
  sandbox: SandboxMode,
  approval: ApprovalPolicy,
): boolean {
  return spec.sandbox === sandbox && spec.approval === approval;
}

/**
 * Derive select currentValue from folded knobs + composition defaults.
 * Defaults match a coding harness (workspace-write + ask).
 * `auto` appears in options only while Guardian `registerAuto` is live.
 */
export function derivePermissionSelect(
  state: PermissionKnobState,
  defaults: {
    readonly sandbox?: SandboxMode;
    readonly approval?: ApprovalPolicy;
  } = {},
  options: { readonly autoLive?: boolean } = {},
): PermissionSelect {
  const autoLive = options.autoLive === true;
  const sandbox = state.sandbox ?? defaults.sandbox ?? "workspace-write";
  const approval = state.approval ?? defaults.approval ?? "ask";
  let currentValue: string = CUSTOM_PERMISSION_PRESET;
  if (state.preset !== null) {
    const spec = resolvePermissionPresetSpec(state.preset, autoLive);
    if (spec && matches(spec, sandbox, approval)) currentValue = state.preset;
    // DSH: a stored Auto identity also matches `never` (delegated child pins
    // reviewer denials as final) while sandbox stays danger-full-access.
    if (
      currentValue === CUSTOM_PERMISSION_PRESET &&
      state.preset === AUTO_PERMISSION_PRESET &&
      autoLive &&
      AUTO_PRESET_SPEC.sandbox === sandbox &&
      approval === "never"
    ) {
      currentValue = AUTO_PERMISSION_PRESET;
    }
  }
  if (currentValue === CUSTOM_PERMISSION_PRESET) {
    for (const name of FACE_PERMISSION_PRESETS) {
      if (matches(FACE_PERMISSION_TABLE[name], sandbox, approval)) {
        currentValue = name;
        break;
      }
    }
    if (
      currentValue === CUSTOM_PERMISSION_PRESET &&
      autoLive &&
      matches(AUTO_PRESET_SPEC, sandbox, approval)
    ) {
      currentValue = AUTO_PERMISSION_PRESET;
    }
  }
  const catalog = autoLive
    ? [...FACE_PERMISSION_PRESETS, AUTO_PERMISSION_PRESET]
    : [...FACE_PERMISSION_PRESETS];
  return {
    options: [
      ...catalog.map((n) => optionOf(n)),
      ...(currentValue === CUSTOM_PERMISSION_PRESET
        ? [optionOf(CUSTOM_PERMISSION_PRESET)]
        : []),
    ],
    currentValue,
  };
}

export function permissionSelectFromEvents(
  events: readonly SessionEvent[],
  options: { readonly autoLive?: boolean } = {},
): PermissionSelect {
  return derivePermissionSelect(foldPermissionKnobs(events), {}, options);
}

/** Settings `defaultPreset` for a fresh session (table presets or Auto). */
export type FaceDefaultPermissionPreset =
  | FacePermissionPreset
  | typeof AUTO_PERMISSION_PRESET;

export function defaultPermissionPreset(
  runtime: FaceRuntime,
): FaceDefaultPermissionPreset {
  const viewed = runtime.settingsNamespaces.view(
    "permission",
    { defaultPreset: "workspace-write" },
  );
  const raw = (viewed.value as { defaultPreset?: unknown }).defaultPreset;
  if (raw === AUTO_PERMISSION_PRESET) return AUTO_PERMISSION_PRESET;
  return isFacePermissionPreset(raw) ? raw : "workspace-write";
}

function now(): number {
  return Date.now();
}

function hasAnyKnob(events: readonly SessionEvent[]): boolean {
  return events.some(
    (e) =>
      e.type === "permission/preset" ||
      e.type === "sandbox/mode" ||
      e.type === "approval/policy",
  );
}

/**
 * IM / 向阳空间: only one permission — full access (path open).
 * Upgrades inherited or legacy `workspace-write` pins; **no-op when the durable
 * identity already says full access**, so re-entering this path (fork seed that
 * carries only the preset knob, drag-into-workspace, migrator retry) never
 * appends a second copy of the same knobs.
 *
 * Keying off `foldPermissionKnobs().preset` rather than the derived select is
 * deliberate: a fork seed can hold the preset alone, and `derivePermissionSelect`
 * then reports `custom` (sandbox / approval still at composition defaults) —
 * which would make this re-append every time.
 */
export function ensureOrchestrationFullAccess(
  store: SessionStore,
  sessionId: string,
  options?: { readonly autoGate?: FacePermissionAutoGate },
): void {
  const events = readSessionEvents(store, sessionId);
  if (foldPermissionKnobs(events).preset === "danger-full-access") {
    return;
  }
  const applied = applyPermissionPreset(
    store,
    sessionId,
    "danger-full-access",
    options?.autoGate ? { autoGate: options.autoGate } : undefined,
  );
  if (!applied.ok) throw new Error(applied.message);
}

/**
 * Outsource desks (non-IM channel): Host jails danger-full — rewrite a legacy
 * Settings pin so the Access chip matches enforcement.
 */
export function ensureChannelWorkspaceAccess(
  runtime: FaceRuntime,
  sessionId: string,
): void {
  const wsId = runtime.workspaces.workspaceIdOf(sessionId);
  if (!wsId || isLockedFullAccessWorkspaceId(wsId)) return;
  const wsKind = runtime.workspaces.get(wsId)?.kind;
  if (!isChannelWorkspaceId(wsId, wsKind)) return;
  const events = readSessionEvents(runtime.store, sessionId);
  const autoLive = runtime.permissionAuto?.isLive() === true;
  const current = permissionSelectFromEvents(events, { autoLive }).currentValue;
  if (current !== "danger-full-access" && current !== AUTO_PERMISSION_PRESET) {
    return;
  }
  const applied = applyPermissionPreset(
    runtime.store,
    sessionId,
    "workspace-write",
    { autoGate: runtime.permissionAuto },
  );
  if (!applied.ok) {
    // Best-effort heal — Host jail still clamps even if rewrite fails.
  }
}

/** Pin durable knobs on a fresh session (settings defaultPreset). */
export function pinInitialPermission(
  store: SessionStore,
  sessionId: string,
  preset: FaceDefaultPermissionPreset,
  options?: { readonly autoGate?: FacePermissionAutoGate },
): void {
  const events = readSessionEvents(store, sessionId);
  const knobs = foldPermissionKnobs(events);
  // DSH: a stored Auto identity requires the live integration + admission
  // before the session may publish; never rewrite the seed.
  if (knobs.preset === AUTO_PERMISSION_PRESET) {
    if (options?.autoGate?.isLive() !== true) {
      throw new Error(
        'permission: cannot restore preset "auto" without its active integration',
      );
    }
    options.autoGate.admit();
    return;
  }
  if (hasAnyKnob(events)) return;
  // Settings may default to Auto; Host keeps registerAuto live. Without a live
  // gate (bare Face tests), fall back to Full access (same open path bundle).
  let pinned: FacePermissionPreset | typeof AUTO_PERMISSION_PRESET = preset;
  if (pinned === AUTO_PERMISSION_PRESET) {
    if (options?.autoGate?.isLive() !== true) {
      pinned = "danger-full-access";
    } else {
      const applied = applyPermissionPreset(store, sessionId, AUTO_PERMISSION_PRESET, {
        autoGate: options.autoGate,
      });
      if (!applied.ok) throw new Error(applied.message);
      return;
    }
  }
  const spec = FACE_PERMISSION_TABLE[pinned];
  const ts = now();
  store.append(sessionId, {
    type: "permission/preset",
    ts,
    preset: pinned,
  });
  store.append(sessionId, {
    type: "sandbox/mode",
    ts: ts + 1,
    mode: spec.sandbox,
  });
  store.append(sessionId, {
    type: "approval/policy",
    ts: ts + 2,
    policy: spec.approval,
  });
}

/**
 * Copy parent path/approval knobs onto a child session so pathAccessMode matches.
 * No-op when the child already has knobs. Auto requires a live gate.
 */
export function pinInheritedPermission(
  store: SessionStore,
  parentSessionId: string,
  childSessionId: string,
  options?: { readonly autoGate?: FacePermissionAutoGate },
): void {
  const childEvents = readSessionEvents(store, childSessionId);
  if (hasAnyKnob(childEvents)) return;
  const parent = foldPermissionKnobs(readSessionEvents(store, parentSessionId));
  const ts = now();
  if (parent.preset !== null) {
    if (parent.preset === AUTO_PERMISSION_PRESET) {
      if (options?.autoGate?.isLive() !== true) {
        // Fall back to full-access knobs without Auto identity.
        store.append(childSessionId, {
          type: "permission/preset",
          ts,
          preset: "danger-full-access",
        });
        store.append(childSessionId, {
          type: "sandbox/mode",
          ts: ts + 1,
          mode: "danger-full-access",
        });
        store.append(childSessionId, {
          type: "approval/policy",
          ts: ts + 2,
          policy: parent.approval ?? "never",
        });
        return;
      }
      options.autoGate.admit();
    }
    store.append(childSessionId, {
      type: "permission/preset",
      ts,
      preset: parent.preset,
    });
  }
  if (parent.sandbox !== null) {
    store.append(childSessionId, {
      type: "sandbox/mode",
      ts: ts + 1,
      mode: parent.sandbox,
    });
  }
  if (parent.approval !== null) {
    store.append(childSessionId, {
      type: "approval/policy",
      ts: ts + 2,
      policy: parent.approval,
    });
  }
  // Parent never pinned knobs — leave child for pinInitialPermission.
}

/**
 * Move every live Auto session to Full access (DSH dispose migrateAway).
 * Called while Auto is still catalog-live but admission is already closed.
 */
export function migrateAutoSessionsToFullAccess(
  store: SessionStore,
  autoGate: FacePermissionAutoGate,
  options?: { readonly hasPtyActivity?: () => boolean },
): void {
  for (const sessionId of store.list()) {
    const current = permissionSelectFromEvents(
      readSessionEvents(store, sessionId),
      { autoLive: true },
    ).currentValue;
    if (current !== AUTO_PERMISSION_PRESET) continue;
    applyPermissionPreset(store, sessionId, "danger-full-access", {
      autoGate,
      ...(options?.hasPtyActivity
        ? { hasPtyActivity: options.hasPtyActivity }
        : {}),
    });
  }
}

/**
 * Switch preset: record identity when the derived current value changes, then
 * write each changed knob. Auto and Full access share `danger-full-access`
 * sandbox — the switch still appends `permission/preset` and only the
 * differing `approval/policy` (DSH shared-bundle switch). Selecting the
 * effective preset again appends nothing (Auto admission still runs).
 *
 * Optional `hasPtyActivity` fences sandbox mode changes while **Agent**
 * `terminal_*` PTY sessions are open or spawning (CV DSH terminal-bash
 * `ensureSandboxModeFence` / `@xrkseek/exec-pty` `sandboxModeChangeBlockedMessage`).
 * Sidebar user terminals are independent and must not be reported here.
 */
export function applyPermissionPreset(
  store: SessionStore,
  sessionId: string,
  name: string,
  options?: {
    readonly hasPtyActivity?: () => boolean;
    readonly autoGate?: FacePermissionAutoGate;
  },
):
  | { readonly ok: true; readonly changed: boolean }
  | { readonly ok: false; readonly message: string } {
  const autoLive = options?.autoGate?.isLive() === true;
  const catalog = options?.autoGate?.catalogNames() ?? FACE_PERMISSION_PRESETS;
  const spec = resolvePermissionPresetSpec(name, autoLive);
  if (!spec) {
    return {
      ok: false,
      message: `unknown preset "${name}" (available: ${catalog.join(", ")})`,
    };
  }
  if (name === AUTO_PERMISSION_PRESET) {
    try {
      options?.autoGate?.admit();
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }
  const events = readSessionEvents(store, sessionId);
  const current = permissionSelectFromEvents(events, { autoLive }).currentValue;
  const knobs = foldPermissionKnobs(events);
  // Effective knobs (composition defaults) — same basis as derivePermissionSelect.
  const effectiveSandbox =
    knobs.sandbox ?? FACE_PERMISSION_TABLE["workspace-write"].sandbox;
  const effectiveApproval = knobs.approval ?? "ask";
  if (
    effectiveSandbox !== spec.sandbox &&
    options?.hasPtyActivity?.() === true
  ) {
    return {
      ok: false,
      message: `cannot change sandbox mode from "${effectiveSandbox}" to "${spec.sandbox}" while Agent terminal_* sessions are open or being created; wait for creation to settle and close them first`,
    };
  }
  // DSH: identity tracks derived current, not the raw last preset event — so
  // Auto↔Full (shared sandbox) still records the new selection.
  let changed = false;
  const ts = now();
  if (current !== name) {
    store.append(sessionId, {
      type: "permission/preset",
      ts,
      preset: name,
    });
    changed = true;
  }
  if (effectiveSandbox !== spec.sandbox) {
    store.append(sessionId, {
      type: "sandbox/mode",
      ts: ts + 1,
      mode: spec.sandbox,
    });
    changed = true;
  }
  if (effectiveApproval !== spec.approval) {
    store.append(sessionId, {
      type: "approval/policy",
      ts: ts + 2,
      policy: spec.approval,
    });
    changed = true;
  }
  return { ok: true, changed };
}

/**
 * Settings `permission.defaultPreset` is `applies: live`. Push the new default
 * onto sessions still on the previous default (not manually customized via
 * Access / `/permission`). Fs / shell / approval gates read knobs live — no
 * agent invalidate required for the path open/allowlisted flip.
 */
export async function applyLivePermissionDefaultPreset(
  runtime: FaceRuntime,
  previousUser: unknown,
  nextValue: unknown,
): Promise<void> {
  const nextRaw =
    nextValue && typeof nextValue === "object"
      ? (nextValue as { defaultPreset?: unknown }).defaultPreset
      : undefined;
  if (!isFacePermissionSettingsPreset(nextRaw)) return;
  if (
    nextRaw === AUTO_PERMISSION_PRESET &&
    runtime.permissionAuto.isLive() !== true
  ) {
    return;
  }
  const prevRaw =
    previousUser && typeof previousUser === "object"
      ? (previousUser as { defaultPreset?: unknown }).defaultPreset
      : undefined;
  const previousPreset: FaceDefaultPermissionPreset =
    isFacePermissionSettingsPreset(prevRaw) ? prevRaw : "workspace-write";
  if (previousPreset === nextRaw) return;

  const autoLive = runtime.permissionAuto.isLive() === true;
  for (const sessionId of runtime.store.list()) {
    const wsId = runtime.workspaces.workspaceIdOf(sessionId);
    // 向阳 / IM keep locked full access — Settings default is coding only.
    if (isLockedFullAccessWorkspaceId(wsId)) {
      continue;
    }
    // Outsource desks stay on workspace-write; do not chase Settings danger-full.
    const wsKind = wsId ? runtime.workspaces.get(wsId)?.kind : undefined;
    if (wsId && isChannelWorkspaceId(wsId, wsKind)) {
      continue;
    }
    const current = permissionSelectFromEvents(
      readSessionEvents(runtime.store, sessionId),
      { autoLive },
    ).currentValue;
    if (current !== previousPreset) continue;
    applyPermissionPreset(runtime.store, sessionId, nextRaw, {
      ...(runtime.hasPtyActivity
        ? { hasPtyActivity: () => runtime.hasPtyActivity!() }
        : {}),
      autoGate: runtime.permissionAuto,
    });
  }
}
