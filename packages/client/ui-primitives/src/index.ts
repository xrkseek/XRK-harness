/**
 * Cordis-free React primitives styled only through `--dsw-*` tokens.
 */

export {
  COMPOSITION_GRACE_MS,
  createCompositionWatch,
  isComposingKeyboardEvent,
} from './ime.ts'
export type { CompositionWatch, CompositionWatchOptions } from './ime.ts'
export {
  isTopEscapeLayer,
  popEscapeLayer,
  pushEscapeLayer,
} from './escape-layer.ts'
export { useEscapeLayer } from './useEscapeLayer.ts'
export {
  editableAncestor,
  isEditableElement,
  isEditableTarget,
} from './context-menu.ts'
export { StateDot } from './StateDot.tsx'
export type { StateDotState } from './StateDot.tsx'
export {
  LONG_PRESS_CANCEL_MOVE_COARSE_PX,
  LONG_PRESS_CANCEL_MOVE_FINE_PX,
  LONG_PRESS_REORDER_MS,
  capturePointer,
  dropHalfFromClientY,
  hitTestReorderTarget,
  longPressCancelMovePx,
  nearestVerticalScrollParent,
  prefersHtml5Reorder,
  releasePointer,
  useLongPressReorder,
} from './long-press-reorder.ts'
export type {
  LongPressReorderBind,
  LongPressReorderCallbacks,
} from './long-press-reorder.ts'
export { subagentActivityDot } from './subagent-activity-dot.ts'
export type { SubagentOutcomeKind } from './subagent-activity-dot.ts'
export { DisclosureRow } from './DisclosureRow.tsx'
export type { DisclosureRowProps } from './DisclosureRow.tsx'
export { DisclosureSection } from './DisclosureSection.tsx'
export type { DisclosureSectionProps } from './DisclosureSection.tsx'
export {
  beginExpandPreserve,
  cancelExpandPreserve,
  expandScrollerOf,
  isExpandFollowSuppressed,
  registerExpandScrollWriter,
  writeConversationScroll,
  settleExpandPreserve,
  useExpandScrollPreserve,
} from './expand-scroll-preserve.ts'
export { Button } from './Button.tsx'
export type { ButtonVariant } from './Button.tsx'
export { Switch } from './Switch.tsx'
export type { SwitchProps } from './Switch.tsx'
export { Pill } from './Pill.tsx'
export { InspectAction } from './InspectAction.tsx'
export type { InspectActionProps } from './InspectAction.tsx'
export { Input } from './Input.tsx'
export { Menu } from './Menu.tsx'
export type { MenuEntry, MenuItem, MenuSeparator, MenuLabel } from './Menu.tsx'
export {
  ContextMenuHost,
  prefersBrowserNativeContextMenu,
} from './ContextMenu.tsx'
export type { ContextMenuHostProps } from './ContextMenu.tsx'
export {
  buildContextMenuEntries,
  contextMenuCommandEnabled,
  contextMenuHistoryEnabled,
  hasContextMenuSelection,
  probeContextMenuClipboard,
  readContextMenuHit,
  refreshContextMenuHitSelection,
  restoreContextMenuSelection,
} from './context-menu.ts'
export type {
  ClipboardProbe,
  ContextMenuActions,
  ContextMenuClipboardSnapshot,
  ContextMenuEntry,
  ContextMenuHit,
  ContextMenuLabels,
  ContextMenuSelectionBookmark,
} from './context-menu.ts'
export { domContextMenuActions } from './contextMenuGestures.ts'
export {
  isCoarsePointer,
  resolveContextMenuPlacement,
} from './contextMenuPlacement.ts'
export type { ContextMenuPlacement } from './contextMenuPlacement.ts'
export {
  isSelectionScrollGestureActive,
  setSelectionScrollGestureActive,
} from './selection-scroll-latch.ts'
export {
  SELECTION_TRANSLATE_AUTO_CHAIN,
  SELECTION_TRANSLATE_PROVIDERS,
  translateSelectionText,
} from './selection-translate.ts'
export type {
  SelectionTranslateError,
  SelectionTranslateProvider,
  SelectionTranslateResult,
  SelectionTranslateTarget,
} from './selection-translate.ts'
export { useAnchoredMaxHeight } from './useAnchoredMaxHeight.ts'
export {
  ANCHORED_MEASURE_STYLE,
  ANCHORED_VIEWPORT_MARGIN,
  computeAnchoredFixedPosition,
  useAnchoredPosition,
} from './useAnchoredPosition.ts'
export type {
  AnchoredFixedPositionInput,
  AnchoredPositionOptions,
} from './useAnchoredPosition.ts'
export { useDismissOnOutsidePointer } from './useDismissOnOutsidePointer.ts'
export { HoverCard } from './HoverCard.tsx'
export { Modal } from './Modal.tsx'
export {
  SHELL_KEYBOARD_ATTR,
  clearOverlayShellFrame,
  syncOverlayToAppRoot,
  useShellFrameOverlay,
} from './shell-frame.ts'
export { OnboardingSurface } from './OnboardingSurface.tsx'
export { RiskConfirmation } from './RiskConfirmation.tsx'
export type { RiskConfirmationProps } from './RiskConfirmation.tsx'
export { ConnectionIndicator } from './ConnectionIndicator.tsx'
export type { ConnectionIndicatorState } from './ConnectionIndicator.tsx'
export { BrandMark } from './BrandMark.tsx'
export { BrandWordmark } from './BrandWordmark.tsx'
export { FileTypeIcon, classifyFileType, fileExtension } from './FileTypeIcon.tsx'
export type {
  CodeFileType, FileType, FileTypeIconProps, FileTypeKind, FileTypeProjectContext,
} from './FileTypeIcon.tsx'
export { Tooltip, TOOLTIP_HOVER_DELAY_MS } from './Tooltip.tsx'
export type { TooltipSide } from './Tooltip.tsx'
export { Toast } from './Toast.tsx'
export { fileSizeText } from './file-size.ts'
export {
  hasShellClipboard,
  pasteShellClipboard,
  peekClipboardMirror,
  prefersOsNativePaste,
  readShellClipboardText,
  rememberClipboardWrite,
  resetClipboardMirrorForTests,
  writeClipboard,
  writeShellClipboardText,
} from './clipboard.ts'
export { abbreviateHomePath } from './path.ts'
export { JsonTree } from './JsonTree.tsx'
export type { JsonTreeProps, JsonTreeLabels } from './JsonTree.tsx'
export {
  TerminalBlock,
  DEFAULT_TERMINAL_MAX_LINES,
  DEFAULT_TERMINAL_COMMAND_MAX_LINES,
} from './TerminalBlock.tsx'
export type { TerminalBlockProps, TerminalBlockLabels } from './TerminalBlock.tsx'
export { ReadBlock, DEFAULT_READ_MAX_LINES } from './ReadBlock.tsx'
export type { ReadBlockProps, ReadBlockLine } from './ReadBlock.tsx'
export { DiffBlock, DEFAULT_DIFF_MAX_LINES } from './DiffBlock.tsx'
export type { DiffBlockProps, DiffHunk, DiffLayout } from './DiffBlock.tsx'
export { diffHunksFromWorkspaceFileDiff } from './workspace-file-diff-hunk.ts'
export type { CoarseWorkspaceFileDiff } from './workspace-file-diff-hunk.ts'
export {
  EMPTY_WORKSPACE_CHANGES_TURNS,
  fingerprintWorkspaceChangesTurns,
  harvestWorkspaceChangesTurns,
  resetWorkspaceChangesTurnsCacheForTests,
  stableWorkspaceChangesTurns,
  stableWorkspaceChangesTurnsFromTimeline,
} from './workspace-changes-turns.ts'
export type {
  WorkspaceChangesFileRow,
  WorkspaceChangesTimelineLike,
  WorkspaceChangesTurnRow,
} from './workspace-changes-turns.ts'
export { createSessionSnapshotCache } from './stable-session-snapshot.ts'
export type { SessionSnapshotCache } from './stable-session-snapshot.ts'
export { ShortcutsPanel } from './ShortcutsPanel.tsx'
export type { ShortcutEntry, ShortcutsPanelProps } from './ShortcutsPanel.tsx'
export { SearchBlock, DEFAULT_SEARCH_MAX_LINES } from './SearchBlock.tsx'
export type {
  SearchBlockProps, SearchMatchesBlockProps, SearchPathsBlockProps, SearchFileGroup, SearchBlockLineMatch,
} from './SearchBlock.tsx'
export { WebBlock } from './WebBlock.tsx'
export type { WebBlockProps, WebSearchBlockProps, WebFetchBlockProps, WebSourceView } from './WebBlock.tsx'
export { CodeBlock } from './markdown/CodeBlock.tsx'
export type { CodeBlockProps } from './markdown/CodeBlock.tsx'
export { JsonBlock } from './markdown/JsonBlock.tsx'
export { MarkdownText } from './markdown/MarkdownText.tsx'
export type { MarkdownCodeLabels, MarkdownFileMentions } from './markdown/MarkdownText.tsx'
export { MessageText } from './markdown/MessageText.tsx'
export { extractMarkdownPlainText } from './markdown/plain-text.ts'
export type { MarkdownPlainTextMode, MarkdownPlainTextOptions } from './markdown/plain-text.ts'
export * from './icons/index.tsx'
export {
  EMOTION_BALL_SDK_REV,
  emotionBallSdkRev,
  loadEmotionBallSdk,
} from './emotion-ball-sdk.ts'
