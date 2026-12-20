/**
 * Shared latch: conversation selection edge-scroll is driving the transcript.
 * ContextMenu must not treat that scroll as "reader scroll → dismiss", or
 * handle-drag while Copy/Translate is open collapses the selection mid-gesture.
 */

let active = false

/** True while a selection edge-scroll gesture owns the conversation scrollport. */
export function isSelectionScrollGestureActive(): boolean {
  return active
}

/** Set by ui-conversation edge-scroll; ContextMenu reads it on scroll dismiss. */
export function setSelectionScrollGestureActive(next: boolean): void {
  active = next
}
