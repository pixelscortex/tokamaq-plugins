/**
 * Chat's window entry. Other plugins extend these components through
 * `plugin:chat/client`, e.g. `after(chat.find("box"), AgentRow)`, and learn
 * about each Send with `onSent`, and can turn Send off with `holdSend`.
 */
import { api } from "./lib/api";

/** Generated references shared with windows that compose Chat. */
export const messageApi = api.messages;
export const attachThreadFolder = api.folders.attach;
export { Chat, OpenThread, ThreadHeader } from "./pages/chat";
export { AgentMarkSlot, type AgentMarkSlotProps } from "./ui/agent-mark-slot";
export { Composer, type ComposerProps } from "./ui/composer";
export { Empty, type EmptyProps } from "./ui/empty";
export { Header, type HeaderProps } from "./ui/thread-header";
export { Markdown, renderMarkdown, type MarkdownProps } from "./ui/markdown";
export { Message, messageText, type MessageProps } from "./ui/message";
export { ThreadRow, ThreadStatusSlot, type ThreadRowProps } from "./ui/thread-list";
export {
  announceSent,
  onDraftSubmit,
  onFolderStart,
  onSent,
  submitDraft,
  type DraftIntent,
  type DraftSubmission,
  type Sent,
} from "./lib/sent";
export { registerThreadSurface, startLocalThread, useThreadList } from "./lib/thread-folders";
export { resolveFolder } from "./lib/send";
export { holdSend, type Hold } from "./lib/hold";
export type { Folder, MessageDoc, Thread } from "./lib/api";

export { isDesktopWindow, runnerFailureMessage } from "./lib/runner-failure";
export { projectFolderPicker } from "./lib/folder-picker";

export { createChatState, onShowThread, showNotice, showThread } from "./lib/state";
export {
  formatQuoteComment,
  parseQuoteComment,
  type QuoteComment,
} from "./lib/quote-comment";
export {
  InlineCommentBox,
  QuoteCommentCard,
  useHighlightToType,
  type InlineCommentBoxProps,
} from "./ui/inline-comment";
export { stageImage } from "./lib/images";
