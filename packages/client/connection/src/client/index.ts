/**
 * Browser wire client. The plugin selects fixture or HTTP transport, provides
 * the shared API client, and lets the runtime object layer start the stream
 * controller with its sinks.
 */
import type { Context } from '@xrkseek/cordis'
import type { HostDescription, IApiClient } from './api.ts'
import { ConnectionController, type ConnectionConfig, type ConnectionPhase, type ConnectionSinks, type ConnectionState } from './connection.ts'
import { FixtureApiClient } from './fixture.ts'
import { WebApiClient } from './web-api-client.ts'
import { createWebConnectionRpc } from './rpc.ts'
import {
  isLocalHostSurface,
  resolveClientAccessPlane,
  type ClientAccessPlane,
} from '../loopback-hostname.ts'
import type { ClientConnectionRpc } from '../rpc.ts'

// ---- Contract re-exports (browser-safe apiproxy channels + core types) ----
export type {
  ApiProxy, SessionsApi, SessionSearchItem, SessionSummary, PromptContentPart, HostApi, EventsApi, MuxFrame, HostFrame,
  ApprovalResponsePayload, QuestionResponsePayload, HistoryEntry, ToolEventView,
  DirectoryEntry, DirectoryListing, DirectoryPlace,
  ToolCallView, ToolResultView, WorkspaceApi, WorkspaceId, WorkspaceView,
  SessionToolEntry, SessionToolsValue, SessionToolsDisclosure, SessionToolsContextCost, SessionToolSurface,
  SkillsApi, SkillEntry, SkillListValue, SkillListWorkspace, SkillListContextCost,
  InjectDocumentEntry, SkillReadValue,
  ModelCatalogFailure, ModelCatalogModel, ModelProviderGroup, ModelReasoning,
  MessageId, ModelReasoningEffort, ModelSelection, QueueAction, QueuedInboxItem, SessionModels,
  SubagentsApi, SubagentAddress, SubagentCatalog, SubagentListEntry, SubagentPromptReceipt,
  BandNode, BandSnapshot, JobView, TurnOutlineEntry,
  RpcRequest, RpcResponse, RpcResult, RpcError, RpcErrorCode,
  ClientRequest, ServerResponse, ServerRequest, ClientResponse, RpcMessage, RpcReceipt,
  HostDescription, IApiClient, SessionId, SessionEvent, ContentBlock, StreamChunk,
  GoalsApi, GoalRef,
  SettingsApi, SettingsNamespaceView, SettingsPathOpView, SettingsSecretView,
  CredentialsApi, CredentialView, ConfigurableProviderView, DiscoveredModelView, LlmApi,
} from './api.ts'
export {
  RpcId,
  AbstractApiClient,
  transportError,
} from './api.ts'

// Connection loop types are public through ConnectionHandle.start; the
// controller remains package-internal.
export type { ConnectionConfig, ConnectionPhase, ConnectionSinks, ConnectionState }
export type { ClientAccessPlane } from '../loopback-hostname.ts'
export type { ReleaseMismatch, ReleaseMismatchKind } from '../release-mismatch.ts'
export type { ClientConnectionRpc } from '../rpc.ts'

/**
 * Page global set by the Desktop shell when the renderer owns the private Host
 * (custom protocol + pipe Fetch). Absent in the served web app.
 */
export interface XrkClientTransportHooks {
  /** When true, `isLoopback` is true regardless of page hostname (desktop owns Host). */
  readonly ownsHost?: boolean
  /**
   * Desktop: resolve once Host Fetch is attached to xrk-app://.
   * Connection waits here so first paint does not burn into retry:backoff.
   */
  whenHostReady?: () => Promise<void>
  /**
   * Desktop: Host Fetch just became ready — kick Face out of retry:backoff.
   */
  subscribeHostReady?: (listener: () => void) => () => void
  /**
   * Desktop: after restart budget exhaustion, ask the shell to bring Host up again.
   */
  requestHostRebring?: () => void | Promise<void>
  /**
   * Optional Face HTTP origin override for non-page carriers. When unset,
   * unary uses `location.origin` (Desktop: `xrk-app://app`).
   */
  readonly apiBase?: string
}

interface XrkClientTransportGlobal {
  __XRK_TRANSPORT__?: XrkClientTransportHooks
}

/** Observable Host description published by each completed connection handshake. */
export interface HostDescriptionSource {
  /** Latest connected-generation description; absent before connect and while reconnecting. */
  getSnapshot(): HostDescription | undefined
  /** Subscribe to description replacement and connection loss. */
  subscribe(listener: () => void): () => void
}

/** Observable coarse connection state for UI chrome and composer gating. */
export interface ConnectionStateSource {
  /** Latest state; undefined before the first connected generation. */
  getSnapshot(): ConnectionState | undefined
  /** Subscribe to state transitions (deduplicated). */
  subscribe(listener: () => void): () => void
}

/** Observable handshake / backoff phase for spinner labels. */
export interface ConnectionPhaseSource {
  /** Latest phase; undefined when connected or before the loop starts. */
  getSnapshot(): ConnectionPhase | undefined
  /** Subscribe to phase transitions (deduplicated). */
  subscribe(listener: () => void): () => void
}

/** Required services (none — this is the wire root). */
export const inject: string[] = []

/**
 * The ctx.connection service API: the API client plus a one-shot
 * controller starter (the runtime plugin supplies sinks when its object layer
 * is ready — connection stays consumer-agnostic).
 */
export interface ConnectionHandle {
  /** Shared api client (fixture or real, decided at boot from the page URL). */
  readonly api: IApiClient
  /**
   * Privileged UX surface (Settings host persistence, native open gates):
   * **local** (127 / Desktop / LAN IP) or **operator-pin** UX marker after Host
   * PIN. Re-read on each access. Not a Host credential — Face still requires
   * HttpOnly PIN / session on the wire.
   */
  readonly isLoopback: boolean
  /**
   * Local Host plane only (127 / Desktop / private LAN / xrk-app). Never true
   * from PIN UI cookies alone — keep PIN remote separate from desktop/loopback.
   */
  readonly isLocalHost: boolean
  /** Resolved client access plane (`local` · `operator-pin` · `remote`). */
  readonly accessPlane: ClientAccessPlane
  /** Generation-scoped Host facts, including native path-open capability. */
  readonly hostDescription: HostDescriptionSource
  /** Coarse reconnect/connected state for product chrome. */
  readonly connectionState: ConnectionStateSource
  /** Handshake / backoff phase for spinner labels (parallel to connectionState). */
  readonly connectionPhase: ConnectionPhaseSource
  /** Generic logical RPC channels over the same Connection transport. */
  readonly rpc: ClientConnectionRpc
  /**
   * Start the connect/pump/reconnect loop with the consumer's frame sinks.
   * One consumer owns the streams (the runtime object layer); a second call
   * throws.
   * @param sinks - frame/state callbacks.
   * @param config - reconnect/backoff tunables.
   * @returns stop handle for the loop.
   */
  start(sinks: ConnectionSinks, config?: ConnectionConfig): { stop(): void }
  /** Reset backoff and replace the live generation or retry delay immediately. */
  reconnect(): void
}

/**
 * Client plugin body: pick the api by page mode and provide ctx.connection.
 * @param ctx - client cordis context.
 */
export function apply(ctx: Context): void {
  const pageLocation = typeof location === 'undefined' ? undefined : location
  const transport = (globalThis as XrkClientTransportGlobal).__XRK_TRANSPORT__
  const fixture = pageLocation !== undefined && new URLSearchParams(pageLocation.search).has('fixture')
  const fixtureClient = fixture ? new FixtureApiClient() : undefined
  const api: IApiClient = fixtureClient ?? new WebApiClient()
  const rpc = fixtureClient?.rpc ?? createWebConnectionRpc()
  let started = false
  let controller: ConnectionController | undefined
  let description: HostDescription | undefined
  let connectionState: ConnectionState | undefined
  let connectionPhase: ConnectionPhase | undefined
  const descriptionListeners = new Set<() => void>()
  const stateListeners = new Set<() => void>()
  const phaseListeners = new Set<() => void>()
  const publishDescription = (next: HostDescription | undefined): void => {
    if (Object.is(description, next)) return
    description = next
    for (const listener of [...descriptionListeners]) {
      try {
        listener()
      } catch (error) {
        console.error('[web-runtime] host-description listener threw:', error)
      }
    }
  }
  const publishState = (next: ConnectionState | undefined): void => {
    if (Object.is(connectionState, next)) return
    connectionState = next
    for (const listener of [...stateListeners]) {
      try {
        listener()
      } catch (error) {
        console.error('[web-runtime] connection-state listener threw:', error)
      }
    }
  }
  const publishPhase = (next: ConnectionPhase | undefined): void => {
    if (Object.is(connectionPhase, next)) return
    connectionPhase = next
    for (const listener of [...phaseListeners]) {
      try {
        listener()
      } catch (error) {
        console.error('[web-runtime] connection-phase listener threw:', error)
      }
    }
  }
  const privilegeOptions = {
    ownsHost: transport?.ownsHost === true,
    ...(pageLocation === undefined ? {} : { pageLocation }),
  }
  // Sync PIN UX marker before SettingsScopeBinder reads isLoopback
  // (bind freezes host vs memory persistence). Local plane needs no sync.
  resolveClientAccessPlane(privilegeOptions)
  const handle: ConnectionHandle = {
    api,
    // Live getters share one resolve path (local · operator-pin · remote).
    get accessPlane() {
      return resolveClientAccessPlane(privilegeOptions)
    },
    get isLoopback() {
      return resolveClientAccessPlane(privilegeOptions) !== 'remote'
    },
    get isLocalHost() {
      return isLocalHostSurface(privilegeOptions)
    },
    hostDescription: {
      getSnapshot: () => description,
      subscribe: (listener) => {
        descriptionListeners.add(listener)
        return () => { descriptionListeners.delete(listener) }
      },
    },
    connectionState: {
      getSnapshot: () => connectionState,
      subscribe: (listener) => {
        stateListeners.add(listener)
        return () => { stateListeners.delete(listener) }
      },
    },
    connectionPhase: {
      getSnapshot: () => connectionPhase,
      subscribe: (listener) => {
        phaseListeners.add(listener)
        return () => { phaseListeners.delete(listener) }
      },
    },
    rpc,
    reconnect() {
      // Main clears sticky failure inside rebring; await IPC so waitUntil does
      // not race a still-sticky hostFailedGet (that rejects once and looks like
      // "click twice to reconnect").
      const bring = transport?.requestHostRebring?.()
      if (bring !== undefined) {
        void Promise.resolve(bring).finally(() => {
          controller?.reconnect()
        })
        return
      }
      controller?.reconnect()
    },
    start(sinks, config) {
      if (started) throw new Error('connection: the stream loop is already owned by another consumer')
      started = true
      const describeBeforeStreams =
        config?.describeBeforeStreams ?? pageLocation?.protocol === 'xrk-app:'
      const waitUntil =
        config?.waitUntil
        ?? (pageLocation?.protocol === 'xrk-app:' && transport?.whenHostReady
          ? () => transport.whenHostReady!()
          : undefined)
      const waitUntilTimeoutMs =
        config?.waitUntilTimeoutMs
        ?? (pageLocation?.protocol === 'xrk-app:' ? 45_000 : undefined)
      controller = new ConnectionController(api, {
        ...sinks,
        onConnected: (next) => {
          publishDescription(next)
          // A description subscriber may synchronously stop the loop. In that
          // case publishDescription(undefined) has already retracted this
          // generation, so do not leak its stale connected notification to
          // the consumer sink afterward.
          if (!Object.is(description, next)) return
          sinks.onConnected?.(next)
        },
        onStateChange: (state) => {
          if (state === 'reconnecting') publishDescription(undefined)
          publishState(state)
          sinks.onStateChange?.(state)
        },
        onPhaseChange: (phase) => {
          publishPhase(phase)
          sinks.onPhaseChange?.(phase)
        },
      }, {
        ...(config ?? {}),
        describeBeforeStreams,
        ...(waitUntilTimeoutMs !== undefined ? { waitUntilTimeoutMs } : {}),
        ...(waitUntil ? { waitUntil } : {}),
      })
      const unsubHostReady = transport?.subscribeHostReady?.(() => {
        controller?.kickFromHostReady()
      })
      controller.start()
      return {
        stop: () => {
          unsubHostReady?.()
          controller?.stop()
          controller = undefined
          publishDescription(undefined)
          publishState(undefined)
          publishPhase(undefined)
        },
      }
    },
  }
  ctx.provide('connection', handle)
}
