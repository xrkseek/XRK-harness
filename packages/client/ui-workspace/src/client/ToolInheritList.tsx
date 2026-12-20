/**
 * Read-only tool surface list for a roster member in「跟随角色 (inherit)」mode.
 *
 * Progressive disclosure: collapsed `<details>` by default, so a long catalog
 * does not bloat the editor (or the reader's context). No controls — the
 * allow/deny picker is the editor; this is the honest "what the AI gets" view.
 */
import { useEffect, useState } from 'react'
import type { SessionId } from '@xrkseek/client-runtime/client'
import type { WorkspaceBrowserProps } from './contract/slots.ts'
import css from './ToolInheritList.module.css'

type Translate = WorkspaceBrowserProps['t']

export function ToolInheritList({
  sessionId,
  listSessionTools,
  t,
}: {
  sessionId: SessionId | undefined
  listSessionTools?: WorkspaceBrowserProps['listSessionTools']
  t: Translate
}) {
  const [names, setNames] = useState<readonly string[]>([])

  useEffect(() => {
    if (!listSessionTools || sessionId === undefined) {
      setNames([])
      return
    }
    let cancelled = false
    void listSessionTools(sessionId).then(
      (value) => {
        if (cancelled) return
        setNames(value.tools.map((row) => row.name))
      },
      () => {
        if (!cancelled) setNames([])
      },
    )
    return () => { cancelled = true }
  }, [listSessionTools, sessionId])

  if (names.length === 0) return null
  return (
    <details className={css.fold}>
      <summary className={css.summary}>{t('team.toolsInheritList', { n: names.length })}</summary>
      <p className={css.names}>{names.join(' · ')}</p>
    </details>
  )
}
