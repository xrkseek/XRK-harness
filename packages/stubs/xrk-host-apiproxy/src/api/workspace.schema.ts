/**
 * workspace domain zod schemas (names derived from map keys). The
 * WorkspaceId brand cast lives in sessions.schema (see the note there) and
 * is re-exported here as the domain-local name.
 */

import { z } from 'zod'
import type { RequestPayload, ResponseValue } from './rpc-map.ts'
import type { Wire } from './rpc.schema.ts'
import type { WorkspaceView } from './workspace.ts'
import { sessionIdSchema, workspaceIdSchema } from './sessions.schema.ts'

export { workspaceIdSchema } from './sessions.schema.ts'

const channelToolPolicySchema = z.object({
  mode: z.enum(['allow', 'deny']),
  names: z.array(z.string()).max(128),
})

const channelDeploySchema = z.object({
  version: z.literal(1),
  workspaceId: z.string(),
  title: z.string(),
  members: z.array(z.string()),
  toolSurface: z.string(),
  injectProfile: z.string(),
  bridges: z.array(z.string()),
  hang: z.enum(['sunflower', 'coding', 'both']),
  seed: z.boolean().optional(),
  tools: channelToolPolicySchema.optional(),
  extraWritableRoots: z.array(z.string()).optional(),
})

/** WorkspaceView row of every workspace.* response. */
export const workspaceViewSchema = z.object({
  workspaceId: workspaceIdSchema,
  path: z.string(),
  title: z.string(),
  sessionIds: z.array(sessionIdSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
  kind: z.enum(['project', 'agent-home', 'channel']).optional(),
  boundMemberId: z.string().optional(),
  boundMemberAppearance: z.object({
    shape: z.string(),
    color: z.string(),
    kit: z.string().optional(),
    kitHat: z.string().optional(),
    kitGlasses: z.string().optional(),
    kitHeld: z.string().optional(),
    overlayHat: z.string().optional(),
    overlayGlasses: z.string().optional(),
    overlayHeld: z.string().optional(),
  }).optional(),
  channel: z.object({
    toolSurface: z.string(),
    bridges: z.array(z.string()),
    bridgeState: z.enum(['wired', 'disconnected', 'error', 'unknown']),
    seed: z.boolean().optional(),
    hintKey: z.enum(['a2a', 'acp', 'lightTools', 'im', 'custom']),
    hang: z.enum(['sunflower', 'coding', 'both']),
    injectProfile: z.string(),
    tools: channelToolPolicySchema.optional(),
    extraWritableRoots: z.array(z.string()).optional(),
  }).optional(),
}) satisfies z.ZodType<Wire<WorkspaceView>>

/** workspace.list request payload (empty object literal). */
export const workspaceListRequestSchema = z.object({}) satisfies z.ZodType<Wire<RequestPayload<'workspace.list'>>>

/** workspace.list response value. */
export const workspaceListValueSchema = z.object({
  items: z.array(workspaceViewSchema),
  archivedSessionIds: z.array(sessionIdSchema),
  pinnedSessionIds: z.array(sessionIdSchema),
  pinnedWorkspaceIds: z.array(workspaceIdSchema).default([]),
}) satisfies z.ZodType<Wire<ResponseValue<'workspace.list'>>>

/** workspace.create request payload: the existing directory to adopt. */
export const workspaceCreateRequestSchema = z.object({
  path: z.string(),
}) satisfies z.ZodType<Wire<RequestPayload<'workspace.create'>>>

/** workspace.create response value. */
export const workspaceCreateValueSchema = z.object({
  workspace: workspaceViewSchema,
  created: z.boolean(),
}) satisfies z.ZodType<Wire<ResponseValue<'workspace.create'>>>

/** workspace.createChannel — user outsource sandbox + DeployManifest.
 * path optional: omit → Host mints under `{XRK_HOME}/channel-sandboxes/`. */
export const workspaceCreateChannelRequestSchema = z.object({
  path: z.string().optional(),
  title: z.string().optional(),
  hang: z.enum(['sunflower', 'coding', 'both']).optional(),
  injectProfile: z.enum(['company', 'seat', 'sandbox-thin', 'sandbox-zero']).optional(),
  toolSurface: z.enum([
    'im-channel',
    'a2a-peer',
    'acp-editor',
    'opencode-compat',
    'custom',
  ]).optional(),
  bridges: z.array(z.enum(['im-gateway', 'a2a', 'acp', 'none', 'custom'])).optional(),
  members: z.array(z.string()).optional(),
  tools: channelToolPolicySchema.optional(),
  extraWritableRoots: z.array(z.string()).optional(),
}) satisfies z.ZodType<Wire<RequestPayload<'workspace.createChannel'>>>

export const workspaceCreateChannelValueSchema = z.object({
  workspace: workspaceViewSchema,
  created: z.boolean(),
  deploy: channelDeploySchema.optional(),
}) satisfies z.ZodType<Wire<ResponseValue<'workspace.createChannel'>>>

/** workspace.patchChannel — manager revises DeployManifest (+ optional title). */
export const workspacePatchChannelRequestSchema = z.object({
  workspaceId: workspaceIdSchema,
  title: z.string().optional(),
  hang: z.enum(['sunflower', 'coding', 'both']).optional(),
  injectProfile: z.enum(['company', 'seat', 'sandbox-thin', 'sandbox-zero']).optional(),
  toolSurface: z.enum([
    'im-channel',
    'a2a-peer',
    'acp-editor',
    'opencode-compat',
    'custom',
  ]).optional(),
  tools: channelToolPolicySchema.nullable().optional(),
  extraWritableRoots: z.array(z.string()).optional(),
}) satisfies z.ZodType<Wire<RequestPayload<'workspace.patchChannel'>>>

export const workspacePatchChannelValueSchema = z.object({
  workspace: workspaceViewSchema,
  deploy: channelDeploySchema.optional(),
}) satisfies z.ZodType<Wire<ResponseValue<'workspace.patchChannel'>>>

/** workspace.rename request payload: the new title must be non-blank. */
export const workspaceRenameRequestSchema = z.object({
  workspaceId: workspaceIdSchema,
  title: z.string(),
}).refine(
  payload => payload.title.trim() !== '',
  { message: 'workspace.rename requires a non-blank title' },
) satisfies z.ZodType<Wire<RequestPayload<'workspace.rename'>>>

/** workspace.rename response value. */
export const workspaceRenameValueSchema = z.object({
  workspace: workspaceViewSchema,
}) satisfies z.ZodType<Wire<ResponseValue<'workspace.rename'>>>

/** workspace.delete request payload. */
export const workspaceDeleteRequestSchema = z.object({
  workspaceId: workspaceIdSchema,
}) satisfies z.ZodType<Wire<RequestPayload<'workspace.delete'>>>

/** workspace.delete response value. */
export const workspaceDeleteValueSchema = z.object({
  deleted: z.literal(true),
}) satisfies z.ZodType<Wire<ResponseValue<'workspace.delete'>>>

/** workspace.insertBefore request payload (anchor omitted = append to end). */
export const workspaceInsertBeforeRequestSchema = z.object({
  workspaceId: workspaceIdSchema,
  beforeWorkspaceId: workspaceIdSchema.optional(),
}) satisfies z.ZodType<Wire<RequestPayload<'workspace.insertBefore'>>>

/** workspace.insertBefore response value: the complete durable display order. */
export const workspaceInsertBeforeValueSchema = z.object({
  workspaceIds: z.array(workspaceIdSchema),
  pinnedWorkspaceIds: z.array(workspaceIdSchema).default([]),
}) satisfies z.ZodType<Wire<ResponseValue<'workspace.insertBefore'>>>

/** workspace.insertSessionBefore request payload (anchor omitted = append to end). */
export const workspaceInsertSessionBeforeRequestSchema = z.object({
  workspaceId: workspaceIdSchema,
  sessionId: sessionIdSchema,
  beforeSessionId: sessionIdSchema.optional(),
}) satisfies z.ZodType<Wire<RequestPayload<'workspace.insertSessionBefore'>>>

/** workspace.insertSessionBefore response value. */
export const workspaceInsertSessionBeforeValueSchema = z.object({
  workspace: workspaceViewSchema,
}) satisfies z.ZodType<Wire<ResponseValue<'workspace.insertSessionBefore'>>>

/** workspace.archiveSession request payload. */
export const workspaceArchiveSessionRequestSchema = z.object({
  sessionId: sessionIdSchema,
  /** Stop running turn/jobs/subagents and archive anyway (after UI confirm). */
  force: z.boolean().optional(),
}) satisfies z.ZodType<Wire<RequestPayload<'workspace.archiveSession'>>>

/** workspace.archiveSession response value: archive + pin sets (pin may drop). */
export const workspaceArchiveSessionValueSchema = z.object({
  archivedSessionIds: z.array(sessionIdSchema),
  pinnedSessionIds: z.array(sessionIdSchema),
  /** Present when force stopped live work; same shape as session-active.activity. */
  stoppedActivity: z.array(z.object({
    kind: z.string(),
    id: z.string(),
    title: z.string(),
  })).optional(),
}) satisfies z.ZodType<Wire<ResponseValue<'workspace.archiveSession'>>>

/** workspace.unarchiveSession request payload. */
export const workspaceUnarchiveSessionRequestSchema = z.object({
  sessionId: sessionIdSchema,
}) satisfies z.ZodType<Wire<RequestPayload<'workspace.unarchiveSession'>>>

/** workspace.unarchiveSession response value: the full updated archive set. */
export const workspaceUnarchiveSessionValueSchema = z.object({
  archivedSessionIds: z.array(sessionIdSchema),
}) satisfies z.ZodType<Wire<ResponseValue<'workspace.unarchiveSession'>>>

/** workspace.pinSession request payload. */
export const workspacePinSessionRequestSchema = z.object({
  sessionId: sessionIdSchema,
}) satisfies z.ZodType<Wire<RequestPayload<'workspace.pinSession'>>>

/** workspace.pinSession response value: both sets (archive may drop). */
export const workspacePinSessionValueSchema = z.object({
  archivedSessionIds: z.array(sessionIdSchema),
  pinnedSessionIds: z.array(sessionIdSchema),
}) satisfies z.ZodType<Wire<ResponseValue<'workspace.pinSession'>>>

/** workspace.unpinSession request payload. */
export const workspaceUnpinSessionRequestSchema = z.object({
  sessionId: sessionIdSchema,
}) satisfies z.ZodType<Wire<RequestPayload<'workspace.unpinSession'>>>

/** workspace.unpinSession response value: the full updated pin set. */
export const workspaceUnpinSessionValueSchema = z.object({
  pinnedSessionIds: z.array(sessionIdSchema),
}) satisfies z.ZodType<Wire<ResponseValue<'workspace.unpinSession'>>>

/** workspace.pinWorkspace request payload. */
export const workspacePinWorkspaceRequestSchema = z.object({
  workspaceId: workspaceIdSchema,
}) satisfies z.ZodType<Wire<RequestPayload<'workspace.pinWorkspace'>>>

/** workspace.pinWorkspace response value. */
export const workspacePinWorkspaceValueSchema = z.object({
  pinnedWorkspaceIds: z.array(workspaceIdSchema),
  workspaceIds: z.array(workspaceIdSchema),
}) satisfies z.ZodType<Wire<ResponseValue<'workspace.pinWorkspace'>>>

/** workspace.unpinWorkspace request payload. */
export const workspaceUnpinWorkspaceRequestSchema = z.object({
  workspaceId: workspaceIdSchema,
}) satisfies z.ZodType<Wire<RequestPayload<'workspace.unpinWorkspace'>>>

/** workspace.unpinWorkspace response value. */
export const workspaceUnpinWorkspaceValueSchema = z.object({
  pinnedWorkspaceIds: z.array(workspaceIdSchema),
  workspaceIds: z.array(workspaceIdSchema),
}) satisfies z.ZodType<Wire<ResponseValue<'workspace.unpinWorkspace'>>>
