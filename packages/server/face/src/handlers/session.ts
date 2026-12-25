import {
  AdmitNotPendingError,
  listPendingAdmits,
  readSessionEvents,
  releaseSessionResident,
  sessionEventCount,
  sessionHintsBlank,
  sessionListHints,
  truncateSession,
  withdrawAdmit,
} from "@xrkseek/core-session";
import {
  ensureSessionHotWritable,
  pruneExcessBlankSessions,
  wipeDurableSession,
  wipeDurableSubtree,
} from "../session-subtree.js";
import { resetFaceStateAfterLogCut } from "../log-cut-reset.js";
import {
  type AgentCancelCause,
  type MessageContent,
  type SessionEvent,
  flattenText,
  parseTurnEndCancelCause,
} from "@xrkseek/protocol";
import {
  FACE_AGENT_PRESET_IDS,
  canonicalAgentPresetId,
} from "../presets-catalog.js";
import { isAgentTeamSpawnRole } from "../agent-team-roles.js";
import {
  appearanceLookWire,
  effectiveMemberBasePreset,
} from "../agent-roster-store.js";
import { deliverPeerCollabStopHandoffs } from "../peer-collab-handoff.js";
import { formatPeerCollabStopNotice } from "../session-thread-message.js";
import {
  publishSessionThreads,
  sessionIdsOnThread,
} from "../session-thread-publish.js";
import { isPlaceholderThread } from "../session-thread-store.js";
import {
  queueItemNotFoundMessage,
  sessionNotFoundMessage,
} from "../face-error-text.js";
import { dressingFromPresence } from "../presence-dressing.js";
import { channelLeadBallFromPresence } from "../channel-lead-dressing.js";
import { toWireHistoryEntry, collectToolCallArgsForPage, routeFromRequestHeader } from "../adapt/index.js";
import { rewritePendingAdmit } from "../update-queue-rewrite.js";
  import {
    clampHistoryMaxMessages,
    dropSupersededStreamDeltas,
    paginateSessionHistory,
    trimHistoryPageToWireBudget,
  } from "../adapt/history-paginate.js";
import { tryFaceSlashCommand } from "../slash.js";
import { SessionTitleInvalidError } from "../projections/index.js";
import { parseSearchQuery, searchSessions } from "../session-search.js";
import {
  parseEventWindowPayload,
  readSessionEventWindow,
} from "../session-event-window.js";
import {
  IM_AGENT_PRESET_ID,
  IM_WORKSPACE_ID,
  isBuiltInChannelId,
  isChannelWorkspaceId,
} from "../im-workspace.js";
import { channelSeedSpec } from "../channel-workspace.js";
import { readChannelDeploy } from "../channel-deploy-store.js";
import { wearableChannelProblem } from "../channel-predicates.js";
import { toolSurfaceProfile } from "../tool-surface-profile.js";
import { resolveHarnessHome } from "../settings-document.js";
import { ensureImWorkspace } from "../im-workspace-ensure.js";
import {
  QICHUANG_AGENT_PRESET_ID,
  XIANGYANG_WORKSPACE_ID,
  isLockedFullAccessWorkspaceId,
} from "../xiangyang-workspace.js";
import {
  durablePromptContent,
  hasPromptContent,
  sessionImageStartIndex,
  type PromptWirePart,
} from "../durable-prompt.js";
import {
  isInternalFaceRpc,
  maybePrefixDelegatedChildContent,
  parseSeatChannel,
} from "../seat-channel.js";
import {
  buildAdmitSpeechSource,
  threadStopHandoffSource,
} from "../message-source.js";
import {
  markSessionHumanSpoke,
  readSessionOpener,
  rememberSessionOpener,
} from "../session-opener.js";
import {
  resolvePaintSeatMemberId,
  resolveSpawnInheritMemberId,
} from "../agent-home-boundary.js";
import { contentPartsToText, isTurnRunning } from "../external-agent-runtime.js";
import { asRecord, type FaceHandler } from "./types.js";
import { killLiveSessionJobs } from "./job.js";
import { publishSessionAdded } from "./session-added.js";
import { publishWorkspaceChanged } from "../workspace-member-look.js";
import {
  createListWorkSlice,
  maybeYieldListWork,
  throwIfListCancelled,
} from "../list-work-slice.js";
import {
  defaultPermissionPreset,
  ensureChannelWorkspaceAccess,
  ensureOrchestrationFullAccess,
  pinInheritedPermission,
  pinInitialPermission,
} from "../permissions.js";
import { resolveDefaultAgentPreset } from "../settings-document.js";
import {
  effectiveSessionAgentPreset,
  pinSessionAgentPreset,
} from "../session-agent-preset.js";
import {
  modelSelectionFromPrefix,
  prefixHasImageContent,
  resolveForkCut,
} from "../fork-cut.js";
import {
  buildFaceModelCatalog,
  pinInheritedSessionModel,
  resolveSessionModelSelection,
  stripUnsupportedEffort,
  selectionRoutable,
} from "../model-catalog.js";
import { reserveModelSessionSlot } from "../model-session-cap.js";
import { selectSessionModel } from "../select-session-model.js";
import { persistWorkspaceDoc } from "../workspace-store.js";
import {
  resolveParentWorkspaceAttach,
  resolveSessionCwd,
  setSessionWorkingDirectory,
} from "../session-cwd.js";
import { canvasWorkspaceIdForSession } from "../canvas-tools.js";
import {
  listProjectionIdentityFromHints,
  lowestCheckpointSeq,
} from "../projections/list-checkpoint-cache.js";
import {
  historyPageIncludesProjections,
  sessionListProjectionKeys,
  sessionHistoryTailProjectionKeys,
  snapshotWireBlock,
} from "../projections/snapshot-keys.js";
import { buildSessionStatusSnapshot } from "../session-status.js";
import { buildRolloutTraceState } from "../rollout-trace.js";
import { resolveSessionInjectProfile } from "../resolve-inject-profile.js";
import type { FaceRuntime } from "../context.js";

/**
 * Bounded join for sessionCancel's drain teardown. The drain latch keeps its
 * entry past this budget and re-arms on the next wake, so this is purely a
 * UI/RPC responsiveness limit — never a "drop the queue" deadline.
 */
const SESSION_CANCEL_JOIN_MS = 3_000;

export const sessionCreate: FaceHandler = async (runtime, _rpcId, payload) => {
  const p = asRecord(payload);
  const agentPreset =
    typeof p.agentPreset === "string" ? p.agentPreset : undefined;
  if (agentPreset && !FACE_AGENT_PRESET_IDS.has(agentPreset)) {
    return {
      ok: false,
      error: {
        code: "agent-preset-not-found",
        message: `unknown agentPreset: ${agentPreset}`,
      },
    };
  }
  const parentSessionId =
    typeof p.parentSessionId === "string" ? p.parentSessionId.trim() : "";
  if (parentSessionId) {
    if (!runtime.store.has(parentSessionId)) {
      return {
        ok: false,
        error: { code: "session-not-found", message: sessionNotFoundMessage(parentSessionId) },
      };
    }
  }

  // Wear target validation: a child may only wear a user outsource desk with a
  // live DeployManifest (same predicate as the subagent tool) — never a
  // protocol reserve / IM / unknown id.
  const channelWorkspaceIdEarly =
    typeof p.channelWorkspaceId === "string" ? p.channelWorkspaceId.trim() : "";
  if (channelWorkspaceIdEarly) {
    const wearProblem = wearableChannelProblem(runtime, channelWorkspaceIdEarly);
    if (wearProblem) {
      return {
        ok: false,
        error: { code: "invalid-payload", message: wearProblem },
      };
    }
  }

  // Materialize channel seeds when something attaches (IM still gateway-lazy).
  if (typeof p.workspaceId === "string") {
    const want = p.workspaceId.trim();
    if (want === IM_WORKSPACE_ID) {
      await ensureImWorkspace(runtime);
    } else if (isBuiltInChannelId(want)) {
      const { ensureChannelSeeds } = await import("../channel-workspace-ensure.js");
      await ensureChannelSeeds(runtime);
    }
  }

  const inheritParent =
    parentSessionId && !p.workspaceId && !p.cwd
      ? resolveParentWorkspaceAttach(runtime, parentSessionId)
      : undefined;
  const attach = runtime.workspaces.resolveAttachTarget({
    ...(typeof p.workspaceId === "string"
      ? { workspaceId: p.workspaceId.trim() }
      : {}),
    ...(typeof p.cwd === "string"
      ? { cwd: p.cwd.trim() }
      : inheritParent
        ? inheritParent
        : {}),
  });
  if ("error" in attach) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: attach.error },
    };
  }
  // Top-level identity (no parent): validate before minting a session.
  const identityMemberIdEarly =
    !parentSessionId && typeof p.memberId === "string"
      ? p.memberId.trim()
      : "";
  if (identityMemberIdEarly) {
    const homeWsId = attach.workspaceId?.trim() ?? "";
    const homeRow = homeWsId ? runtime.workspaces.get(homeWsId) : undefined;
    if (
      !homeRow ||
      homeRow.kind !== "agent-home" ||
      homeRow.boundMemberId !== identityMemberIdEarly
    ) {
      return {
        ok: false,
        error: {
          code: "invalid-payload",
          message:
            "identity session requires workspaceId of that member's agent-home",
        },
      };
    }
    const home = runtime.agentRoster.findHome(identityMemberIdEarly);
    const member = home
      ? runtime.agentRoster.get(home.rosterWorkspaceId, identityMemberIdEarly)
      : undefined;
    if (!member) {
      return {
        ok: false,
        error: {
          code: "invalid-payload",
          message: `unknown memberId: ${identityMemberIdEarly}`,
        },
      };
    }
    if (!member.ready) {
      return {
        ok: false,
        error: {
          code: "invalid-payload",
          message: `member ${identityMemberIdEarly} is not ready`,
        },
      };
    }
  }
  const requestedId =
    typeof p.sessionId === "string" && p.sessionId.trim()
      ? p.sessionId.trim()
      : "";
  const inheritFromEarly =
    typeof p.inheritFrom === "string" ? p.inheritFrom.trim() : "";
  const routeSource =
    parentSessionId ||
    (inheritFromEarly && inheritFromEarly !== requestedId
      ? inheritFromEarly
      : "");
  // Explicit provider/model (subagent child route) wins over parent inherit
  // so the cap reserves the route the session will actually use.
  const pinProvider =
    typeof p.provider === "string" ? p.provider.trim() : "";
  const pinModel = typeof p.model === "string" ? p.model.trim() : "";
  const pinEffort =
    typeof p.reasoningEffort === "string" ? p.reasoningEffort.trim() : "";
  const predictedRoute =
    pinProvider && pinModel
      ? {
          provider: pinProvider,
          model: pinModel,
          ...(pinEffort ? { reasoningEffort: pinEffort } : {}),
        }
      : routeSource
        ? resolveSessionModelSelection(runtime, routeSource)
        : resolveSessionModelSelection(runtime, "");
  const reuseExisting = Boolean(requestedId && runtime.store.has(requestedId));
  const slot = reserveModelSessionSlot(runtime, predictedRoute, {
    ...(reuseExisting ? { excludeSessionId: requestedId } : {}),
    ...(agentPreset ? { agentPreset } : {}),
  });
  if (!slot.ok) {
    return {
      ok: false,
      error: {
        code: "model-session-cap",
        message: slot.problem,
        details: { ...slot.details },
      },
    };
  }
  let sessionId: string;
  try {
    sessionId = requestedId
      ? runtime.ensureSession(requestedId)
      : runtime.ensureSession();
  } catch (err) {
    slot.release();
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message: err instanceof Error ? err.message : String(err),
      },
    };
  }
  runtime.watchSession(sessionId);
  runtime.sessionCwds.set(
    sessionId,
    inheritParent
      ? resolveSessionCwd(runtime, parentSessionId)
      : attach.cwd,
  );
  void runtime.invalidateAgent?.(sessionId);
  const workspace =
    attach.workspaceId === undefined
      ? undefined
      : runtime.workspaces.attachSession(sessionId, attach.workspaceId);
  // 向阳空间 locks 奇创; channel sandboxes lock DeployManifest tool surface;
  // Agent-home identity: roster basePreset only — ignore client agentPreset picker.
  // Coding project desks alone may pick / escalate PI→Harness.
  const attachWs = attach.workspaceId;
  const attachKind = attachWs
    ? runtime.workspaces.get(attachWs)?.kind
    : undefined;
  if (attachWs === XIANGYANG_WORKSPACE_ID) {
    pinSessionAgentPreset(runtime, sessionId, QICHUANG_AGENT_PRESET_ID);
  } else if (attachWs && isChannelWorkspaceId(attachWs, attachKind)) {
    const seed = channelSeedSpec(attachWs);
    // User sandboxes: DeployManifest toolSurface → profile badge (custom
    // allowlists need harness catalog before trim). Seeds keep their pin.
    const deploy = !seed
      ? readChannelDeploy(resolveHarnessHome(runtime), attachWs)
      : undefined;
    const fromDeploy = deploy?.toolSurface
      ? toolSurfaceProfile(deploy.toolSurface).preferPreset
      : undefined;
    pinSessionAgentPreset(
      runtime,
      sessionId,
      seed?.agentPreset ?? fromDeploy ?? IM_AGENT_PRESET_ID,
    );
  } else if (identityMemberIdEarly) {
    const home = runtime.agentRoster.findHome(identityMemberIdEarly);
    const member = home
      ? runtime.agentRoster.get(home.rosterWorkspaceId, identityMemberIdEarly)
      : undefined;
    pinSessionAgentPreset(
      runtime,
      sessionId,
      effectiveMemberBasePreset(member),
    );
  } else if (agentPreset) {
    pinSessionAgentPreset(
      runtime,
      sessionId,
      canonicalAgentPresetId(agentPreset),
    );
  } else {
    const parentPreset = parentSessionId
      ? runtime.sessionAgentPresets.get(parentSessionId)
      : undefined;
    pinSessionAgentPreset(
      runtime,
      sessionId,
      parentPreset ??
        canonicalAgentPresetId(resolveDefaultAgentPreset(runtime)),
    );
  }

  // New Session inherits the source's *effective* route (pin or default
  // resolution), so Status and the composer agree. In-memory only — not
  // `session-models.json`. Unknown source: leave the default chain. A
  // subagent parent below still wins as the nearer relation.
  const inheritFrom =
    typeof p.inheritFrom === "string" ? p.inheritFrom.trim() : "";
  if (inheritFrom && inheritFrom !== sessionId) {
    pinInheritedSessionModel(runtime, inheritFrom, sessionId);
    rememberSessionOpener(runtime, sessionId, inheritFrom);
  }

  if (parentSessionId) {
    // Never re-parent an existing child: attach() throws on a parent mismatch
    // and the create catch would wipe the existing session. Refuse up front.
    const existingLink = runtime.subagents.getByChild(sessionId);
    if (existingLink && existingLink.parentSessionId !== parentSessionId) {
      if (!reuseExisting) {
        await wipeDurableSession(runtime, sessionId, {
          persistWorkspace: true,
          reclaim: false,
          publishSets: true,
        }).catch(() => undefined);
      }
      slot.release();
      return {
        ok: false,
        error: {
          code: "subagent-parent-conflict",
          message:
            `Session ${sessionId} already belongs to subagent parent ${existingLink.parentSessionId}; cannot re-parent under ${parentSessionId}.`,
          details: {
            sessionId,
            parentSessionId,
            existingParentSessionId: existingLink.parentSessionId,
          },
        },
      };
    }
    // Freeze the parent's effective route. Resolution is total, so a parent
    // that never picked still pins what it was actually on.
    pinInheritedSessionModel(runtime, parentSessionId, sessionId);
    rememberSessionOpener(runtime, sessionId, parentSessionId);
    const label =
      typeof p.label === "string" && p.label.trim()
        ? p.label.trim()
        : "subagent";
    const memberId =
      typeof p.memberId === "string" ? p.memberId.trim() : "";
    const channelWorkspaceId =
      typeof p.channelWorkspaceId === "string"
        ? p.channelWorkspaceId.trim()
        : "";
    const memberRosterWs =
      typeof p.workspaceId === "string" && p.workspaceId.trim()
        ? p.workspaceId.trim()
        : canvasWorkspaceIdForSession(runtime, parentSessionId);
    const member = memberId
      ? runtime.agentRoster.get(memberRosterWs, memberId)
      : undefined;
    const channelTitle = channelWorkspaceId
      ? runtime.workspaces.get(channelWorkspaceId)?.title?.trim()
      : undefined;
    const childLabel = label || member?.name || channelTitle || "subagent";
    runtime.subagents.attach({
      parentSessionId,
      childSessionId: sessionId,
      mode: p.mode === "one-shot" ? "one-shot" : "continuable",
      // Task label for bubble/sidebar; memberId / channelWorkspaceId carry identity.
      label: childLabel,
      ...(isAgentTeamSpawnRole(p.role)
        ? { role: p.role }
        : member?.role && member.role !== "default"
          ? { role: member.role }
          : {}),
      ...(member
        ? {
            memberId: member.id,
            inject: member.inject,
            appearance: appearanceLookWire(
              member.appearance,
              dressingFromPresence(
                runtime.settingsNamespaces.view("ui-presence").value as Record<string, unknown>,
              ).stickers,
            ),
            ...(member.tools ? { tools: member.tools } : {}),
          }
        : {}),
      ...(channelWorkspaceId && !member
        ? {
            channelWorkspaceId,
            // Wear: stamp 外包负责人 look (not cream blob fallback).
            appearance: channelLeadBallFromPresence(
              runtime.settingsNamespaces.view("ui-presence").value as Record<
                string,
                unknown
              >,
              channelWorkspaceId,
              dressingFromPresence(
                runtime.settingsNamespaces.view("ui-presence").value as Record<
                  string,
                  unknown
                >,
              ).stickers,
            ),
          }
        : {}),
    });
    // Delegated children skip human-message fallback (avoid spawn chrome
    // titles). Seed from the create label so the sidebar is not `sess_*`.
    if (childLabel && childLabel !== "subagent") {
      runtime.titles.seedFallbackTitle(sessionId, childLabel);
    }
    runtime.sessionThreads.unbind(
      canvasWorkspaceIdForSession(runtime, parentSessionId),
      sessionId,
    );
  } else if (identityMemberIdEarly && attach.workspaceId) {
    runtime.sessionIdentities.bind({
      sessionId,
      memberId: identityMemberIdEarly,
      workspaceId: attach.workspaceId,
    });
  } else if (!parentSessionId && attach.workspaceId) {
    // Top-level blank on 干员家 without memberId (cron-style / Host attach):
    // bind boundMember so Status + seat_identity never fall through to 经理.
    const homeRow = runtime.workspaces.get(attach.workspaceId);
    const homeBound =
      homeRow?.kind === "agent-home"
        ? homeRow.boundMemberId?.trim() ?? ""
        : "";
    if (homeBound) {
      runtime.sessionIdentities.bind({
        sessionId,
        memberId: homeBound,
        workspaceId: attach.workspaceId,
      });
    }
  }
  const bound =
    runtime.sessionAgentPresets.get(sessionId) ?? agentPreset;
  try {
    if (parentSessionId) {
      pinInheritedPermission(
        runtime.store,
        parentSessionId,
        sessionId,
        { autoGate: runtime.permissionAuto },
      );
      runtime.pathAllowlist.inherit(sessionId, parentSessionId);
      runtime.pathAllowlist.hydrate(runtime.store, parentSessionId);
    }
    runtime.pathAllowlist.hydrate(runtime.store, sessionId);
    // Settings permission.defaultPreset applies to coding desks.
    // Only 向阳 / IM pin locked full access (path open). Other channel sandboxes
    // pin workspace-write so the Access chip matches Host jail (never inherit
    // Settings danger-full and then lie about confinement).
    // Must run after inherit — pinInitialPermission no-ops when knobs exist.
    if (isLockedFullAccessWorkspaceId(attachWs)) {
      ensureOrchestrationFullAccess(runtime.store, sessionId, {
        autoGate: runtime.permissionAuto,
      });
    } else if (
      attachWs &&
      isChannelWorkspaceId(attachWs, attachKind)
    ) {
      pinInitialPermission(runtime.store, sessionId, "workspace-write", {
        autoGate: runtime.permissionAuto,
      });
    } else {
      pinInitialPermission(
        runtime.store,
        sessionId,
        defaultPermissionPreset(runtime),
        { autoGate: runtime.permissionAuto },
      );
    }
  } catch (err) {
    // attachSession / subagents.attach already ran — partial store.delete left
    // membership + order ghosts (H-membership). Full wipe matches discard.
    await wipeDurableSession(runtime, sessionId, {
      persistWorkspace: true,
      reclaim: false,
      publishSets: true,
    }).catch(() => undefined);
    slot.release();
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message: err instanceof Error ? err.message : String(err),
      },
    };
  }
  // Pin the reserved route when callers named it (or nothing inherited yet)
  // so Status / occupancy match the slot we held. Inherited routes strip
  // unsupported effort; an explicit create pin keeps effort so a later
  // selectSessionModel / applySubagentModelOverride can hard-refuse typos.
  if (pinProvider && pinModel) {
    const pinned = {
      provider: pinProvider,
      model: pinModel,
      ...(pinEffort ? { reasoningEffort: pinEffort } : {}),
    };
    runtime.sessionModels.set(
      sessionId,
      pinEffort ? pinned : stripUnsupportedEffort(runtime, pinned),
    );
  } else if (!runtime.sessionModels.has(sessionId)) {
    runtime.sessionModels.set(
      sessionId,
      stripUnsupportedEffort(runtime, predictedRoute),
    );
  }
  // planModeDefault / auto-commit removed — product plan mode retired.
  publishSessionAdded(runtime, sessionId);
  if (workspace) {
    publishWorkspaceChanged(runtime, workspace);
  }
  // Debounced — create must not wait on workspaces.json I/O (perf create path).
  void persistWorkspaceDoc(runtime, runtime.workspaces).catch(() => {
    /* best-effort durable membership */
  });
  // Only when New Session skipped blank reuse on a *live* chat (client passes
  // inheritFrom of a non-blank row). Ghost / blank inherit and plain creates
  // must not wipe sibling blanks — tests and multi-blank fixtures rely on that.
  // Boot `pruneExcessBlankSessions` still heals historical dirt.
  if (
    !parentSessionId
    && attach.workspaceId
    && inheritFrom
    && inheritFrom !== sessionId
    && runtime.store.has(inheritFrom)
    && !sessionHintsBlank(sessionListHints(runtime.store, inheritFrom))
  ) {
    await pruneExcessBlankSessions(runtime, {
      keepSessionId: sessionId,
      workspaceId: attach.workspaceId,
    }).catch(() => undefined);
  }
  // Live session now counts in occupancy — drop the pending credit.
  slot.release();
  return {
    ok: true,
    value: {
      sessionId,
      ...(bound ? { agentPreset: bound } : {}),
    },
  };
};

export const sessionList: FaceHandler = async (runtime) => {
  // Prefer hydrated cold titles when the slim cache lands within a short
  // budget; never block splash for multi-MB legacy parse (migrate on flush).
  // Warm lists skip the timer entirely once hydrate has finished.
  if (!runtime.listProjectionCache.isHydrated()) {
    await Promise.race([
      runtime.listProjectionCache.whenHydrated(),
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 75);
        (timer as { unref?: () => void }).unref?.();
      }),
    ]);
  }
  const slice = createListWorkSlice(
    runtime.listWorkSliceMs === undefined
      ? undefined
      : { sliceMs: runtime.listWorkSliceMs },
  );
  const sessionIds = runtime.store.list();
  const items: Array<Record<string, unknown>> = [];
  for (const sessionId of sessionIds) {
    throwIfListCancelled(slice.signal);
    try {
      const hints = runtime.store.listHints?.(sessionId);
      const loaded = runtime.store.isLoaded?.(sessionId) ?? true;
      // Pure read: never append here. Title backfill for old hot logs lives in
      // `legacy-patches/title-backfill-hot` (boot) and prompt/open write paths.
      const snap =
        hints !== undefined && !loaded
          ? (() => {
              const identity = listProjectionIdentityFromHints(hints);
              return (
                runtime.listProjectionCache.cachedSnapshot(
                  sessionId,
                  runtime.projections,
                  identity,
                )
                ?? runtime.listProjectionCache.cachedPredecessorTitle(
                  sessionId,
                  runtime.projections,
                  identity,
                )
              );
            })()
          : runtime.projections.snapshot(sessionId, {
              keys: [...sessionListProjectionKeys(runtime.projections)],
            });
      const meta = snap?.values.sessionListMetadata;
      const blank =
        meta?.blank ??
        !(hints?.hasTurnStart === true || hints?.hasCommandRun === true);
      const lastPromptAt = meta?.lastPromptAt ?? null;
      const updatedAt = Math.max(hints?.lastEventTs ?? 0, lastPromptAt ?? 0);
      const cwd = resolveSessionCwd(runtime, sessionId);
      const wsId = runtime.workspaces.workspaceIdOf(sessionId);
      const wsRow = wsId ? runtime.workspaces.get(wsId) : undefined;
      const agentPreset = effectiveSessionAgentPreset(runtime, sessionId);
      const injectProfile = resolveSessionInjectProfile(runtime, sessionId);
      const channelDeploy =
        wsId && isChannelWorkspaceId(wsId, wsRow?.kind)
          ? readChannelDeploy(resolveHarnessHome(runtime), wsId)
          : undefined;
      const lineage = runtime.subagents.getByChild(sessionId);
      const forkParent = runtime.forkLineage.getByChild(sessionId);
      const workspaceKey = canvasWorkspaceIdForSession(runtime, sessionId);
      const bind = runtime.sessionThreads.bindOf(workspaceKey, sessionId);
      const thread = bind
        ? runtime.sessionThreads.get(workspaceKey, bind.threadId)
        : undefined;
      const sideline = bind?.sideline ?? runtime.presence.get(sessionId)?.tips;
      const parentOrigin =
        lineage && lineage.mode !== "fork"
          ? {
              parentSessionId: lineage.parentSessionId,
              origin: "subagent" as const,
            }
          : forkParent || (lineage && lineage.mode === "fork")
            ? {
                parentSessionId:
                  forkParent?.parentSessionId ?? lineage!.parentSessionId,
                origin: "fork" as const,
              }
            : wsId &&
                isChannelWorkspaceId(
                  wsId,
                  runtime.workspaces.get(wsId)?.kind,
                )
              ? {
                  origin:
                    wsId === IM_WORKSPACE_ID
                      ? ("im" as const)
                      : ("channel" as const),
                }
              : undefined;
      const identityMemberId = runtime.sessionIdentities.get(sessionId)?.memberId?.trim();
      items.push({
        sessionId,
        updatedAt,
        running: isTurnRunning(runtime, sessionId),
        blank,
        cwd,
        ...(wsId ? { workspaceId: wsId } : {}),
        ...(wsRow?.title ? { workspaceTitle: wsRow.title } : {}),
        agentPreset,
        injectProfile,
        ...(channelDeploy
          ? {
              channelSurface: channelDeploy.toolSurface,
              ...(channelDeploy.template
                ? { channelTemplate: channelDeploy.template }
                : {}),
            }
          : {}),
        ...(parentOrigin ?? {}),
        title: snap?.values.title ?? null,
        // Placeholder auto-mint is bind-only — omit mainline so chrome keeps
        // durable /「会话 · tail」instead of looking renamed.
        ...(thread ? { mainlineId: thread.id } : {}),
        ...(thread && !isPlaceholderThread(thread)
          ? { mainline: thread.title }
          : {}),
        ...(sideline ? { sideline } : {}),
        // Survives agent-home delete so sidebar 未分组 can stay on the 干员 lane.
        ...(identityMemberId ? { memberId: identityMemberId } : {}),
        ...(snap ? { projections: snapshotWireBlock(snap) } : {}),
      });
    } catch (err) {
      // One bad row must not block boot (splash waits on list phase ready).
      console.warn(
        `[face] session.list: skipped row ${sessionId}:`,
        err instanceof Error ? err.message : err,
      );
    }
    await maybeYieldListWork(slice);
  }
  throwIfListCancelled(slice.signal);
  return { ok: true, value: { items } };
};

export const sessionHistory: FaceHandler = async (runtime, _rpcId, payload) => {
  const p = asRecord(payload);
  const sessionId = String(p.sessionId ?? "");
  if (!sessionId) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "sessionId required" },
    };
  }
  // Heal legacy Settings danger-full pins on outsource desks (chip vs Host jail).
  ensureChannelWorkspaceAccess(runtime, sessionId);

  const beforeSeq =
    typeof p.beforeSeq === "number" ? p.beforeSeq : undefined;
  const maxMessages = clampHistoryMaxMessages(p.maxMessages);

  /**
   * R8 cold first page: expand only a durable suffix + scan singles for wire
   * primes. loadOlder / already-resident sessions keep the full-log path.
   */
  const tailBudget = Math.min(5_000, Math.max(500, maxMessages * 100));
  const wantTail =
    beforeSeq === undefined
    && runtime.store.isLoaded?.(sessionId) !== true
    && typeof runtime.store.readEventsTail === "function";
  const tail = wantTail
    ? runtime.store.readEventsTail!(sessionId, tailBudget)
    : undefined;

  let events: readonly SessionEvent[];
  let baseIndex = 0;
  let usedTail = false;
  if (tail !== undefined) {
    events = tail.events;
    baseIndex = tail.baseIndex;
    usedTail = true;
    if (typeof runtime.store.scanDurableSingles === "function") {
      runtime.store.scanDurableSingles(sessionId, (event) => {
        if (event.type === "turn/start" && typeof event.turnId === "string") {
          runtime.wireIds.turn(sessionId, event.turnId);
        } else if (
          event.type === "step/start"
          && typeof event.turnId === "string"
          && typeof event.stepId === "string"
        ) {
          runtime.wireIds.step(sessionId, event.turnId, event.stepId);
        } else if (event.type === "path/allowlisted") {
          runtime.pathAllowlist.addPermanent(sessionId, event.path, {
            persist: false,
          });
        }
      });
      const total =
        runtime.store.listHints?.(sessionId)?.eventCount
        ?? baseIndex + events.length;
      runtime.wireIds.notePrimed(sessionId, total);
    }
  } else {
    events = readSessionEvents(runtime.store, sessionId);
    runtime.wireIds.primeFromLog(sessionId, events);
    // Resident eviction drops the in-memory allowlist; durable `path/allowlisted`
    // rows live in the log — refill before any tool path gate runs.
    runtime.pathAllowlist.hydrate(runtime.store, sessionId);
    // First open may plant a fallback title when unbound / placeholder-only.
    // Skip only when a real 主线 already owns the sidebar name.
    if (beforeSeq === undefined) {
      const workspaceId = canvasWorkspaceIdForSession(runtime, sessionId);
      const bind = runtime.sessionThreads.bindOf(workspaceId, sessionId);
      const thread = bind
        ? runtime.sessionThreads.get(workspaceId, bind.threadId)
        : undefined;
      if (!thread || isPlaceholderThread(thread)) {
        runtime.titles.ensureFallbackFromLog(sessionId);
      }
    }
  }

  const raw = paginateSessionHistory(
    events,
    // Tail window is already a suffix; beforeSeq is absolute — remap when needed.
    usedTail
      ? undefined
      : beforeSeq,
    maxMessages,
  );
  const absoluteStart = baseIndex + raw.startIndex;
  // Absolute seq from the raw page index — drop/trim may remove rows, but must
  // not renumber survivors (client loadOlder requires tailSeq + 1 === baseSeq).
  const seqByEvent = new Map<SessionEvent, number>();
  for (let i = 0; i < raw.events.length; i++) {
    const event = raw.events[i];
    if (event !== undefined) seqByEvent.set(event, absoluteStart + i + 1);
  }
  const stripped = dropSupersededStreamDeltas(raw.events);
  // Byte budget after delta drop — tool dumps can still blow past the wire
  // budget with few transcript messages; shrink from the older side.
  const fitted = trimHistoryPageToWireBudget(
    stripped,
    absoluteStart,
    // Suffix window: older rows may exist beyond the expanded tail.
    raw.hasMore || (usedTail && baseIndex > 0),
  );
  const pageEvents = fitted.events;
  const pageStartSeq = pageEvents[0] !== undefined
    ? (seqByEvent.get(pageEvents[0]) ?? absoluteStart + 1)
    : absoluteStart + 1;
  // Indices into the `events` window (0-based). Absolute page start is
  // `baseIndex + relativePageStart` when the cold-tail path is active.
  const relativePageStart = usedTail ? pageStartSeq - 1 - baseIndex : pageStartSeq - 1;
  const inbox = runtime.inboxWire.fresh();
  // Seed pending admits from the prefix so in-page prompt/promoted resolves to
  // agent/inbox/spliced (fresh projector otherwise drops the promote as ignorable
  // when prompt/admitted fell before this page's cut — loadOlder then lost the
  // claim and painted mid-turn 插话 as a plain opener).
  for (let i = 0; i < relativePageStart; i++) {
    const prior = events[i];
    if (
      prior !== undefined
      && (prior.type === "prompt/admitted"
        || prior.type === "prompt/promoted"
        || prior.type === "prompt/withdrawn")
    ) {
      inbox.project(prior);
    }
  }
  // Tool-arg pairing indexes into `events`; remap absolute wire seq → window index.
  const toolSeqByEvent = usedTail
    ? (() => {
        const relative = new Map<SessionEvent, number>();
        for (const [event, abs] of seqByEvent) {
          relative.set(event, abs - baseIndex);
        }
        return relative;
      })()
    : seqByEvent;
  const toolArgs = collectToolCallArgsForPage(events, pageEvents, toolSeqByEvent);
  const wireCtxBase = {
    sessionId,
    ids: runtime.wireIds,
    inbox,
    toolArgs,
    ...(runtime.getTool
      ? { getTool: (name: string) => runtime.getTool!(sessionId, name) }
      : {}),
  };
  // Seed route from the last request/header before the page, then walk only
  // page events (same attribution as a full-log scan; O(page) not O(log)).
  let modelRoute = runtime.sessionModels.get(sessionId);
  for (let i = relativePageStart - 1; i >= 0; i--) {
    const seeded = routeFromRequestHeader(events[i]!);
    if (seeded) {
      modelRoute = seeded;
      break;
    }
  }
  const indexed: ReturnType<typeof toWireHistoryEntry>[] = [];
  for (const event of pageEvents) {
    const fromHeader = routeFromRequestHeader(event);
    if (fromHeader) modelRoute = fromHeader;
    const seq = seqByEvent.get(event) ?? 0;
    indexed.push(
      toWireHistoryEntry(event, seq, {
        ...wireCtxBase,
        ...(modelRoute ? { modelRoute } : {}),
      }),
    );
  }
  const hasMore = fitted.hasMore;
  let maxWireSeq = 0;
  for (const row of indexed) {
    if (row.event.seq > maxWireSeq) maxWireSeq = row.event.seq;
  }
  if (maxWireSeq > 0) runtime.seq.ensureAtLeast(sessionId, maxWireSeq);

  let projections: ReturnType<typeof snapshotWireBlock> | undefined;
  if (historyPageIncludesProjections(beforeSeq)) {
    const hints = runtime.store.listHints?.(sessionId) ?? {
      lastEventTs: null,
      eventCount: sessionEventCount(runtime.store, sessionId),
      hasTurnStart: false,
      hasCommandRun: false,
    };
    const identity = listProjectionIdentityFromHints(hints);
    const listKeys = sessionListProjectionKeys(runtime.projections);
    const historyKeys = sessionHistoryTailProjectionKeys();
    const listSeeded = runtime.listProjectionCache.peekCheckpoint(
      sessionId,
      identity,
    );
    const historySeeded = runtime.listProjectionCache.peekHistoryCheckpoint(
      sessionId,
      identity,
    );
    /**
     * R9 cold tail: durable history checkpoint → `viewCheckpoint` only.
     * Skipping `snapshot` avoids hydrating the full log just for projections
     * (which used to erase the R8 suffix win on first open).
     */
    if (usedTail && historySeeded !== undefined) {
      const values = runtime.projections.viewCheckpoint(historySeeded);
      if (Object.keys(values).length > 0) {
        projections = snapshotWireBlock({
          asOfSeq: lowestCheckpointSeq(historySeeded),
          values,
        });
      }
      if (listSeeded !== undefined) {
        runtime.listProjectionCache.remember(sessionId, listSeeded, identity);
      }
    } else {
      // List-tier seed then fold history keys (hydrates when cells are cold).
      if (listSeeded !== undefined) {
        runtime.projections.seedFromCheckpoint(sessionId, listSeeded, {
          keys: [...listKeys],
        });
      }
      if (historySeeded !== undefined) {
        runtime.projections.seedFromCheckpoint(sessionId, historySeeded, {
          keys: [...historyKeys],
        });
      }
      const snap = runtime.projections.snapshot(sessionId, {
        keys: [...historyKeys],
      });
      if (Object.keys(snap.values).length > 0) {
        projections = snapshotWireBlock(snap);
      }
      runtime.listProjectionCache.remember(
        sessionId,
        runtime.projections.checkpoint(sessionId, {
          keys: [...listKeys, ...historyKeys],
        }),
        identity,
      );
    }
  }

  // Cold observation (DSH `session.page`): browsing history must not pin the
  // full log after the page is built. Open turns stay resident (repair pin).
  if (!runtime.drain.isActive(sessionId)) {
    releaseSessionResident(runtime.store, sessionId);
  }

  return {
    ok: true,
    value: {
      events: indexed,
      hasMore,
      ...(projections ? { projections } : {}),
    },
  };
};

export const sessionSearch: FaceHandler = async (runtime, _rpcId, payload) => {
  const parsed = parseSearchQuery(payload);
  if (!parsed.ok) return parsed;
  return {
    ok: true,
    value: searchSessions(runtime.store, parsed.value.query, {
      ...(parsed.value.cursor !== undefined
        ? { cursor: parsed.value.cursor }
        : {}),
    }),
  };
};

/** Bounded raw-event neighborhood (DSH `readEvent` / SessionEventWindow). */
export const sessionEventWindow: FaceHandler = async (
  runtime,
  _rpcId,
  payload,
) => {
  const parsed = parseEventWindowPayload(payload);
  if (!parsed.ok) return parsed;
  const { sessionId } = parsed.value;
  if (!runtime.store.has(sessionId)) {
    return {
      ok: false,
      error: { code: "not-found", message: `session not found: ${sessionId}` },
    };
  }
  const window = readSessionEventWindow(runtime.store, parsed.value);
  // Cold observation — do not pin the LRU for a window peek.
  releaseSessionResident(runtime.store, sessionId);
  if (window === undefined) {
    return {
      ok: false,
      error: {
        code: "not-found",
        message: `seq ${parsed.value.seq} not in session log`,
      },
    };
  }
  return { ok: true, value: window };
};

export const sessionPrompt: FaceHandler = async (runtime, rpcId, payload) => {
  const p = asRecord(payload);
  const sessionId = String(p.sessionId ?? "");
  const mode = p.mode;
  const content = Array.isArray(p.content) ? p.content : [];
  if (!sessionId) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "sessionId required" },
    };
  }
  if (mode !== "queue" && mode !== "steer") {
    return {
      ok: false,
      error: { code: "invalid-mode", message: "mode must be queue|steer" },
    };
  }
  if (!runtime.store.has(sessionId)) {
    return {
      ok: false,
      error: { code: "session-not-found", message: sessionNotFoundMessage(sessionId) },
    };
  }
  // Archived sidebar open used to leave the log cold; restore before admit.
  await ensureSessionHotWritable(runtime, sessionId);

  const parts: PromptWirePart[] = [];
  for (const raw of content) {
    const x = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    if (x.type === "text" && typeof x.text === "string") {
      parts.push({
        type: "text",
        text: x.text,
        ...(x.modelOnly === true ? { modelOnly: true as const } : {}),
      });
      continue;
    }
    if (x.type === "image") {
      // Edit-resubmit / regenerate may reuse a store id after truncate (bytes
      // remain content-addressed even when the old user/message row is gone).
      if (typeof x.attachmentId === "string" && x.attachmentId.trim().length > 0) {
        parts.push({ type: "image", attachmentId: x.attachmentId.trim() });
        continue;
      }
      if (typeof x.mediaType !== "string" || typeof x.data !== "string") {
        return {
          ok: false,
          error: {
            code: "invalid-payload",
            message: "image part requires mediaType + data, or attachmentId",
          },
        };
      }
      parts.push({
        type: "image",
        mediaType: x.mediaType,
        data: x.data,
        ...(typeof x.name === "string" ? { name: x.name } : {}),
        ...(typeof x.sourcePath === "string" && x.sourcePath.length > 0
          ? { sourcePath: x.sourcePath }
          : {}),
      });
      continue;
    }
    if (x.type === "file") {
      if (typeof x.attachmentId === "string" && x.attachmentId.trim().length > 0) {
        parts.push({ type: "file", attachmentId: x.attachmentId.trim() });
        continue;
      }
      if (typeof x.data !== "string") {
        return {
          ok: false,
          error: {
            code: "invalid-payload",
            message: "file part requires data, or attachmentId",
          },
        };
      }
      parts.push({
        type: "file",
        data: x.data,
        ...(typeof x.name === "string" ? { name: x.name } : {}),
        ...(typeof x.mediaType === "string" ? { mediaType: x.mediaType } : {}),
        ...(typeof x.sourcePath === "string" && x.sourcePath.length > 0
          ? { sourcePath: x.sourcePath }
          : {}),
      });
      continue;
    }
    return {
      ok: false,
      error: { code: "invalid-payload", message: "unknown content part" },
    };
  }

  if (!hasPromptContent(parts)) {
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message: "prompt must include non-whitespace text or an attachment",
      },
    };
  }

  const hasImage = parts.some((x) => x.type === "image");
  const hasFile = parts.some((x) => x.type === "file");
  const hasAttachment = hasImage || hasFile;
  if (hasAttachment && !runtime.attachments) {
    return {
      ok: false,
      error: {
        code: "attachment-unavailable",
        message: "attachment store not configured",
      },
    };
  }
  if (hasImage) {
    // Host-level intake gate only. A text-only *route* still accepts the
    // durable image into session history; agent-loop projects placeholders
    // via projectImagesForTextModel when assembling for that LLM.
    const faceIntake = runtime.inputModalities ?? ["text"];
    if (!faceIntake.includes("image")) {
      return {
        ok: false,
        error: {
          code: "unsupported-modality",
          message: "active route does not accept image input",
        },
      };
    }
  }

  let admitContent;
  if (hasAttachment) {
    const startIndex = sessionImageStartIndex(
      readSessionEvents(runtime.store, sessionId),
    );
    const durable = await durablePromptContent(parts, runtime.attachments!, {
      imageStartIndex: startIndex,
    });
    if (!durable.ok) {
      return {
        ok: false,
        error: { code: durable.code, message: durable.message },
      };
    }
    admitContent = durable.content;
  } else {
    const text = parts
      .filter((x): x is Extract<PromptWirePart, { type: "text" }> => x.type === "text")
      .map((x) => x.text)
      .join("");
    if (parts.length === 1 && parts[0]?.type === "text" && text.startsWith("/")) {
      runtime.watchSession(sessionId);
      const slash = await tryFaceSlashCommand(runtime, sessionId, text);
      if (slash) return slash;
    }
    admitContent = text;
  }

  // Tag who spoke: UI = 老板 (`kind:user`); tool/orch parent = 委派方 seat;
  // peer collab = peer seat. First subagent prompt is always parent speech.
  const seatChannel = parseSeatChannel(p.seatChannel);
  const fromSessionId =
    typeof p.fromSessionId === "string" ? p.fromSessionId.trim() : "";
  admitContent = maybePrefixDelegatedChildContent(
    runtime,
    sessionId,
    admitContent,
    seatChannel,
    fromSessionId || undefined,
  );
  // UI composer → 老板 joined this seat; Overview may stack 老板 + opener.
  if (seatChannel === "human_face" && !isInternalFaceRpc(rpcId)) {
    markSessionHumanSpoke(runtime, sessionId);
  }
  // Peer seat speech = session collab. Mirror thread_message's Overview edge
  // (label `collab`, not auto-mesh `sibling`) so mutual 委派方 paints without
  // requiring a tool round-trip. Waiters stay owned by thread_message /
  // workspace_session_prompt (armPeerCollabAfterPrompt). Skip true parent↔child
  // pairs — those already paint via subagent walk; a collab edge would double
  // 委派方 and confuse N→1 Overview.
  if (
    seatChannel === "peer" &&
    fromSessionId &&
    fromSessionId !== sessionId &&
    runtime.store.has(fromSessionId)
  ) {
    const asChild = runtime.subagents.getByChild(sessionId);
    const fromChild = runtime.subagents.getByChild(fromSessionId);
    const isDelegationPair =
      (asChild != null &&
        asChild.mode !== "fork" &&
        asChild.parentSessionId === fromSessionId) ||
      (fromChild != null &&
        fromChild.mode !== "fork" &&
        fromChild.parentSessionId === sessionId);
    if (!isDelegationPair) {
      runtime.agentTeams.linkPeers(sessionId, fromSessionId, "collab");
    }
  }
  const speechSource = buildAdmitSpeechSource(
    runtime,
    sessionId,
    seatChannel,
    fromSessionId || undefined,
  );

  runtime.watchSession(sessionId);

  if (mode === "queue") {
    const child = runtime.subagents.getByChild(sessionId);
    // Delegated children stay off the 主线; UI forks keep their inherited bind.
    if (child && child.mode !== "fork") {
      runtime.sessionThreads.unbind(
        canvasWorkspaceIdForSession(runtime, sessionId),
        sessionId,
      );
    }
  }

  const agent = await runtime.resolveAgent(sessionId);
  const admitId = `admit_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const echoRpc =
    typeof p.requestId === "string" && p.requestId.length > 0 ? p.requestId : rpcId;
  // Echo identity (requestId) and Face wire rpcId often differ — remember both
  // reverse keys so stamp / thread tools / wipe prune stay consistent.
  if (runtime.rememberAdmitRpc) {
    runtime.rememberAdmitRpc(sessionId, admitId, echoRpc, rpcId);
  } else {
    runtime.rpcAdmitMap.set(rpcId, admitId);
    runtime.admitRpcMap.set(admitId, echoRpc);
    if (echoRpc !== rpcId) runtime.rpcAdmitMap.set(echoRpc, admitId);
  }

  /* Human spoke into a continuable child → mirror onto the parent seat.
   *
   * Arm here, not in `subagent.prompt`: a phone that opens the child directly
   * sends `session.prompt`, and the old arm lived only on the delegation RPC,
   * so that path silently never mirrored. Deferred until `prompt/promoted` by
   * `armOwnedSubagentUserPromptMirror`, so queued text stays off the manager
   * until the child actually enters a step. Tool-/orch- rpcs stay silent — the
   * parent authored those itself. */
  const mirrorLink = runtime.subagents.getByChild(sessionId);
  if (
    mirrorLink
    && mirrorLink.mode === "continuable"
    && !isInternalFaceRpc(rpcId)
  ) {
    const preview = contentPartsToText(parts);
    if (preview) {
      runtime.armOwnedSubagentUserPromptMirror(sessionId, preview, admitId);
    }
  }

  agent.admit(admitContent, {
    delivery: mode === "steer" ? "steer" : "queue",
    admitId,
    rpcId: echoRpc,
    source: speechSource,
  });
  // Echo rpcId is durable on prompt/admitted and mirrored in admitRpcMap.
  // Promote stamps user/message from admitRpcMap → pendingUserRpc FIFO — do
  // not write pendingUserRpc here (raced with in-flight injects).
  runtime.publishQueue(sessionId);
  // Steer soft-detaches wait-class bodies (same hub as session.yieldWait) so
  // 插队 is not stranded behind wait_agent / peer sync / foreground subagent.
  if (mode === "steer") {
    runtime.waitYield.yield(sessionId);
  }
  runtime.drain.wake(sessionId);

  return { ok: true, value: { accepted: true } };
};

/**
 * Soft-detach wait-class tools without cancelling the turn or children
 * (job.background posture). Idempotent when nothing is waiting.
 */
export const sessionYieldWait: FaceHandler = async (runtime, _rpcId, payload) => {
  const p = asRecord(payload);
  const sessionId = String(p.sessionId ?? "").trim();
  if (!sessionId) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "sessionId required" },
    };
  }
  if (!runtime.store.has(sessionId)) {
    return {
      ok: false,
      error: { code: "session-not-found", message: sessionNotFoundMessage(sessionId) },
    };
  }
  const detached = runtime.waitYield.yield(sessionId);
  // Same wake as steer admit — unblock wait slices that sleep without an
  // immediate AbortSignal delivery (poll + raceDrainRunSlice).
  if (detached) runtime.drain.wake(sessionId);
  return { ok: true, value: { accepted: true as const, detached } };
};

/**
 * Resolve cancel cause from Face payload; bare Stop defaults to `user`.
 * Live `agent.abort` only accepts {@link AgentCancelCause} — `legacy` is a
 * durable turn/end fallback, so map it to `user` for the latch.
 */
function collabStopWhy(cause: AgentCancelCause): string {
  if (cause.kind === "user") return "stopped by the user";
  if (cause.kind === "parent") return "interrupted by the parent";
  if (cause.kind === "disposed") return "was disposed";
  return `stopped by a hook (${cause.reason})`;
}

/**
 * Steer every other parent on the same 主线 when this session is cut off.
 * Skip waiters that already get the richer stop handoff (partial answer).
 */
function notifyThreadCollabStopped(
  runtime: FaceRuntime,
  sessionId: string,
  cause: AgentCancelCause,
  skipSessionIds?: ReadonlySet<string>,
): void {
  const workspaceId = runtime.workspaces.workspaceIdOf(sessionId);
  if (!workspaceId) return;
  const bind = runtime.sessionThreads.bindOf(workspaceId, sessionId);
  if (!bind) return;
  const peers = sessionIdsOnThread(runtime, workspaceId, bind.threadId).filter(
    (id) =>
      id !== sessionId &&
      !runtime.subagents.getByChild(id) &&
      !skipSessionIds?.has(id),
  );
  if (peers.length === 0) return;
  const text = formatPeerCollabStopNotice({
    sessionId,
    why: collabStopWhy(cause),
  });
  for (const peerId of peers) {
    void runtime.resolveAgent(peerId).then((peer) => {
      peer.admit(text, {
        delivery: "steer",
        source: threadStopHandoffSource(runtime, sessionId),
      });
      runtime.drain.wake(peerId);
    }).catch(() => undefined);
  }
}

function cancelCauseFromPayload(payload: unknown): AgentCancelCause {
  const raw = asRecord(payload).cause;
  if (raw === undefined) return { kind: "user" };
  const cause = parseTurnEndCancelCause(raw);
  return cause.kind === "legacy" ? { kind: "user" } : cause;
}

export const sessionCancel: FaceHandler = async (runtime, _rpcId, payload) => {
  const sessionId = String(asRecord(payload).sessionId ?? "");
  if (!sessionId) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "sessionId required" },
    };
  }
  const cause = cancelCauseFromPayload(payload);
  // 1) Optimistic running:false — published *before* the drain join so a
  //    stuck tool (git snapshot, hung LLM call) can never pin the UI to
  //    "running" forever. publishDrainIdle re-publishes false after the
  //    body finally settles, and any later wake re-arms running:true.
  runtime.bus.publishHost({
    type: "host/session-status",
    sessionId,
    running: false,
  });
  runtime.markTurnUiIdle(sessionId);
  // Abort the agent turn latch first so in-flight LLM/tool work sees the
  // cancellation immediately; then join the drain body (which shares the
  // same abort signal path via continueTurn).
  try {
    const agent = await runtime.resolveAgent(sessionId);
    agent.abort(cause);
  } catch {
    /* ignore */
  }
  // 2) Kill yielded / background shell jobs for this session. Turn abort
  //    alone leaves them alive (signal was only wired while the tool wait
  //    owned them), which resurfaces as Stop needing multiple clicks and
  //    floating "background job finished" toasts.
  killLiveSessionJobs(runtime.shell, sessionId);
  runtime.publishJobs(sessionId);
  const childLink = runtime.subagents.getByChild(sessionId);
  // one-shot + continuable: Stop / interrupt must still courier the parent
  // (partial answer + why stopped). Fork children are not delegated workers.
  if (
    childLink &&
    childLink.mode !== "fork" &&
    (cause.kind === "user" || cause.kind === "parent")
  ) {
    runtime.notifyOwnedSubagentStopped(sessionId, cause.kind);
  } else if (!childLink) {
    const armedWaiters = runtime.peerCollabWaiters
      .listForPeer(sessionId)
      .map((w) => w.waiterSessionId);
    deliverPeerCollabStopHandoffs(
      runtime,
      sessionId,
      collabStopWhy(cause),
    );
    notifyThreadCollabStopped(
      runtime,
      sessionId,
      cause,
      new Set(armedWaiters),
    );
  }
  // Delegated workers are independent sessions. Stopping, archiving, or
  // deleting this session must not abort them; they finish and reply on
  // their own (inline tool result, spill file, or a later user message).
  // 3) Bounded drain join in the background. Returning accepted here unblocks
  //    the client Stop click immediately; Host already published running:false
  //    and aborted the turn. The latch keeps its entry on timeout so a message
  //    admitted during teardown still drains once the stuck chain settles.
  void runtime.drain.cancel(sessionId, {
    cause,
    timeoutMs: SESSION_CANCEL_JOIN_MS,
  }).catch(() => undefined);
  return { ok: true, value: { accepted: true } };
};

/**
 * Permanently delete an archived session (durable log when present, always
 * clear registry). Ghost archive ids (registry only) take the same forget path.
 * Tool-delegated descendants are wiped too — Stop does not cascade, but
 * permanent delete is lifecycle (fork children stay independent).
 */
export const sessionDelete: FaceHandler = async (runtime, _rpcId, payload) => {
  const sessionId = String(asRecord(payload).sessionId ?? "").trim();
  if (!sessionId) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "sessionId required" },
    };
  }
  if (!runtime.workspaces.isArchived(sessionId)) {
    return {
      ok: false,
      error: {
        code: "session-not-archived",
        message: "only archived sessions can be deleted",
        details: { sessionId },
      },
    };
  }

  const hasRoot = runtime.store.has(sessionId);
  if (hasRoot && typeof runtime.store.delete !== "function") {
    return {
      ok: false,
      error: {
        code: "session-delete-unsupported",
        message: "session store does not support delete",
      },
    };
  }

  await wipeDurableSubtree(runtime, sessionId);
  return { ok: true, value: { deleted: true as const } };
};

export const sessionModels: FaceHandler = async (runtime, _rpcId, payload) => {
  const sessionId = String(asRecord(payload).sessionId ?? "");
  const resolved = resolveSessionModelSelection(runtime, sessionId);
  // Wire contract: unset route is `null`, not empty strings (client Zod min(1)).
  const current =
    resolved.provider.trim() && resolved.model.trim() ? resolved : null;
  const { groups, failures } = buildFaceModelCatalog(runtime);
  const routable = selectionRoutable(runtime, current);
  return {
    ok: true,
    value: {
      current,
      routable,
      groups,
      failures,
    },
  };
};

export const sessionSelectModel: FaceHandler = async (runtime, _rpcId, payload) => {
  const p = asRecord(payload);
  return selectSessionModel(runtime, {
    sessionId: String(p.sessionId ?? ""),
    provider: String(p.provider ?? ""),
    model: String(p.model ?? ""),
    ...(typeof p.reasoningEffort === "string"
      ? { reasoningEffort: p.reasoningEffort }
      : {}),
  });
};

export const sessionFork: FaceHandler = async (runtime, _rpcId, payload) => {
  const p = asRecord(payload);
  const sessionId = String(p.sessionId ?? "");
  if (!sessionId) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "sessionId required" },
    };
  }
  if (!runtime.store.has(sessionId)) {
    return {
      ok: false,
      error: { code: "session-not-found", message: sessionNotFoundMessage(sessionId) },
    };
  }
  // Fork copies from the parent log then appends child knobs — parent must be hot.
  await ensureSessionHotWritable(runtime, sessionId);

  const atSeq =
    typeof p.atSeq === "number" && Number.isFinite(p.atSeq)
      ? Math.floor(p.atSeq)
      : undefined;
  const beforeSeq =
    typeof p.beforeSeq === "number" && Number.isFinite(p.beforeSeq)
      ? Math.floor(p.beforeSeq)
      : undefined;

  const preferredChild =
    typeof p.newSessionId === "string" && p.newSessionId.trim()
      ? p.newSessionId.trim()
      : undefined;
  if (preferredChild && runtime.store.has(preferredChild)) {
    return {
      ok: false,
      error: {
        code: "session-exists",
        message: preferredChild,
      },
    };
  }

  const linkModeRaw = typeof p.linkMode === "string" ? p.linkMode.trim() : "";
  const linkMode =
    linkModeRaw === "one-shot" || linkModeRaw === "continuable"
      ? linkModeRaw
      : "fork";

  const parentEvents = readSessionEvents(runtime.store, sessionId);
  const cut = resolveForkCut(parentEvents, {
    ...(atSeq !== undefined ? { atSeq } : {}),
    ...(beforeSeq !== undefined ? { beforeSeq } : {}),
  });
  if (!cut.ok) {
    return {
      ok: false,
      error: { code: cut.code, message: cut.message },
    };
  }

  // Turn-cut forks (`atSeq`): seed from the prefix only — a selectModel made
  // after the cut must not leak into an exploratory branch.
  // Edit-resubmit forks (`beforeSeq`): prefer the parent's live composer
  // selection so a recovery switch (broken API key → another route) survives
  // into the child; fall back to the prefix when the parent never overrode.
  const parentLive = runtime.sessionModels.get(sessionId);
  const seedModelPreview =
    beforeSeq !== undefined
      ? (parentLive ??
        modelSelectionFromPrefix(parentEvents.slice(0, cut.cut)))
      : modelSelectionFromPrefix(parentEvents.slice(0, cut.cut));
  const forkRoute =
    seedModelPreview ?? resolveSessionModelSelection(runtime, sessionId);
  const forkSlot = reserveModelSessionSlot(runtime, forkRoute, {
    agentPreset: effectiveSessionAgentPreset(runtime, sessionId),
  });
  if (!forkSlot.ok) {
    return {
      ok: false,
      error: {
        code: "model-session-cap",
        message: forkSlot.problem,
        details: { ...forkSlot.details },
      },
    };
  }

  let child: ReturnType<FaceRuntime["forkSession"]>;
  try {
    child = runtime.forkSession(sessionId, cut.cut, preferredChild);
  } catch (err) {
    forkSlot.release();
    return {
      ok: false,
      error: {
        code: "fork-failed",
        message: err instanceof Error ? err.message : String(err),
      },
    };
  }
  const seed = readSessionEvents(runtime.store, child.id);
  const seedModel =
    beforeSeq !== undefined
      ? (parentLive ?? modelSelectionFromPrefix(seed))
      : modelSelectionFromPrefix(seed);
  if (seedModel) {
    runtime.sessionModels.set(child.id, { ...seedModel });
  } else {
    runtime.sessionModels.set(child.id, { ...forkRoute });
  }
  // Agent preset stays with the source composition so seeded tool calls remain
  // resolvable; durable knob events after the cut are already excluded.
  const parentPreset = runtime.sessionAgentPresets.get(sessionId);
  if (parentPreset) {
    pinSessionAgentPreset(runtime, child.id, parentPreset);
  } else {
    pinSessionAgentPreset(
      runtime,
      child.id,
      canonicalAgentPresetId(resolveDefaultAgentPreset(runtime)),
    );
  }

  runtime.watchSession(child.id);
  const parentCwd = resolveSessionCwd(runtime, sessionId);
  runtime.sessionCwds.set(child.id, parentCwd);
  // Seed may carry durable path grants; subagent children also inherit the
  // parent's live allowlist (same as session.create with parentSessionId).
  if (linkMode !== "fork") {
    runtime.pathAllowlist.inherit(child.id, sessionId);
    runtime.pathAllowlist.hydrate(runtime.store, sessionId);
  }
  runtime.pathAllowlist.hydrate(runtime.store, child.id);
  if (prefixHasImageContent(seed)) {
    runtime.sessionHasImage.add(child.id);
    runtime.sessionImageScanned.add(child.id);
  }
  const parentAttach = resolveParentWorkspaceAttach(runtime, sessionId);
  let parentWs: string | undefined;
  if ("workspaceId" in parentAttach) {
    parentWs = parentAttach.workspaceId;
  } else {
    const target = runtime.workspaces.resolveAttachTarget(parentAttach);
    if (!("error" in target)) parentWs = target.workspaceId;
  }
  // Fork seed may carry Auto — refuse without live Guardian (DSH pinInitial).
  // 向阳 / IM stay locked full access after attach (ignore Settings).
  // The seed usually already carries the full-access identity, and
  // ensureOrchestrationFullAccess is a no-op then, so re-locking here cannot
  // append a second copy of the knobs into the child's log.
  try {
    if (isLockedFullAccessWorkspaceId(parentWs)) {
      ensureOrchestrationFullAccess(runtime.store, child.id, {
        autoGate: runtime.permissionAuto,
      });
    } else {
      pinInitialPermission(
        runtime.store,
        child.id,
        defaultPermissionPreset(runtime),
        { autoGate: runtime.permissionAuto },
      );
    }
  } catch (err) {
    await wipeDurableSession(runtime, child.id, {
      persistWorkspace: true,
      reclaim: false,
      publishSets: true,
    }).catch(() => undefined);
    forkSlot.release();
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message: err instanceof Error ? err.message : String(err),
      },
    };
  }
  const workspace = parentWs
    ? runtime.workspaces.attachSession(child.id, parentWs)
    : undefined;
  const title = runtime.projections.snapshot(sessionId).values.title;
  if (linkMode === "fork") {
    // Exploratory UI fork: lineage only — never the subagent/delegation graph.
    runtime.forkLineage.attach({
      parentSessionId: sessionId,
      childSessionId: child.id,
      ...(cut.atSeq !== undefined ? { atSeq: cut.atSeq } : {}),
    });
    // Walk identity / delegated member / anonymous child → dispatcher /
    // agent-home bound — never fall through to 经理 on a 施工员 fork.
    const inheritMemberId =
      resolvePaintSeatMemberId(runtime, sessionId)?.trim() ?? "";
    const parentIdentity = runtime.sessionIdentities.get(sessionId);
    const inheritWorkspaceId =
      parentIdentity?.workspaceId?.trim()
      || parentWs
      || "";
    if (inheritMemberId && inheritWorkspaceId) {
      runtime.sessionIdentities.bind({
        sessionId: child.id,
        memberId: inheritMemberId,
        workspaceId: inheritWorkspaceId,
      });
    }
    // Keep 委派方 after UI fork (in-memory opener map is not in the event log).
    const parentOpener = readSessionOpener(runtime, sessionId);
    if (parentOpener) {
      runtime.sessionOpeners.set(child.id, { ...parentOpener });
    } else {
      const asChild = runtime.subagents.getByChild(sessionId);
      if (asChild && asChild.mode !== "fork") {
        rememberSessionOpener(runtime, child.id, asChild.parentSessionId);
      }
    }
    if (runtime.sessionHumanSpoke.has(sessionId)) {
      runtime.sessionHumanSpoke.add(child.id);
    }
    const wsKey = canvasWorkspaceIdForSession(runtime, sessionId);
    const parentBind = runtime.sessionThreads.bindOf(wsKey, sessionId);
    if (parentBind) {
      // Inherit 主线 pin, 支线 caption, and Overview 表情球 (durable emotionId).
      // Seat look comes from sessionIdentities / resolvePaintSeatMemberId above —
      // 干员 fork must keep that member, never fall through to 经理 paint.
      runtime.sessionThreads.switchTo(wsKey, child.id, parentBind.threadId);
      if (parentBind.sideline || parentBind.emotionId) {
        runtime.sessionThreads.setSideline(
          wsKey,
          child.id,
          parentBind.sideline ?? "",
          parentBind.emotionId
            ? { emotionId: parentBind.emotionId }
            : undefined,
        );
      }
    }
    // Sticky presence is process-local — copy mood/tips so Overview does not
    // flash empty until the child first presence_set.
    const parentPresence = runtime.presence.get(sessionId);
    if (parentPresence?.emotionId) {
      runtime.presence.set(child.id, {
        emotionId: parentPresence.emotionId,
        ...(parentPresence.tips ? { tips: parentPresence.tips } : {}),
      });
    }
  } else {
    // Team/spawn fork: inherit roster seat when the parent already wears one.
    // Bare project 经理 stays unlabeled — do not invent mem_seed_manager.
    const seatMemberId =
      resolveSpawnInheritMemberId(runtime, sessionId)?.trim() ?? "";
    const rosterWs = canvasWorkspaceIdForSession(runtime, sessionId);
    const member = seatMemberId
      ? runtime.agentRoster.get(rosterWs, seatMemberId)
      : undefined;
    runtime.subagents.attach({
      parentSessionId: sessionId,
      childSessionId: child.id,
      mode: linkMode,
      label:
        typeof p.label === "string" && p.label.trim()
          ? p.label.trim()
          : typeof title === "string" && title.trim()
            ? title.trim()
            : member?.name?.trim() || "subagent",
      ...(isAgentTeamSpawnRole(p.role) ? { role: p.role } : {}),
      ...(member
        ? {
            memberId: member.id,
            inject: member.inject,
            appearance: appearanceLookWire(
              member.appearance,
              dressingFromPresence(
                runtime.settingsNamespaces.view("ui-presence").value as Record<
                  string,
                  unknown
                >,
              ).stickers,
            ),
            ...(member.tools ? { tools: member.tools } : {}),
          }
        : seatMemberId
          ? { memberId: seatMemberId }
          : {}),
    });
  }
  publishSessionAdded(runtime, child.id);
  if (workspace) {
    publishWorkspaceChanged(runtime, workspace);
  }
  await persistWorkspaceDoc(runtime, runtime.workspaces);
  forkSlot.release();
  return {
    ok: true,
    value: {
      sessionId: child.id,
      parentSessionId: sessionId,
      eventCount: sessionEventCount(runtime.store, child.id),
      ...(cut.atSeq !== undefined ? { atSeq: cut.atSeq } : {}),
      ...(cut.beforeSeq !== undefined ? { beforeSeq: cut.beforeSeq } : {}),
    },
  };
};

/**
 * Cursor-style in-place truncate: same sessionId, drop the tail after the cut.
 * Cancels a live turn first so an open turn/end cannot re-enter the log.
 */
export const sessionTruncate: FaceHandler = async (runtime, _rpcId, payload) => {
  const p = asRecord(payload);
  const sessionId = String(p.sessionId ?? "");
  if (!sessionId) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "sessionId required" },
    };
  }
  if (!runtime.store.has(sessionId)) {
    return {
      ok: false,
      error: { code: "session-not-found", message: sessionNotFoundMessage(sessionId) },
    };
  }
  if (typeof runtime.store.replacePrefix !== "function") {
    return {
      ok: false,
      error: {
        code: "truncate-unsupported",
        message: "session store does not support replacePrefix",
      },
    };
  }
  await ensureSessionHotWritable(runtime, sessionId);

  const atSeq =
    typeof p.atSeq === "number" && Number.isFinite(p.atSeq)
      ? Math.floor(p.atSeq)
      : undefined;
  const beforeSeq =
    typeof p.beforeSeq === "number" && Number.isFinite(p.beforeSeq)
      ? Math.floor(p.beforeSeq)
      : undefined;

  // Peer collab arms survive drain.cancel. Without this, edit-resubmit /
  // regenerate would leave (a) us waiting on a peer → later idle steers into
  // the rewritten transcript, and (b) peers waiting on us → stuck forever.
  const wasActive = runtime.drain.isActive(sessionId);
  // Optimistic idle before the drain join (same contract as sessionCancel):
  // edit/delete/regenerate must not leave Stop / waiting chrome pinned while
  // a stuck tool is still tearing down.
  if (wasActive) {
    runtime.bus.publishHost({
      type: "host/session-status",
      sessionId,
      running: false,
    });
    runtime.markTurnUiIdle(sessionId);
    await runtime.drain.cancel(sessionId);
  }
  const armedWaiters = runtime.peerCollabWaiters
    .listForPeer(sessionId)
    .map((w) => w.waiterSessionId);
  // Always drop arms; only broadcast stop when someone was waiting on us or
  // we cut a live turn (quiet mid-history edit must not spam 主线 peers).
  deliverPeerCollabStopHandoffs(
    runtime,
    sessionId,
    "session truncated (edit / regenerate / delete)",
  );
  runtime.peerCollabWaiters.clearAsWaiter(sessionId);
  if (armedWaiters.length > 0 || wasActive) {
    notifyThreadCollabStopped(
      runtime,
      sessionId,
      { kind: "user" },
      new Set(armedWaiters),
    );
  }

  const parentEvents = readSessionEvents(runtime.store, sessionId);
  const cut = resolveForkCut(parentEvents, {
    ...(atSeq !== undefined ? { atSeq } : {}),
    ...(beforeSeq !== undefined ? { beforeSeq } : {}),
  });
  if (!cut.ok) {
    return {
      ok: false,
      error: { code: cut.code, message: cut.message },
    };
  }

  try {
    truncateSession(runtime.store, sessionId, cut.cut);
  } catch (err) {
    return {
      ok: false,
      error: {
        code: "truncate-failed",
        message: err instanceof Error ? err.message : String(err),
      },
    };
  }

  // Edit-resubmit / checkpoint truncateChat: wire + projections must match the kept prefix.
  const n = resetFaceStateAfterLogCut(runtime, sessionId);
  // resetFaceState clears inboxWire; push an empty session/queue so the
  // client dock does not keep ghost backlog after edit/delete interrupt.
  runtime.publishQueue(sessionId);

  // Ship the post-cut projection baseline with truncate so the client can
  // reseal without a follow-up session.history round trip (regenerate /
  // edit-resubmit latency on phone + LAN). Always include the block — even
  // `{}` — so a wipe-to-empty cut clears stale title / turn chrome instead of
  // leaving the pre-cut projection store untouched.
  const historyKeys = sessionHistoryTailProjectionKeys();
  const snap = runtime.projections.snapshot(sessionId, {
    keys: [...historyKeys],
  });
  const projections = snapshotWireBlock(snap);

  return {
    ok: true,
    value: {
      sessionId,
      eventCount: n,
      ...(cut.atSeq !== undefined ? { atSeq: cut.atSeq } : {}),
      ...(cut.beforeSeq !== undefined ? { beforeSeq: cut.beforeSeq } : {}),
      projections,
    },
  };
};

export const sessionRespondApproval: FaceHandler = async (runtime, _rpcId, payload) => {
  const p = asRecord(payload);
  const sessionId = String(p.sessionId ?? "");
  const approvalId = String(p.approvalId ?? "");
  const decisionRaw = String(p.decision ?? "");
  if (!sessionId || !approvalId) {
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message: "sessionId and approvalId required",
      },
    };
  }
  if (
    decisionRaw !== "allow" &&
    decisionRaw !== "deny" &&
    decisionRaw !== "whitelist"
  ) {
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message: 'decision must be "allow" | "deny" | "whitelist"',
      },
    };
  }
  if (!runtime.store.has(sessionId)) {
    return {
      ok: false,
      error: { code: "session-not-found", message: sessionNotFoundMessage(sessionId) },
    };
  }
  await ensureSessionHotWritable(runtime, sessionId);
  const out = runtime.approvals.respond(sessionId, approvalId, decisionRaw);
  if (!out.ok) {
    return {
      ok: false,
      error: { code: out.code, message: out.message },
    };
  }
  return {
    ok: true,
    value: { sessionId, approvalId, decision: decisionRaw },
  };
};

/**
 * `session.setWorkingDirectory` — read (`cd` omitted) or change session cwd.
 * Payload: `{ sessionId, cd? }`. Relative `cd` resolves against the current cwd.
 */
export const sessionSetWorkingDirectory: FaceHandler = async (
  runtime,
  _rpcId,
  payload,
) => {
  const p = asRecord(payload);
  const sessionId = String(p.sessionId ?? "").trim();
  if (!sessionId) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "sessionId required" },
    };
  }
  if (!runtime.store.has(sessionId)) {
    return {
      ok: false,
      error: { code: "session-not-found", message: sessionNotFoundMessage(sessionId) },
    };
  }
  const cdRaw = p.cd;
  if (cdRaw === undefined || cdRaw === null || cdRaw === "") {
    return {
      ok: true,
      value: { cwd: resolveSessionCwd(runtime, sessionId) },
    };
  }
  if (typeof cdRaw !== "string") {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "cd must be a string" },
    };
  }
  await ensureSessionHotWritable(runtime, sessionId);
  const result = await setSessionWorkingDirectory(runtime, sessionId, cdRaw);
  if (!result.ok) {
    return {
      ok: false,
      error: { code: "cwd-invalid", message: result.error },
    };
  }
  return {
    ok: true,
    value: { cwd: result.cwd, changed: result.changed },
  };
};

export const sessionRename: FaceHandler = async (runtime, _rpcId, payload) => {
  const p = asRecord(payload);
  const sessionId = String(p.sessionId ?? "");
  const titleRaw = p.title;
  if (!sessionId) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "sessionId required" },
    };
  }
  if (typeof titleRaw !== "string") {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "title string required" },
    };
  }
  if (!runtime.store.has(sessionId)) {
    return {
      ok: false,
      error: { code: "session-not-found", message: sessionNotFoundMessage(sessionId) },
    };
  }
  await ensureSessionHotWritable(runtime, sessionId);
  try {
    const { title, seq } = runtime.titles.rename(sessionId, titleRaw);
    // Sidebar display prefers 主线 when bound (`displayTitleOf`). User rename
    // must revise that pin too — otherwise the edit is invisible until unbind.
    // AI `todo_write` title still overrides later (mainline is the live title).
    const workspaceId = canvasWorkspaceIdForSession(runtime, sessionId);
    const bind = runtime.sessionThreads.bindOf(workspaceId, sessionId);
    if (bind) {
      const prev = runtime.sessionThreads.get(workspaceId, bind.threadId);
      const thread = runtime.sessionThreads.upsert(workspaceId, {
        id: bind.threadId,
        title,
        ...(prev ? { brief: prev.brief } : {}),
      });
      if (thread) {
        publishSessionThreads(
          runtime,
          workspaceId,
          sessionIdsOnThread(runtime, workspaceId, thread.id),
        );
      }
    }
    return { ok: true, value: { title, seq } };
  } catch (err) {
    if (err instanceof SessionTitleInvalidError) {
      return {
        ok: false,
        error: { code: "title-invalid", message: err.message },
      };
    }
    throw err;
  }
};

export const sessionUpdateQueue: FaceHandler = async (runtime, _rpcId, payload) => {
  const p = asRecord(payload);
  const sessionId = String(p.sessionId ?? "");
  const itemId = String(p.itemId ?? "");
  const action = p.action;
  if (!sessionId || !itemId) {
    return {
      ok: false,
      error: {
        code: "invalid-payload",
        message: "sessionId and itemId required",
      },
    };
  }
  if (!action || typeof action !== "object" || !("kind" in action)) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "action.kind required" },
    };
  }

  // Subagent-owned sessions: only continuable children expose queue mutation.
  // One-shot stays read-only; do not cold-resume an agent to satisfy the call.
  const subLink = runtime.subagents.getByChild(sessionId);
  if (subLink?.mode === "one-shot") {
    return {
      ok: false,
      error: {
        code: "subagent-not-resumable",
        message: `Session ${sessionId} is a one-shot subagent and cannot take queue edits.`,
        details: {
          parentSessionId: subLink.parentSessionId,
          childSessionId: sessionId,
        },
      },
    };
  }
  if (!runtime.store.has(sessionId)) {
    return {
      ok: false,
      error: { code: "session-not-found", message: sessionNotFoundMessage(sessionId) },
    };
  }
  await ensureSessionHotWritable(runtime, sessionId);

  const kind = Reflect.get(action, "kind");
  const pending = listPendingAdmits(
    readSessionEvents(runtime.store, sessionId),
    sessionId,
  );
  const target = pending.find((a) => a.admitId === itemId);
  if (!target) {
    return {
      ok: false,
      error: { code: "queue-item-not-found", message: queueItemNotFoundMessage(itemId) },
    };
  }

  const maps = {
    admitRpcMap: runtime.admitRpcMap,
    rpcAdmitMap: runtime.rpcAdmitMap,
  };

  try {
    if (kind === "remove") {
      withdrawAdmit(runtime.store, sessionId, itemId);
      // Purge echo + Face wire reverse keys (requestId often ≠ Face rpcId).
      const rpc = runtime.admitRpcMap.get(itemId);
      runtime.admitRpcMap.delete(itemId);
      if (rpc) runtime.rpcAdmitMap.delete(rpc);
      for (const [key, id] of [...runtime.rpcAdmitMap]) {
        if (id === itemId) runtime.rpcAdmitMap.delete(key);
      }
    } else if (kind === "steer") {
      if (!runtime.drain.isActive(sessionId)) {
        return {
          ok: false,
          error: {
            code: "steer-unavailable",
            message: "agent is not running",
          },
        };
      }
      runtime.withQueuePublishSuppressed(() => {
        rewritePendingAdmit(
          runtime.store,
          sessionId,
          itemId,
          target.content,
          "steer",
          maps,
        );
      });
      runtime.drain.wake(sessionId);
    } else if (kind === "edit") {
      const content = (action as { content?: unknown }).content;
      if (!Array.isArray(content) || content.length === 0) {
        return {
          ok: false,
          error: { code: "invalid-payload", message: "edit.content required" },
        };
      }
      const parts = content as readonly Record<string, unknown>[];
      const needsDurable = parts.some(
        (p) =>
          (p.type === "image" || p.type === "file") &&
          typeof p.data === "string",
      );
      let nextContent: MessageContent;
      if (needsDurable) {
        if (!runtime.attachments) {
          return {
            ok: false,
            error: {
              code: "attachment-unavailable",
              message: "attachment store not configured",
            },
          };
        }
        const startIndex = sessionImageStartIndex(
          readSessionEvents(runtime.store, sessionId),
        );
        const durable = await durablePromptContent(
          parts as PromptWirePart[],
          runtime.attachments,
          { imageStartIndex: startIndex },
        );
        if (!durable.ok) {
          return {
            ok: false,
            error: { code: durable.code, message: durable.message },
          };
        }
        nextContent = durable.content;
      } else {
        // Durable ContentBlock[] (keep existing image/file refs) or text-only.
        const blocks = parts.filter((p) => typeof p.type === "string");
        const onlyText = blocks.every((p) => p.type === "text");
        if (onlyText) {
          const text = blocks
            .map((p) => (typeof p.text === "string" ? p.text : ""))
            .join("");
          if (!text.trim()) {
            return {
              ok: false,
              error: { code: "invalid-payload", message: "edit text empty" },
            };
          }
          nextContent = text;
        } else {
          nextContent = blocks as unknown as MessageContent;
          const flat = flattenText(nextContent);
          const hasAtt = blocks.some(
            (p) => p.type === "image" || p.type === "file",
          );
          if (!flat.trim() && !hasAtt) {
            return {
              ok: false,
              error: { code: "invalid-payload", message: "edit content empty" },
            };
          }
        }
      }
      runtime.withQueuePublishSuppressed(() => {
        rewritePendingAdmit(
          runtime.store,
          sessionId,
          itemId,
          nextContent,
          target.delivery,
          maps,
        );
      });
    } else {
      return {
        ok: false,
        error: {
          code: "invalid-payload",
          message: "action.kind must be edit|remove|steer",
        },
      };
    }
  } catch (err) {
    if (err instanceof AdmitNotPendingError) {
      return {
        ok: false,
        error: { code: "queue-item-not-found", message: err.message },
      };
    }
    throw err;
  }

  runtime.publishQueue(sessionId);
  return { ok: true, value: { accepted: true } };
};

/** Shared Status snapshot (`/status` · Overview Status tab). */
export { sessionTools } from "../session-tools.js";

export const sessionStatus: FaceHandler = async (runtime, _rpcId, payload) => {
  const p = asRecord(payload);
  const sessionId = String(p.sessionId ?? "").trim();
  if (!sessionId) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "sessionId required" },
    };
  }
  if (!runtime.store.has(sessionId)) {
    return {
      ok: false,
      error: { code: "session-not-found", message: sessionNotFoundMessage(sessionId) },
    };
  }
  return {
    ok: true,
    value: buildSessionStatusSnapshot(runtime, sessionId),
  };
};

/**
 * Local offline rollout-trace graph (spawn / message / tool edges).
 * Debug-only — not OTLP, not upload. Same reducer as export `trace/state.json`.
 */
export const sessionRolloutTrace: FaceHandler = async (
  runtime,
  _rpcId,
  payload,
) => {
  const p = asRecord(payload);
  const sessionId = String(p.sessionId ?? "").trim();
  if (!sessionId) {
    return {
      ok: false,
      error: { code: "invalid-payload", message: "sessionId required" },
    };
  }
  if (!runtime.store.has(sessionId)) {
    return {
      ok: false,
      error: { code: "session-not-found", message: sessionNotFoundMessage(sessionId) },
    };
  }
  const includeDescendants = p.includeDescendants !== false;
  const ids = includeDescendants
    ? [sessionId, ...collectRolloutDescendants(runtime, sessionId)]
    : [sessionId];
  const eventsBySession: Record<string, ReturnType<typeof readSessionEvents>> =
    {};
  for (const id of ids) {
    if (!runtime.store.has(id)) continue;
    eventsBySession[id] = readSessionEvents(runtime.store, id);
  }
  const links = includeDescendants
    ? ids.flatMap((id) => [...runtime.subagents.list(id)])
    : [...runtime.subagents.list(sessionId)];
  return {
    ok: true,
    value: buildRolloutTraceState({
      rootSessionId: sessionId,
      eventsBySession,
      links: links.map((link) => ({
        parentSessionId: link.parentSessionId,
        childSessionId: link.childSessionId,
        mode: link.mode,
        label: link.label,
      })),
    }),
  };
};

function collectRolloutDescendants(
  runtime: FaceRuntime,
  rootId: string,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>([rootId]);
  const queue = [rootId];
  while (queue.length > 0) {
    const id = queue.shift()!;
    for (const link of runtime.subagents.list(id)) {
      if (seen.has(link.childSessionId)) continue;
      seen.add(link.childSessionId);
      out.push(link.childSessionId);
      queue.push(link.childSessionId);
    }
  }
  return out;
}
