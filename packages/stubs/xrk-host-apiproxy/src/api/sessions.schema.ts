/**
 * sessions domain zod schemas (names derived from map keys: sessionListRequestSchema /
 * sessionListValueSchema). SessionEvent passthrough = strict envelope (type/seq/time) + wide
 * data: the merge-extensible event API keeps an unknown-type branch at the union level,
 * with no field-level passthrough. SessionId brand cast point: sessionIdSchema, and only there.
 */

import { z } from 'zod'
import type { SessionEvent, SessionId } from '@xrkseek/xrk-session/types'
import type { MessageId } from '@xrkseek/xrk-llm/brand'
import type { RequestPayload, ResponseValue } from './rpc-map.ts'
import type { Wire } from './rpc.schema.ts'
import type {
  HistoryEntry, ModelCatalogFailure, ModelCatalogModel, ModelProviderGroup, ModelReasoning,
  ModelReasoningEffort, ModelSelection, SessionListMetadata, SessionProjectionsBlock, SessionSearchItem, SessionSummary,
  SessionToolEntry, SessionToolsValue,
} from './sessions.ts'
import type { ToolEventView } from './events.ts'
import type {
  AttachmentIdType, FileAttachmentRef, ImageAttachmentLimits, ImageAttachmentRef,
} from '@xrkseek/xrk-attachment'
import type { WorkspaceId } from './workspace.ts'
import {
  SESSION_SEARCH_RESULT_LIMIT,
  SESSION_SEARCH_SNIPPET_MAX_CODE_POINTS,
  truncateUnicodeCodePoints,
} from './session-search.ts'

/** SessionId: one brand cast after schema validation (the only cast point in this domain). */
export const sessionIdSchema = z.string().min(1) as unknown as z.ZodType<SessionId>

/** MessageId: one brand cast after non-empty string validation. */
export const messageIdSchema = z.string().min(1) as unknown as z.ZodType<MessageId>

/**
 * WorkspaceId: the workspace domain's one brand cast. Hosted here rather
 * than in workspace.schema because session.create references it while
 * workspace.schema references sessionIdSchema — schema modules must stay a
 * DAG (both casts used at module top level; a cycle is a load-time TDZ).
 */
export const workspaceIdSchema = z.string().min(1) as unknown as z.ZodType<WorkspaceId>

/** SessionEvent passthrough: strict envelope, wide data (the client fold handles unknown types via its documented default). */
export const sessionEventSchema = z.object({
  type: z.string(),
  seq: z.number().int().nonnegative(),
  time: z.number(),
  data: z.unknown(),
  sourceEventSeqs: z.array(z.number()).optional(),
  surfaceOp: z.unknown().optional(),
  ignorable: z.literal(true).optional(),
}) as unknown as z.ZodType<SessionEvent>

/** Coarse durable origin on list / host frames (Face `subagent` | `fork` | `im`). */
export const sessionOriginSchema = z
  .enum(["subagent", "fork", "im"])
  .or(z.string())
  .optional()
  .transform((value): "subagent" | "fork" | "im" | undefined =>
    value === "subagent" || value === "fork" || value === "im"
      ? value
      : undefined,
  );

/** SessionSummary row of session.list (`projections` reuses the history block's shape and schema). */
export const sessionSummarySchema = z.object({
  sessionId: sessionIdSchema,
  updatedAt: z.number(),
  running: z.boolean(),
  blank: z.boolean(),
  parentSessionId: sessionIdSchema.optional(),
  origin: sessionOriginSchema,
  cwd: z.string().optional(),
  agentPreset: z.string().optional(),
  injectProfile: z.string().optional(),
  channelSurface: z.string().optional(),
  channelTemplate: z.string().optional(),
  mainline: z.string().optional(),
  mainlineId: z.string().optional(),
  sideline: z.string().optional(),
  memberId: z.string().optional(),
  projections: z.lazy(() => sessionProjectionsBlockSchema).optional(),
}) as unknown as z.ZodType<Wire<SessionSummary>>

/**
 * Parse list rows independently: one invalid summary must not empty the
 * sidebar (v0.4.0-rc.1…v0.4.4: `origin: "fork"` failed the whole array).
 */
function parseSessionListItems(rows: unknown[]): Wire<SessionSummary>[] {
  const items: Wire<SessionSummary>[] = [];
  for (const row of rows) {
    const parsed = sessionSummarySchema.safeParse(row);
    if (parsed.success) {
      items.push(parsed.data);
      continue;
    }
    const sessionId =
      row !== null &&
      typeof row === "object" &&
      "sessionId" in row &&
      typeof (row as { sessionId: unknown }).sessionId === "string"
        ? (row as { sessionId: string }).sessionId
        : "?";
    const issue = parsed.error.issues[0];
    console.warn(
      `[apiproxy] session.list: dropped row ${sessionId}` +
        (issue ? `: ${issue.path.join(".")} ${issue.message}` : ""),
    );
  }
  return items;
}

/** session.list request payload (cursor is a reserved seat, unimplemented in v1). */
export const sessionListRequestSchema = z.object({
  cursor: z.string().optional(),
}) satisfies z.ZodType<Wire<RequestPayload<'session.list'>>>

/** session.list response value. */
export const sessionListValueSchema: z.ZodType<Wire<ResponseValue<'session.list'>>> = z.object({
  items: z.array(z.unknown()).transform(parseSessionListItems),
}) as unknown as z.ZodType<Wire<ResponseValue<'session.list'>>>

/** Fixed wire bound for one interactive sidebar query. */
const SESSION_SEARCH_QUERY_MAX_CHARS = 500

/** session.search request payload. */
export const sessionSearchRequestSchema = z.object({
  query: z.string().trim().min(1).max(SESSION_SEARCH_QUERY_MAX_CHARS)
    .refine(query => !query.includes('\0'), { message: 'search query must not contain NUL' }),
  /** Opaque continuation from a prior response when `hasMore` was true. */
  cursor: z.string().min(1).optional(),
}) satisfies z.ZodType<Wire<RequestPayload<'session.search'>>>

/** One session.search result. */
export const sessionSearchItemSchema = z.object({
  sessionId: sessionIdSchema,
  snippet: z.string().refine(
    snippet => truncateUnicodeCodePoints(
      snippet,
      SESSION_SEARCH_SNIPPET_MAX_CODE_POINTS,
    ) === snippet,
    { message: `search snippet must contain at most ${SESSION_SEARCH_SNIPPET_MAX_CODE_POINTS} Unicode code points` },
  ),
}) satisfies z.ZodType<Wire<SessionSearchItem>>

/** session.search response value. */
export const sessionSearchValueSchema = z.object({
  items: z.array(sessionSearchItemSchema).max(SESSION_SEARCH_RESULT_LIMIT),
  hasMore: z.boolean(),
  /** Pass back as request `cursor` to fetch the next page of the same query. */
  cursor: z.string().min(1).optional(),
}) satisfies z.ZodType<Wire<ResponseValue<'session.search'>>>

/** Cap for `session.eventWindow` before/after (Face `SESSION_EVENT_WINDOW_MAX`). */
const SESSION_EVENT_WINDOW_MAX = 50

/** session.eventWindow request payload. */
export const sessionEventWindowRequestSchema = z.object({
  sessionId: sessionIdSchema,
  seq: z.number().int().positive(),
  before: z.number().int().min(0).max(SESSION_EVENT_WINDOW_MAX).optional(),
  after: z.number().int().min(0).max(SESSION_EVENT_WINDOW_MAX).optional(),
}) satisfies z.ZodType<Wire<RequestPayload<'session.eventWindow'>>>

/** One row in a session.eventWindow response. */
export const sessionEventWindowRowSchema = z.object({
  seq: z.number().int().positive(),
  type: z.string().min(1),
  ts: z.number(),
})

/** session.eventWindow response value. */
export const sessionEventWindowValueSchema = z.object({
  sessionId: sessionIdSchema,
  seq: z.number().int().positive(),
  startSeq: z.number().int().positive(),
  endSeq: z.number().int().positive(),
  events: z.array(sessionEventWindowRowSchema).max(SESSION_EVENT_WINDOW_MAX * 2 + 1),
}) satisfies z.ZodType<Wire<ResponseValue<'session.eventWindow'>>>

/** session.create request payload (at most one of workspaceId / cwd). */
export const sessionCreateRequestSchema = z.object({
  workspaceId: workspaceIdSchema.optional(),
  cwd: z.string().optional(),
  sessionId: sessionIdSchema.optional(),
  agentPreset: z.string().optional(),
  inheritFrom: sessionIdSchema.optional(),
  /**
   * With parentSessionId: subagent spawn from roster.
   * Without parent: top-level identity session (agent-home workspace required).
   */
  memberId: z.string().optional(),
}).refine(
  payload => payload.workspaceId === undefined || payload.cwd === undefined,
  { message: 'session.create accepts workspaceId or cwd, not both' },
) satisfies z.ZodType<Wire<RequestPayload<'session.create'>>>

/** session.create response value. */
export const sessionCreateValueSchema = z.object({
  sessionId: sessionIdSchema,
  agentPreset: z.string().optional(),
}) satisfies z.ZodType<Wire<ResponseValue<'session.create'>>>

/** session.rename request payload (raw title; host-side normalization decides acceptance). */
export const sessionRenameRequestSchema = z.object({
  sessionId: sessionIdSchema,
  title: z.string(),
}) satisfies z.ZodType<Wire<RequestPayload<'session.rename'>>>

/** session.rename response value (the normalized accepted title and its event seq). */
export const sessionRenameValueSchema = z.object({
  title: z.string().min(1),
  seq: z.number().int().nonnegative(),
}) satisfies z.ZodType<Wire<ResponseValue<'session.rename'>>>

/** session.fork request payload (`atSeq` turn-cut or exclusive `beforeSeq`). */
export const sessionForkRequestSchema = z.object({
  sessionId: sessionIdSchema,
  atSeq: z.number().int().nonnegative().optional(),
  beforeSeq: z.number().int().nonnegative().optional(),
}) satisfies z.ZodType<Wire<RequestPayload<'session.fork'>>>

/** session.fork response value (the child session id). */
export const sessionForkValueSchema = z.object({
  sessionId: sessionIdSchema,
}) satisfies z.ZodType<Wire<ResponseValue<'session.fork'>>>

/** session.truncate request payload (same cut knobs as fork; same session id). */
export const sessionTruncateRequestSchema = z.object({
  sessionId: sessionIdSchema,
  atSeq: z.number().int().nonnegative().optional(),
  beforeSeq: z.number().int().nonnegative().optional(),
}) satisfies z.ZodType<Wire<RequestPayload<'session.truncate'>>>

/** session.truncate response value (optional projections = post-cut reseal baseline). */
export const sessionTruncateValueSchema = z.object({
  sessionId: sessionIdSchema,
  eventCount: z.number().int().nonnegative(),
  projections: z.lazy(() => sessionProjectionsBlockSchema).optional(),
}) satisfies z.ZodType<Wire<ResponseValue<'session.truncate'>>>

/** session.history request payload (beforeSeq/maxMessages page backwards from the window tail). */
export const sessionHistoryRequestSchema = z.object({
  sessionId: sessionIdSchema,
  beforeSeq: z.number().int().nonnegative().optional(),
  maxMessages: z.number().int().positive().optional(),
}) satisfies z.ZodType<Wire<RequestPayload<'session.history'>>>

/** Complete provider/model selection. */
export const modelSelectionSchema = z.object({
  provider: z.string().min(1),
  model: z.string().min(1),
  reasoningEffort: z.string().min(1).optional(),
}) satisfies z.ZodType<Wire<ModelSelection>>

/** One adapter-owned reasoning effort. */
export const modelReasoningEffortSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
}) satisfies z.ZodType<Wire<ModelReasoningEffort>>

/** Exact-model reasoning metadata. */
export const modelReasoningSchema = z.object({
  efforts: z.array(modelReasoningEffortSchema).min(1),
  defaultEffort: z.string().min(1).optional(),
}) satisfies z.ZodType<Wire<ModelReasoning>>

/** One advisory model entry inside a provider group. */
export const modelCatalogModelSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  inputModalities: z.array(z.enum(['text', 'image'])).optional(),
  reasoning: modelReasoningSchema.optional(),
}) satisfies z.ZodType<Wire<ModelCatalogModel>>

/** One successfully loaded provider group. */
export const modelProviderGroupSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  models: z.array(modelCatalogModelSchema),
}) satisfies z.ZodType<Wire<ModelProviderGroup>>

/** One provider-local catalog failure. */
export const modelCatalogFailureSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  message: z.string(),
}) satisfies z.ZodType<Wire<ModelCatalogFailure>>

/**
 * ToolEventView passthrough: lock only the `for` discriminant and the presence
 * of a card-tagged `view` object. The view interior is a host-computed product
 * the client reads without echoing back; deep-validating it would hand-copy
 * the dsh-tools vocabulary into this schema and drift with it.
 */
export const toolEventViewSchema = z.discriminatedUnion('for', [
  z.object({ for: z.literal('call'), view: z.looseObject({ card: z.string() }) }),
  z.object({ for: z.literal('result'), view: z.looseObject({ card: z.string() }) }),
]) as unknown as z.ZodType<ToolEventView>

/** One session.history item: the session event plus its optional host-computed tool view. */
export const historyEntrySchema: z.ZodType<Wire<HistoryEntry>> = z.object({
  event: sessionEventSchema,
  view: toolEventViewSchema.optional(),
}) as unknown as z.ZodType<Wire<HistoryEntry>>

/**
 * Projection baseline passthrough: `values` stays a wide record — each value
 * was already parsed by its provider's own schema on the host side, and
 * deep-validating here would import every domain's schema into the carrier.
 */
export const sessionProjectionsBlockSchema = z.object({
  // -1 = empty log (the lastSeq convention of session/subscribed).
  asOfSeq: z.number().int().min(-1),
  values: z.record(z.string(), z.unknown()),
}) as unknown as z.ZodType<Wire<SessionProjectionsBlock>>

/** Host-side validation for the persisted Session-list projection. */
export const sessionListMetadataProjectionSchema: z.ZodType<SessionListMetadata> = z.object({
  blank: z.boolean(),
  lastPromptAt: z.number().nullable(),
})

/**
 * imageLimits projection unit schema (host-side view validation). zod widens
 * `readonly ImageMediaType[]` to `string[]`; on the JSON wire the two
 * serialize identically, so the cast records exactly that widening.
 */
export const imageLimitsProjectionSchema = z.object({
  maxImageBytes: z.number().int().positive(),
  maxImagesPerMessage: z.number().int().positive(),
  maxMessageImageBytes: z.number().int().positive(),
  maxImagePixels: z.number().int().positive(),
  mediaTypes: z.array(z.string()),
}) as unknown as z.ZodType<ImageAttachmentLimits>

export const fileLimitsProjectionSchema = z.object({
  maxFileBytes: z.number().int().positive(),
  maxFilesPerMessage: z.number().int().positive(),
  maxMessageFileBytes: z.number().int().positive(),
})

/** session.history response value (projections rides the tail page only). */
export const sessionHistoryValueSchema: z.ZodType<Wire<ResponseValue<'session.history'>>> = z.object({
  events: z.array(historyEntrySchema),
  hasMore: z.boolean(),
  projections: sessionProjectionsBlockSchema.optional(),
})

/** session.models request payload. */
export const sessionModelsRequestSchema = z.object({
  sessionId: sessionIdSchema,
}) satisfies z.ZodType<Wire<RequestPayload<'session.models'>>>

/** session.models response value. */
export const sessionModelsValueSchema = z.object({
  // null = Host has no route yet (Settings → Models empty); never "" strings.
  current: modelSelectionSchema.nullable(),
  routable: z.boolean(),
  groups: z.array(modelProviderGroupSchema),
  failures: z.array(modelCatalogFailureSchema),
}) satisfies z.ZodType<Wire<ResponseValue<'session.models'>>>

/** session.selectModel request payload. */
export const sessionSelectModelRequestSchema = z.object({
  sessionId: sessionIdSchema,
  provider: z.string().min(1),
  model: z.string().min(1),
  reasoningEffort: z.string().min(1).optional(),
}) satisfies z.ZodType<Wire<RequestPayload<'session.selectModel'>>>

/** session.selectModel response value. */
export const sessionSelectModelValueSchema = z.object({
  selected: modelSelectionSchema,
}) satisfies z.ZodType<Wire<ResponseValue<'session.selectModel'>>>

/** ContentBlock passthrough: core is merge-extensible — the type discriminant envelope is strict, the rest stays wide. */
export const contentBlockSchema = z.looseObject({ type: z.string() })

/** Raster image media types accepted by the version-one browser wire. */
export const imageMediaTypeSchema = z.union([
  z.literal('image/png'),
  z.literal('image/jpeg'),
  z.literal('image/webp'),
  z.literal('image/gif'),
])

/** Prompt wire content is intentionally narrower than merge-extensible durable core content. */
export const promptContentPartSchema = z.union([
  z.object({
    type: z.literal('text'),
    text: z.string(),
    /** Reader-hidden; model still receives the text (overflow paths, handles). */
    modelOnly: z.literal(true).optional(),
  }),
  z.object({
    type: z.literal('image'),
    attachmentId: z.string().min(1),
  }),
  z.object({
    type: z.literal('image'),
    mediaType: imageMediaTypeSchema,
    data: z.string(),
    name: z.string().optional(),
    /** Absolute OS path when Desktop resolved a drag/drop (not clipboard). */
    sourcePath: z.string().min(1).optional(),
  }),
  z.object({
    type: z.literal('file'),
    attachmentId: z.string().min(1),
  }),
  z.object({
    type: z.literal('file'),
    data: z.string(),
    name: z.string().optional(),
    mediaType: z.string().optional(),
    /** Absolute OS path when Desktop resolved a drag/drop (not clipboard). */
    sourcePath: z.string().min(1).optional(),
  }),
])

/** session.prompt request payload, including optional browser-local request provenance. */
export const sessionPromptRequestSchema = z.object({
  sessionId: sessionIdSchema,
  mode: z.union([z.literal('queue'), z.literal('steer')]),
  content: z.array(promptContentPartSchema),
  clientTimeZone: z.string().optional(),
  requestId: z.string().min(1).optional(),
}) as unknown as z.ZodType<RequestPayload<'session.prompt'>>

/** session.prompt response value (the command slot appears only when the prompt dispatched a slash command). */
export const sessionPromptValueSchema = z.object({
  accepted: z.literal(true),
  command: z.object({
    kind: z.literal('success'),
    text: z.string().optional(),
  }).optional(),
}) satisfies z.ZodType<Wire<ResponseValue<'session.prompt'>>>

/** Opaque attachment id after string-shape validation. */
export const attachmentIdSchema = z.string().min(1) as unknown as z.ZodType<AttachmentIdType>

/** Durable image reference returned from the authenticated session lookup. */
export const imageAttachmentRefSchema = z.object({
  attachmentId: attachmentIdSchema,
  mediaType: imageMediaTypeSchema,
  bytes: z.number().int().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  name: z.string().optional(),
  sourcePath: z.string().min(1).optional(),
}) as unknown as z.ZodType<ImageAttachmentRef>

/**
 * Durable non-image file reference from the same lookup (a TTS clip's MP3, an
 * uploaded document). No intrinsic width/height: the store persists bytes plus
 * a name, and the read path recovers the media type from the extension.
 */
export const fileAttachmentRefSchema = z.object({
  attachmentId: attachmentIdSchema,
  name: z.string().min(1),
  bytes: z.number().int().positive(),
  mediaType: z.string().min(1).optional(),
  sourcePath: z.string().min(1).optional(),
}) as unknown as z.ZodType<FileAttachmentRef>

/** session.attachment request payload. */
export const sessionAttachmentRequestSchema = z.object({
  sessionId: sessionIdSchema,
  attachmentId: attachmentIdSchema,
}) satisfies z.ZodType<Wire<RequestPayload<'session.attachment'>>>

/** session.attachment response value. */
export const sessionAttachmentValueSchema = z.object({
  // Image first: it is the narrow branch (intrinsic size + image-only media
  // type), so a stored clip falls through to the file branch instead of
  // failing the union with invalid width/height.
  attachment: z.union([imageAttachmentRefSchema, fileAttachmentRefSchema]),
  data: z.string(),
}) satisfies z.ZodType<Wire<ResponseValue<'session.attachment'>>>

/** session.updateQueue request payload. */
export const sessionUpdateQueueRequestSchema = z.object({
  sessionId: sessionIdSchema,
  itemId: messageIdSchema,
  action: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('edit'), content: z.array(contentBlockSchema) }),
    z.object({ kind: z.literal('remove') }),
    z.object({ kind: z.literal('steer') }),
  ]),
}) as unknown as z.ZodType<RequestPayload<'session.updateQueue'>>

/** session.updateQueue response value. */
export const sessionUpdateQueueValueSchema = z.object({
  accepted: z.literal(true),
}) satisfies z.ZodType<Wire<ResponseValue<'session.updateQueue'>>>

/** session.cancel request payload. */
export const sessionCancelRequestSchema = z.object({
  sessionId: sessionIdSchema,
}) satisfies z.ZodType<Wire<RequestPayload<'session.cancel'>>>

/** session.cancel response value. */
export const sessionCancelValueSchema = z.object({
  accepted: z.literal(true),
}) satisfies z.ZodType<Wire<ResponseValue<'session.cancel'>>>

/** session.yieldWait request payload. */
export const sessionYieldWaitRequestSchema = z.object({
  sessionId: sessionIdSchema,
}) satisfies z.ZodType<Wire<RequestPayload<'session.yieldWait'>>>

/** session.yieldWait response value. */
export const sessionYieldWaitValueSchema = z.object({
  accepted: z.literal(true),
  detached: z.boolean(),
}) satisfies z.ZodType<Wire<ResponseValue<'session.yieldWait'>>>

/** session.delete request payload. */
export const sessionDeleteRequestSchema = z.object({
  sessionId: sessionIdSchema,
}) satisfies z.ZodType<Wire<RequestPayload<'session.delete'>>>

/** session.delete response value. */
export const sessionDeleteValueSchema = z.object({
  deleted: z.literal(true),
}) satisfies z.ZodType<Wire<ResponseValue<'session.delete'>>>

/** session.tools request payload. */
export const sessionToolsRequestSchema = z.object({
  sessionId: sessionIdSchema,
}) satisfies z.ZodType<Wire<RequestPayload<'session.tools'>>>

const sessionToolEntrySchema = z.object({
  name: z.string().min(1),
  description: z.string(),
  group: z.enum(['preset', 'mcp']),
  surface: z.enum([
    'filesystem', 'shell', 'browser', 'web', 'mcp',
    'agent', 'media', 'settings', 'ui', 'system', 'workspace', 'other',
  ]),
  assignLocale: z.enum(['company', 'general']),
  mcpServer: z.string().min(1).optional(),
  exposure: z.enum(['direct', 'deferred', 'hidden']),
  onModel: z.boolean(),
  schemaChars: z.number().int().nonnegative(),
}) satisfies z.ZodType<Wire<SessionToolEntry>>

/** session.tools response value. */
export const sessionToolsValueSchema = z.object({
  agentPreset: z.string().min(1),
  cwd: z.string().min(1),
  workspaceLabel: z.string().min(1),
  disclosure: z.object({
    direct: z.number().int().nonnegative(),
    deferred: z.number().int().nonnegative(),
    expanded: z.number().int().nonnegative(),
  }),
  contextCost: z.object({
    onModelChars: z.number().int().nonnegative(),
    onModelTokens: z.number().int().nonnegative(),
    deferredOffModelChars: z.number().int().nonnegative(),
    deferredOffModelTokens: z.number().int().nonnegative(),
    deferredNameIndexChars: z.number().int().nonnegative(),
    listedChars: z.number().int().nonnegative(),
    onModelBySurface: z.record(z.string(), z.number().int().nonnegative()),
  }),
  tools: z.array(sessionToolEntrySchema),
}) satisfies z.ZodType<Wire<SessionToolsValue>>

/** session.pressBand request payload. */
export const sessionPressBandRequestSchema = z.object({
  sessionId: sessionIdSchema,
  generation: z.number().int().nonnegative(),
  actionId: z.string().min(1),
}) satisfies z.ZodType<Wire<RequestPayload<'session.pressBand'>>>

/** Recursive band tree node (Box / Text / Button / text run). */
const bandNodeSchema: z.ZodType<unknown> = z.lazy(() =>
  z.union([
    z.string(),
    z.object({
      type: z.enum(['Box', 'Text', 'Button']),
      props: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
      children: z.array(bandNodeSchema),
      actionId: z.string().min(1).optional(),
    }),
  ]),
)

/** session.pressBand / session/band snapshot value. */
export const bandSnapshotSchema = z.object({
  generation: z.number().int().nonnegative(),
  tree: z.array(bandNodeSchema).nullable(),
}) satisfies z.ZodType<Wire<ResponseValue<'session.pressBand'>>>
