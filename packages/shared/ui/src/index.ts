// @cockpit/shared-ui — cross-feature reusable presentation components / utilities

// Base controls — what each is for, and what not to use it for: docs/UI.md
export { Button, type ButtonProps, type ButtonVariant, type ButtonSize } from './Button';
export { TextField, TextArea, FIELD_CLASS, focusFirstInvalid } from './TextField';
export { Card, CardButton } from './Card';
export { Dialog, type DialogProps } from './Dialog';
export { EmptyState, ErrorNotice } from './StateNotice';

// Shared modal shell / card grid class strings
export { MODAL_SHELL_CLASS, MODAL_SHELL_CLASS_IN_PROJECT, MODAL_CARD_GRID_CLASS } from './modalShell';

// Portal
export { Portal, PanelPortalProvider, usePanelPortalTarget } from './Portal';

// Toast / Confirm
export { ToastProvider, useToast, toast, confirm } from './Toast';
export { copyTextToClipboard } from './clipboard';

// i18n: shared-ui no longer exposes a translator IoC slot. Localized
// strings come from @cockpit/shared-i18n directly — see Toast.tsx /
// useJsonSearch.ts for usage.

// Theme
export * from './ThemeProvider';
export * from './themeColor';

// Markdown
export * from './MarkdownRenderer';
export * from './markdownLinks';
export { SessionLinkChip } from './SessionLinkChip';

// Floating UI primitives
export * from './FloatingToolbar';

// File context menu primitives
export * from './FileContextMenu';

// Inline code input cards (comment / send-to-AI)
export * from './CodeInputCards';

// Image preview
export * from './ImagePreview';
export { ImageOverlay, ZoomableImage } from './ZoomableImage';

// AIBridge — IoC slot for "send selected text to AI" used by non-chat features
export { AIBridgeProvider, useAIBridge, type AIBridge } from './AIBridge';

// Code highlighting (Shiki singleton + helpers)
export * from './codeHighlighter';

// Rehype plugin: inject source line numbers as data-source-* attrs
export { rehypeSourceLines } from './rehypeSourceLines';

// JSON content search (CSS Custom Highlight API + DOM Range mapping)
export { isImeKey } from './imeKey';
export { useJsonSearch, JsonSearchBar } from './useJsonSearch';

// Tooltip primitives
export { Tooltip } from './Tooltip';
export { TooltipProvider } from './TooltipProvider';
export { ResizableSidebar } from './ResizableSidebar';

// Session/project number badge colours (tab bar, sidebar, every session list)
export { sessionNumberClass, sessionNumberRing, sessionNumberWash, type SessionNumberStatus } from './sessionNumberStyles';
export { SessionNumberChip } from './SessionNumberChip';
export { BoardSearch } from './BoardSearch';
export { ProjectNumberChip } from './ProjectNumberChip';

// File icon (extension-based mapping)
export { FileIcon, FolderIcon } from './FileIcon';
export { ChangeClassChip } from './ChangeClassChip';

// Markdown table-of-contents sidebar
export { TocSidebar, extractToc, type TocItem } from './TocSidebar';

// Generic React hooks
export { useWebSocket, onWsReconnect } from './useWebSocket';
export { useViMode } from './useViMode';
export { usePageVisible } from './usePageVisible';
export { useLocalFlag, readLocalFlag, writeLocalFlag, subscribeLocalFlag, useLocalChoice, readLocalChoice, writeLocalChoice } from './localFlag';
export { useLayoutMode, useTouchScreen, isCompactViewport, COMPACT_MAX_WIDTH, COMPACT_QUERY, TOUCH_QUERY, type LayoutMode } from './layoutMode';
export { useEscToClose, blurActiveElement } from './useEscToClose';
export { FrameEdgeSwipeStrip, useEdgeSwipeBack, useHistoryBackClose, useOverlayDismiss, overlayEntryOnTop, OVERLAY_KEY } from './overlayDismiss';

// Swipeable layout primitives (translateX-based 3-panel layout)
export {
  SwipeableViewContainer,
  SwipeableContent,
  ViewSwitcherBar,
  useSwipeContext,
  type ViewType,
  type OverscrollState,
} from './SwipeableViewContainer';
export { SwipeablePages } from './SwipeablePages';

// Generic in-memory file navigation history (back/forward stack for Cmd+Click jumps)
export { useNavigationHistory, type NavEntry } from './useNavigationHistory';

// Cross-feature API clients (/api/files/text, /api/skills) + the skills
// cross-frame bus live in @cockpit/shared-api, not here — this package is UI
// primitives and generic React hooks.
