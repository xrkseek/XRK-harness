/**
 * Plugins-home card for the optional `git-worktrees` product bundle.
 * Enable path = Face pluginInventory.setEnabled → Host syncManagedProcessPlugins
 * → create_worktree tools when the soft-disable marker is cleared.
 *
 * Inject face uses the standard `hooks` seat so web-react synthesizes
 * `useGitWorktreesCard` (SnapshotStore has no selector hook of its own).
 *
 * Inventory list may race the Face remote on first paint — never lock the
 * switch permanently for that. Keep the card writable; retry until list works.
 */
import { createSnapshotStore, type SnapshotStore } from '@xrkseek/client-runtime/client'
import type { PluginEntryId } from '@xrkseek/xrk-api-remotes/client'

export const GIT_WORKTREES_ENTRY_ID = 'git-worktrees' as PluginEntryId

const LIST_RETRY_MS = 1_200
/** Keep trying while Face remotes / Connection race first paint. */
const LIST_RETRY_MAX = 40

export type GitWorktreesCardState = {
  /** Always true for this product-optional card (Plugins → configuration). */
  readonly available: boolean
  readonly enabled: boolean
  readonly busy: boolean
  /** List/set failed or the inventory row is missing — switch stays usable. */
  readonly failed: boolean
}

export type GitWorktreesCardFace = {
  hooks: {
    gitWorktreesCard: SnapshotStore<GitWorktreesCardState>
  }
  readonly setEnabled: (enabled: boolean) => void
  readonly refresh: () => void
}

type InventoryRemote = {
  readonly list: () => Promise<{
    readonly ok: boolean
    readonly value?: { readonly entries?: readonly { readonly entryId: string; readonly enabled: boolean }[] }
  }>
  readonly setEnabled: (
    entryId: PluginEntryId,
    enabled: boolean,
  ) => Promise<{ readonly ok: boolean }>
}

export class GitWorktreesCardController {
  private readonly store: SnapshotStore<GitWorktreesCardState>
  private enabled = false
  private busy = false
  private failed = false
  private disposed = false
  private listRetries = 0
  private retryTimer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly inventory: InventoryRemote) {
    this.store = createSnapshotStore(this.projection())
    void this.refresh()
  }

  inject(): GitWorktreesCardFace {
    return {
      hooks: { gitWorktreesCard: this.store },
      setEnabled: (enabled) => { void this.apply(enabled) },
      refresh: () => { void this.refresh() },
    }
  }

  dispose(): void {
    this.disposed = true
    if (this.retryTimer !== undefined) {
      clearTimeout(this.retryTimer)
      this.retryTimer = undefined
    }
  }

  private projection(): GitWorktreesCardState {
    return {
      available: true,
      enabled: this.enabled,
      busy: this.busy,
      failed: this.failed,
    }
  }

  private publish(): void {
    this.store.set(this.projection())
  }

  private scheduleListRetry(): void {
    if (this.disposed || this.listRetries >= LIST_RETRY_MAX) return
    if (this.retryTimer !== undefined) return
    this.listRetries += 1
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      void this.refresh()
    }, LIST_RETRY_MS)
  }

  async refresh(): Promise<void> {
    try {
      const result = await this.inventory.list()
      if (this.disposed) return
      if (!result.ok || !Array.isArray(result.value?.entries)) {
        // Remote not ready / transient — keep switch writable; retry.
        this.failed = true
        this.publish()
        this.scheduleListRetry()
        return
      }
      const row = result.value.entries.find((e) => e.entryId === GIT_WORKTREES_ENTRY_ID)
      this.enabled = row?.enabled === true
      // Missing row: Host has not seeded the optional yet — still allow enable.
      this.failed = row === undefined
      this.listRetries = 0
      this.publish()
      if (row === undefined) this.scheduleListRetry()
    } catch {
      if (this.disposed) return
      this.failed = true
      this.publish()
      this.scheduleListRetry()
    }
  }

  private async apply(enabled: boolean): Promise<void> {
    if (this.busy) return
    this.busy = true
    this.failed = false
    this.enabled = enabled
    this.publish()
    try {
      const result = await this.inventory.setEnabled(GIT_WORKTREES_ENTRY_ID, enabled)
      if (this.disposed) return
      this.failed = !result.ok
      if (!result.ok) this.enabled = !enabled
    } catch {
      if (this.disposed) return
      this.failed = true
      this.enabled = !enabled
    }
    this.busy = false
    this.publish()
    void this.refresh()
  }
}
