/**
 * Permission preset plugin, browser half — a popupSelect DECORATION hung on
 * the host `/permission` command: one flat list of presets, current value
 * marked active, a pick executes the switch. The decoration owns only the
 * bare invocation; the host command keeps its catalog row, the argued path
 * (`/permission <preset>` still switches directly), and the lifecycle
 * logging. Options and the active mark read the session's `permissions`
 * projection (the same host-computed select the composer chip renders); a
 * pick submits the `/permission <preset>` command line, so both surfaces
 * write through one path and the pushed projection frame is the one
 * confirmation. The Full access and Auto review rows carry explicit risk gates;
 * the shared popup shell owns the modal mechanics.
 * The General-settings row separately writes the default preset for sessions
 * created later through the host Settings API.
 */
import type { ConnectionHandle } from '@xrkseek/xrk-api-remotes/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@xrkseek/client-locale/client'
// Type-only: the settings slot types (this package registers a General row).
import type {} from '@xrkseek/client-ui-settings/client'
// Type-only: pulls the ctx.remote merge and the forwarded-event key face
// (the settings invalidation rides the allowlist) into this program.
import type {} from '@xrkseek/xrk-api-remotes/client'
import type { ClientContext, SessionFace } from '@xrkseek/client-runtime/client'
import type { CommandUiContract, SelectOption } from '@xrkseek/client-ui-commands/client'
import type { ClientSessionContext } from '@xrkseek/client-ui-input-trigger/client'
import type { PermissionSelect } from '@xrkseek/xrk-permission-presets/client'
import { ExtraWritableRootsRow, PermissionRow } from './PermissionRow.tsx'
import type { PermissionRowInjected } from './PermissionRow.tsx'
import {
  accessEn, accessJa, accessZh, en, ja, zh,
} from './locales.ts'
import {
  AUTO_REVIEW_PRESET, displayPermissionPreset, FULL_ACCESS_PRESET,
} from './presentation.ts'
import {
  PERMISSION_SETTINGS_NS, PermissionPresetSettingsController, refreshPermissionIfLoaded,
} from './settings-store.ts'

export type { PermissionRowInjected, PermissionRowProps } from './PermissionRow.tsx'
export type {
  PermissionDefaultOption, PermissionSettingsState,
} from './settings-store.ts'

/** Required services (cordis fiber inject). */
export const inject = ['commandUi', 'sessions', 'slots', 'locale', 'connection', 'remote']

const ACCESS_NS = 'permission.access'

/** Read one session's current permissions projection value (undefined = capability absent). */
function selectOf(session: SessionFace | undefined): PermissionSelect | undefined {
  return session?.projections.faceOf('permissions').getSnapshot() as PermissionSelect | undefined
}

/** Flatten the projection select into popup rows; `custom` is display state, never a target. */
function optionsOf(value: PermissionSelect, t: (key: string) => string): SelectOption[] {
  return value.options
    .filter(option => option.value !== 'custom')
    .map(option => ({
      id: option.value,
      label: option.value === AUTO_REVIEW_PRESET
        ? t('auto.label')
        : displayPermissionPreset(option.value, option.name, t),
      ...(option.value === AUTO_REVIEW_PRESET ? { badge: t('auto.badge') } : {}),
      ...(option.value === AUTO_REVIEW_PRESET
        ? { detail: t('auto.description') }
        : option.description !== undefined ? { detail: option.description } : {}),
      ...(option.value === value.currentValue ? { active: true } : {}),
      ...(option.value === FULL_ACCESS_PRESET || option.value === AUTO_REVIEW_PRESET
        ? {
          confirmation: {
            title: t(option.value === AUTO_REVIEW_PRESET ? 'auto.confirm.title' : 'confirm.title'),
            description: t(option.value === AUTO_REVIEW_PRESET ? 'auto.confirm.description' : 'confirm.description'),
            acknowledgeLabel: t(option.value === AUTO_REVIEW_PRESET ? 'auto.confirm.acknowledge' : 'confirm.acknowledge'),
            cancelLabel: t('confirm.cancel'),
            confirmLabel: t(option.value === AUTO_REVIEW_PRESET ? 'auto.confirm.enable' : 'confirm.enable'),
          },
        }
        : {}),
    }))
}

/**
 * Client plugin body: register the /permission popup picker over the
 * permissions projection.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  const command = ctx.get('commandUi') as CommandUiContract
  const sessions = ctx.sessions
  // This optional bundle and ui-conversation can load independently, so each
  // owns the same safety copy under its own locale namespace.
  /* jscpd:ignore-start */
  ctx.effect(() => {
    const disposers = [
      ctx.locale.register(ACCESS_NS, 'zh', {
        'preset.readOnly': accessZh['preset.readOnly'],
        'preset.workspaceWrite': accessZh['preset.workspaceWrite'],
        'preset.fullAccess': accessZh['preset.fullAccess'],
        'confirm.title': accessZh['confirm.title'],
        'confirm.description': accessZh['confirm.description'],
        'confirm.acknowledge': accessZh['confirm.acknowledge'],
        'confirm.cancel': accessZh['confirm.cancel'],
        'confirm.enable': accessZh['confirm.enable'],
        'auto.label': accessZh['auto.label'],
        'auto.badge': accessZh['auto.badge'],
        'auto.description': accessZh['auto.description'],
        'auto.confirm.title': accessZh['auto.confirm.title'],
        'auto.confirm.description': accessZh['auto.confirm.description'],
        'auto.confirm.acknowledge': accessZh['auto.confirm.acknowledge'],
        'auto.confirm.enable': accessZh['auto.confirm.enable'],
      }),
      ctx.locale.register(ACCESS_NS, 'en', {
        'preset.readOnly': accessEn['preset.readOnly'],
        'preset.workspaceWrite': accessEn['preset.workspaceWrite'],
        'preset.fullAccess': accessEn['preset.fullAccess'],
        'confirm.title': accessEn['confirm.title'],
        'confirm.description': accessEn['confirm.description'],
        'confirm.acknowledge': accessEn['confirm.acknowledge'],
        'confirm.cancel': accessEn['confirm.cancel'],
        'confirm.enable': accessEn['confirm.enable'],
        'auto.label': accessEn['auto.label'],
        'auto.badge': accessEn['auto.badge'],
        'auto.description': accessEn['auto.description'],
        'auto.confirm.title': accessEn['auto.confirm.title'],
        'auto.confirm.description': accessEn['auto.confirm.description'],
        'auto.confirm.acknowledge': accessEn['auto.confirm.acknowledge'],
        'auto.confirm.enable': accessEn['auto.confirm.enable'],
      }),
      ctx.locale.register(ACCESS_NS, 'ja', {
        'preset.readOnly': accessJa['preset.readOnly'],
        'preset.workspaceWrite': accessJa['preset.workspaceWrite'],
        'preset.fullAccess': accessJa['preset.fullAccess'],
        'confirm.title': accessJa['confirm.title'],
        'confirm.description': accessJa['confirm.description'],
        'confirm.acknowledge': accessJa['confirm.acknowledge'],
        'confirm.cancel': accessJa['confirm.cancel'],
        'confirm.enable': accessJa['confirm.enable'],
        'auto.label': accessJa['auto.label'],
        'auto.badge': accessJa['auto.badge'],
        'auto.description': accessJa['auto.description'],
        'auto.confirm.title': accessJa['auto.confirm.title'],
        'auto.confirm.description': accessJa['auto.confirm.description'],
        'auto.confirm.acknowledge': accessJa['auto.confirm.acknowledge'],
        'auto.confirm.enable': accessJa['auto.confirm.enable'],
      }),
    ]
    return () => { for (const dispose of disposers) dispose() }
  }, 'ui-permission: session popup confirmation dictionaries')
  /* jscpd:ignore-end */
  const t = ctx.locale.bind(ACCESS_NS)
  const sessionFor = (session: ClientSessionContext): SessionFace | undefined =>
    sessions.binding(session.sessionId)?.session

  ctx.effect(() => ctx.locale.register('settings.permission', { zh, en, ja }), 'ui-permission: settings row dictionaries')

  const connection = ctx.get('connection') as ConnectionHandle
  const controller = new PermissionPresetSettingsController(connection.api)
  const load = (): Promise<void> => controller.load()
  const select = (preset: string): Promise<void> => controller.select(preset)
  const saveRoots = (roots: readonly string[]): Promise<boolean> => controller.saveRoots(roots)
  const injected = (): PermissionRowInjected => ({
    hooks: { permission: controller.store },
    load,
    select,
    saveRoots,
  })

  ctx.effect(() => {
    const refresh = (): void => { refreshPermissionIfLoaded(controller) }
    const disposers = [
      ctx.remote.$on('settings/document-updated', (ns) => {
        if (ns !== PERMISSION_SETTINGS_NS) return
        refresh()
      }),
      ctx.on('connection/reset', () => { refresh() }),
    ]
    return () => {
      controller.dispose()
      for (const dispose of disposers) dispose()
    }
  }, 'ui-permission: settings invalidations')

  ctx.slots.inject('settings.general.item', () => ctx.slots.register({
    name: 'settings.general.item',
    id: 'permission',
    order: -20,
    locale: 'settings.permission',
    inject: injected,
  }, PermissionRow))

  // Split out of PermissionRow (0.8.27) so the allowlist sits with other
  // General power rows instead of crowding the default-preset selector.
  // Registration was omitted in that cut — without this inject the UI is gone.
  ctx.slots.inject('settings.general.item', () => ctx.slots.register({
    name: 'settings.general.item',
    id: 'extra-writable-roots',
    order: 12,
    locale: 'settings.permission',
    inject: injected,
  }, ExtraWritableRootsRow))

  ctx.effect(() => command.decorate({
    name: 'permission',
    // The picker exists exactly while the projection does: a permission-less
    // host serves no key and the bare invocation falls through to the host
    // command (which is absent too — the line simply misses).
    available: session => selectOf(sessionFor(session)) !== undefined,
    ui: {
      kind: 'popupSelect',
      options: (session) => {
        const value = selectOf(sessionFor(session))
        if (value === undefined) throw new Error('permission presets are not available on this host')
        return Promise.resolve(optionsOf(value, t))
      },
      onSelect: async (option, session) => {
        const live = sessionFor(session)
        if (live === undefined) throw new Error('this session is not materialized yet')
        const result = await live.command(`/permission ${option.id}`)
        if (!result.ok) throw new Error(`permission switch failed: ${result.error.code}: ${result.error.message}`)
        if (!result.value.matched) throw new Error('the host offers no /permission command')
      },
    },
  }), 'ui-permission: /permission decoration')
}
