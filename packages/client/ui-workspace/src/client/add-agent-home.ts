/**
 * Cross-surface opener for the roster 「添加干员工作区」 panel.
 * Sidebar owns the panel; hero WorkspacePickFlow calls through here so
 * agent-home add never falls through to the project directory chooser.
 */

type OpenAddAgentHome = () => void

let opener: OpenAddAgentHome | null = null

/** Bind the live AddAgentPanel opener for the lifetime of WorkspaceBrowser. */
export function bindAddAgentHomeOpener(next: OpenAddAgentHome): () => void {
  opener = next
  return () => {
    if (opener === next) opener = null
  }
}

/** True when WorkspaceBrowser (or a test) has bound a live opener. */
export function hasAddAgentHomeOpener(): boolean {
  return opener !== null
}

/** Open the roster pick panel; no-op when the sidebar is not mounted. */
export function openAddAgentHome(): boolean {
  if (!opener) return false
  opener()
  return true
}
