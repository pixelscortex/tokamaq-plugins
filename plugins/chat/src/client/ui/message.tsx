import { ImageStrip } from "./image-strip";
import { splitImages } from "../../shared/media";
import { Show, createMemo, createSignal } from "solid-js";
import type { Id } from "@tokamaq/sdk";
import { Avatar } from "@tokamaq/ui";
import type { MessageDoc } from "../lib/api";
import { parseQuoteComment, type QuoteComment } from "../lib/quote-comment";
import { timeOfDay } from "../lib/time";
import { textOf } from "../../shared/text";
import { InlineCommentBox, QuoteCommentCard, useHighlightToType } from "./inline-comment";
import { Markdown } from "./markdown";

export interface MessageProps {
  readonly message: MessageDoc;
  readonly threadId: Id<"threads">;
  /**
   * The message after this one, if any. With `isLast`, lets a plugin tell
   * where a run of replies ends (e.g. `!next || next.role === "user"`) without
   * chat knowing what a turn is.
   */
  readonly next: MessageDoc | undefined;
  readonly isLast: boolean;
  readonly currentUserName?: string;
  readonly onInlineComment?: (entry: QuoteComment) => Promise<void> | void;
}

/** The text a message shows; other parts are not drawn. */
export { textOf as messageText };

/**
 * How a reply ended when it did not complete: "Stopped · by Ari", "Failed · rate
 * limited", "Interrupted · Tokamaq was closed". Undefined otherwise.
 */
function endLine(message: MessageDoc): string | undefined {
  const reason = message.error ? ` · ${message.error}` : "";
  if (message.status === "cancelled") return `Stopped${reason}`;
  if (message.status === "error") return `Failed${reason}`;
  if (message.status === "interrupted") return `Interrupted${reason}`;
  return undefined;
}

/**
 * Who a message is signed by: its author, or for a delegated child's first
 * prompt the parent agent that wrote it ("Gemini 4 Neon, delegated").
 */
function signedBy(message: MessageDoc): string {
  return message.delegatedBy ? `${message.delegatedBy.name}, delegated` : message.author?.name ?? "Unknown";
}

/**
 * One message (Paper "Chat v7", "Turn · user"): the `avatar`, who wrote it and
 * when, the text, and an open `footer` other plugins append to, such as a change card.
 * A delegated child's first prompt is signed by the agent that wrote it
 * ("Gemini 4 Neon · delegated", Paper "Flow · AI turns & delegation", Notes 04)
 * instead of the person's avatar; `ai` adds that agent's mark.
 * The text runs the thread column's width (760), as the composer does.
 */
export const Message = (props: MessageProps) => {
  const [commentDraft, setCommentDraft] = createSignal<{ quote: string; initialText: string }>();
  const [submitting, setSubmitting] = createSignal(false);
  let bodyEl: HTMLDivElement | undefined;

  useHighlightToType(
    () => (props.message.role !== "user" && props.onInlineComment ? bodyEl : undefined),
    (draft) => setCommentDraft(draft),
  );

  const content = createMemo(() => splitImages(textOf(props.message)));
  const quoteComment = createMemo(() =>
    props.message.role === "user" ? parseQuoteComment(content().text) : null,
  );

  async function submitInlineComment(comment: string) {
    const draft = commentDraft();
    if (!draft || !props.onInlineComment || submitting()) return;
    setSubmitting(true);
    try {
      await props.onInlineComment({ quote: draft.quote, comment });
      setCommentDraft(undefined);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <article
      class="flex flex-col gap-2 pb-12"
      aria-label={`${signedBy(props.message)} at ${timeOfDay(props.message.createdAt)}`}
    >
      <header data-part="header" class="flex h-5 items-center gap-2">
        <Show
          when={props.message.delegatedBy}
          fallback={
            <>
              <Avatar name={props.message.author?.name ?? "?"} size={18} />
              <span class="text-label text-ink-3">{props.message.author?.name ?? "Unknown"}</span>
            </>
          }
        >
          {(by) => <span class="text-data text-ink-3">{by().name} · delegated</span>}
        </Show>
        <time class="text-data text-ink-3" datetime={new Date(props.message.createdAt).toISOString()}>
          {timeOfDay(props.message.createdAt)}
        </time>
      </header>
      <div
        ref={(el) => (bodyEl = el)}
        data-part="body"
        class={[
          "max-w-thread text-read break-words text-ink",
          {
            "whitespace-pre-wrap": props.message.role === "user" && !quoteComment(),
            "rounded-sm border border-dashed border-edge-strong px-3 py-2": props.message.status === "queued",
          },
        ]}
      >
        <Show when={props.message.status === "queued"}>
          <div class="text-label text-ink-3">Queued</div>
        </Show>
        <Show
          when={props.message.role !== "user"}
          fallback={
            <>
              <ImageStrip ids={content().ids} />
              <Show when={quoteComment()} fallback={content().text}>
                {(entry) => <QuoteCommentCard entry={entry()} authorName={props.message.author?.name} />}
              </Show>
            </>
          }
        >
          <Markdown text={textOf(props.message)} streaming={props.message.status === "streaming"} />
        </Show>
      </div>
      <Show when={commentDraft()}>
        {(draft) => (
          <InlineCommentBox
            quote={draft().quote}
            authorName={props.currentUserName}
            initialText={draft().initialText}
            submitting={submitting()}
            onCancel={() => setCommentDraft(undefined)}
            onSubmit={(comment) => void submitInlineComment(comment)}
          />
        )}
      </Show>
      <Show when={endLine(props.message)}>
        <span class="text-label text-ink-3">{endLine(props.message)}</span>
      </Show>
      <div data-part="footer" class="flex flex-col gap-2 empty:hidden" />
    </article>
  );
};
