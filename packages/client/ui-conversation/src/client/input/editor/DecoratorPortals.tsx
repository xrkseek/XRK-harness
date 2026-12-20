/**
 * Decorator render loop: portals every decorator node's React face into its
 * host element (what @lexical/react's composer does internally, scoped to
 * this composer's needs). Chip / folded-paste DOM identity rides the NodeKey —
 * text edits around a decorator never remount its portal.
 *
 * Timing traps this must survive:
 * 1. Decorator publish can land in React before `ComposerContentEditable`'s
 *    `setRootElement` layout effect — first paint sees `getElementByKey` null
 *    and would stay blank until an unrelated re-render (e.g. a keystroke).
 * 2. Root detach/reattach can leave the decorator map unchanged while hosts
 *    are recreated — portals must refresh on root attach.
 * 3. A one-shot rAF latch that stays armed after a completed frame where the
 *    host is still missing blocks every later paste chip.
 *
 * Align with Lexical's useDecorators: `flushSync` on decorator publish, plus
 * root-attach refresh and a retry that keeps going while hosts are missing.
 */
import * as React from 'react'
import { createPortal, flushSync } from 'react-dom'
import type { ReactNode } from 'react'
import type { LexicalEditor, NodeKey } from 'lexical'

/** Portal-loop props. */
export interface DecoratorPortalsProps {
  /** The bound editor; null (no-session) renders nothing. */
  readonly editor: LexicalEditor | null
}

/** Cap missing-host rAF retries so a permanently detached root cannot spin. */
const MAX_HOST_RETRIES = 12

/**
 * Render every decorator's React face into its editor host element.
 * @param props - the editor to observe.
 * @returns the live portal set.
 */
export function DecoratorPortals({ editor }: DecoratorPortalsProps): ReactNode {
  const [decorators, setDecorators] = React.useState<Record<NodeKey, React.JSX.Element>>(
    () => editor === null ? {} : editor.getDecorators<React.JSX.Element>(),
  )
  const retryArmed = React.useRef(false)
  const retryCount = React.useRef(0)
  /** Keys we have already forced a post-host-ready paint for. */
  const paintedKeys = React.useRef(new Set<NodeKey>())

  React.useLayoutEffect(() => {
    if (editor === null) return
    paintedKeys.current.clear()
    retryCount.current = 0
    setDecorators(editor.getDecorators<React.JSX.Element>())
    return editor.registerDecoratorListener<React.JSX.Element>((next) => {
      retryArmed.current = false
      retryCount.current = 0
      // Same-tick paint as Lexical's useDecorators: hosts from the just-finished
      // reconcile are still in the key→DOM map when portals mount.
      flushSync(() => {
        setDecorators(next)
      })
    })
  }, [editor])

  // Root remount: decorator map may be unchanged while hosts are new.
  React.useLayoutEffect(() => {
    if (editor === null) return
    return editor.registerRootListener((root) => {
      if (root === null) {
        paintedKeys.current.clear()
        return
      }
      retryArmed.current = false
      retryCount.current = 0
      const next = { ...editor.getDecorators<React.JSX.Element>() }
      // registerRootListener may fire synchronously during this layout effect;
      // flushSync is illegal there. A microtask still lands before paint.
      queueMicrotask(() => {
        flushSync(() => { setDecorators(next) })
      })
    })
  }, [editor])

  React.useLayoutEffect(() => {
    if (editor === null) return
    const keys = Object.keys(decorators)
    if (keys.length === 0) {
      paintedKeys.current.clear()
      return
    }
    const missing = keys.filter((key) => editor.getElementByKey(key) === null)
    if (missing.length > 0) {
      if (retryArmed.current || retryCount.current >= MAX_HOST_RETRIES) return
      retryArmed.current = true
      retryCount.current += 1
      const raf = window.requestAnimationFrame(() => {
        // Release so another frame can retry if hosts are still missing.
        retryArmed.current = false
        setDecorators((prev) => ({ ...prev }))
      })
      return () => {
        window.cancelAnimationFrame(raf)
        retryArmed.current = false
      }
    }
    // Hosts ready now, but the commit that observed them may have rendered
    // null portals (sibling setRootElement had not run yet). Bounce once per
    // new key so portals mount into the live hosts.
    const unpainted = keys.filter((key) => !paintedKeys.current.has(key))
    if (unpainted.length === 0) return
    for (const key of keys) paintedKeys.current.add(key)
    setDecorators((prev) => ({ ...prev }))
  }, [editor, decorators])

  if (editor === null) return null
  return (
    <>
      {Object.entries(decorators).map(([key, jsx]) => {
        const el = editor.getElementByKey(key)
        return el === null ? null : createPortal(jsx, el, key)
      })}
    </>
  )
}
