/**
 * Face Client remotes assembly: mount session / commands / goals / pluginInventory /
 * messageFeedback / sessionFeedback / dynamicCordisRunner onto `ctx.remote` via the Face gateway.
 * Type-only Cordis; no value import of the gateway (bundle purity).
 */

import type { Context } from '@xrkseek/cordis'

/** One Face namespace: method name → positional wire fields, or `'args'` bag. */
type FaceArgSpec = readonly string[] | 'args'
type FaceRemoteSpec = Record<string, Record<string, FaceArgSpec>>

interface FaceBindableRemote {
  $bindFace(spec: FaceRemoteSpec): Promise<void>
}

/** Face-native Remote methods (positional wires, or `'args'` for a single bag). */
const FACE_REMOTES: FaceRemoteSpec = {
  commands: {
    list: ['agentId'],
    execute: ['agentId', 'line'],
  },
  // Dotted Face methods (`session.list`); gateway maps namespace→dot endpoint.
  // Community clients (e.g. dsh-workbuddy-connect) inject `remote.session`.
  session: {
    list: 'args',
    create: 'args',
    history: 'args',
    search: 'args',
    models: 'args',
    // DSH session-controller aliases → Face (see faceRemoteEndpoint).
    modelCatalog: 'args',
    page: 'args',
    selectModel: 'args',
    rename: 'args',
    fork: 'args',
    truncate: 'args',
    prompt: 'args',
    cancel: 'args',
    delete: 'args',
    updateQueue: 'args',
    status: 'args',
    attachment: 'args',
    respondApproval: 'args',
    setWorkingDirectory: 'args',
    rolloutTrace: 'args',
  },
  goals: {
    create: ['agentId', 'request'],
    edit: ['agentId', 'ref', 'request'],
    pause: ['agentId', 'ref'],
    resume: ['agentId', 'ref'],
    complete: ['agentId', 'ref'],
    clear: ['agentId', 'ref'],
  },
  pluginInventory: {
    list: [],
    clientBoot: [],
    checkUpdates: ['entryIds', 'force', 'registry', 'proxy'],
    setEnabled: ['entryId', 'enabled'],
    remove: ['entryId'],
    update: ['entryId', 'requestId', 'registry', 'proxy'],
    reload: ['entryId'],
    install: ['spec', 'registry', 'requestId', 'proxy'],
    open: ['entryId'],
  },
  messageFeedback: {
    list: 'args',
    put: 'args',
    delete: 'args',
  },
  sessionFeedback: {
    record: 'args',
  },
  costMeter: {
    getState: [],
    updateConfig: ["patch"],
    fetchPrices: [],
    refreshBalance: [],
    refreshGoQuota: [],
    refreshCustomBalance: [],
    refreshCodingPlan: ["provider"],
    resetHistory: [],
    importLegacyHistory: [],
    getDaySessions: ["date"],
    getTopSessions: ["limit", "sort", "dir"],
  },
  dynamicCordisRunner: {
    inventory: [],
    syncInspectManifest: 'args',
    reportRenderFailure: 'args',
    reportClientGuardFailure: 'args',
    resolveInspectQuery: 'args',
    resolveRequestRun: 'args',
    stopFromPanel: 'args',
    undefineFromPanel: 'args',
    invoke: 'args',
    getClientCode: 'args',
    runHostHalf: 'args',
    settleUserRun: 'args',
  },
  fileReferences: {
    list: ['agentId', 'query'],
  },
  sessionReferenceResolver: {
    candidates: ['agentId', 'query'],
  },
  changes: {
    fileDiff: 'args',
  },
  canvas: {
    list: 'args',
    get: 'args',
  },
    threads: {
    list: 'args',
    upsert: 'args',
    switch: 'args',
    remove: 'args',
  },
  team: {
    list: 'args',
    upsert: 'args',
    remove: 'args',
    capture: 'args',
    dispatch: 'args',
    export: 'args',
    importPack: 'args',
  },
  // Voice: composer dictation (ASR) + Settings card's local-engine lifecycle.
  // Without this binding `ctx.remote.voice` is undefined and the composer
  // microphone both crashes and hides the SenseVoice download entry.
  voice: {
    transcribe: 'args',
    access: 'args',
    inspect: 'args',
    prepare: 'args',
    prepareStatus: 'args',
    prepareCancel: 'args',
    voices: 'args',
  },
}

/** Required service: the Face Client Remote contribution mount. */
export const inject = ['remote']

/**
 * Mount Face-native Remote namespaces selected for this Client assembly.
 * @param ctx - Client Cordis root carrying the Remote service.
 */
export async function apply(ctx: Context): Promise<void> {
  const remote = ctx.get('remote') as FaceBindableRemote | undefined
  if (remote === undefined || typeof remote.$bindFace !== 'function') {
    throw new Error('api-remotes: Face gateway remote.$bindFace is unavailable')
  }
  await remote.$bindFace(FACE_REMOTES)
}
