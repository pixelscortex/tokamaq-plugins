import { Show, createSignal, onCleanup, untrack } from "solid-js";
import { Avatar, Button, Icon, icons } from "@tokamaq/ui";
import type { QuoteComment } from "../lib/quote-comment";

const CHEVRON_RIGHT =
  "M13.1717 12.0007L8.22192 7.05093L9.63614 5.63672L16.0001 12.0007L9.63614 18.3646L8.22192 16.9504L13.1717 12.0007Z";

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/**
 * Watches for the user highlighting text inside `container` and immediately
 * typing a printable character ("Highlight, then just type").
 */
export function useHighlightToType(
  container: () => HTMLElement | undefined,
  onTrigger: (draft: { quote: string; initialText: string }) => void,
) {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key.length !== 1) return;
    if (isEditable(document.activeElement) || isEditable(event.target)) return;

    const root = container();
    if (!root) return;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) return;
    const quote = selection.toString().trim();
    if (!quote) return;

    const anchor = selection.anchorNode;
    const focus = selection.focusNode;
    if (!anchor || !focus || !root.contains(anchor) || !root.contains(focus)) return;

    event.preventDefault();
    selection.removeAllRanges();
    onTrigger({ quote, initialText: event.key });
  };

  document.addEventListener("keydown", onKeyDown);
  onCleanup(() => document.removeEventListener("keydown", onKeyDown));
}

export interface InlineCommentBoxProps {
  readonly quote: string;
  readonly source?: string;
  readonly authorName?: string;
  readonly initialText: string;
  readonly submitting?: boolean;
  readonly onSubmit: (comment: string) => void;
  readonly onCancel: () => void;
}

/**
 * Inline comment composer shown directly beneath a highlighted passage.
 * Opens pre-filled with the first typed character; Enter submits, Escape cancels.
 */
export function InlineCommentBox(props: InlineCommentBoxProps) {
  const [text, setText] = createSignal(untrack(() => props.initialText));
  let input: HTMLInputElement | undefined;

  queueMicrotask(() => {
    if (!input) return;
    input.focus();
    const end = input.value.length;
    input.setSelectionRange(end, end);
  });

  function submit() {
    const trimmed = (input?.value ?? text()).trim();
    if (!trimmed || props.submitting) return;
    props.onSubmit(trimmed);
  }

  return (
    <div
      data-part="inline-comment-box"
      class="mt-2 flex flex-col gap-2 rounded-md border border-edge surface-card p-3 shadow-float"
    >
      <div class="flex flex-col gap-1">
        <Show when={props.source}>
          {(src) => <span class="font-mono text-data text-ink-3">{src()}</span>}
        </Show>
        <div
          data-part="inline-comment-quote"
          class="line-clamp-3 rounded-sm border-b border-[#7C7CFF]/60 bg-[#5B5BD6]/20 px-2 py-1 text-read text-ink"
        >
          {props.quote}
        </div>
      </div>

      <div class="flex items-center gap-2 rounded-sm border border-edge-soft surface-tray px-2 py-1">
        <Avatar name={props.authorName ?? "You"} size={18} />
        <input
          ref={(el) => (input = el)}
          type="text"
          aria-label="Inline comment"
          placeholder="Add a comment..."
          value={text()}
          disabled={props.submitting}
          onInput={(event) => setText(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              props.onCancel();
            } else if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              submit();
            }
          }}
          class="min-w-0 flex-1 bg-transparent text-row text-ink outline-none placeholder:text-ink-3"
        />
        <Button
          variant="ghost"
          size="sm"
          icon={icons.close}
          label="Cancel comment"
          disabled={props.submitting}
          onClick={() => props.onCancel()}
        />
        <Button
          variant="primary"
          size="sm"
          icon={icons.arrowUp}
          label="Submit comment"
          disabled={props.submitting || !text().trim()}
          onClick={() => submit()}
        />
      </div>

      <div class="flex items-center justify-between px-1 text-label text-ink-3">
        <span>Highlight, then just type</span>
        <span class="flex items-center gap-3 font-mono text-data">
          <span>↵ comment</span>
          <span>esc cancel</span>
        </span>
      </div>
    </div>
  );
}

/**
 * Collapsible Delta-style referenced comment card rendered for user quote comments.
 */
export function QuoteCommentCard(props: { readonly entry: QuoteComment; readonly authorName?: string }) {
  const [expanded, setExpanded] = createSignal(true);

  return (
    <div data-part="quote-comment-card" class="flex flex-col gap-2">
      <button
        type="button"
        aria-expanded={expanded() ? "true" : "false"}
        onClick={() => setExpanded((current) => !current)}
        class="flex w-fit items-center gap-1 text-label text-ink-2 transition-colors hover:text-ink"
      >
        <span>1 comment</span>
        <Icon path={expanded() ? icons.chevronDown : CHEVRON_RIGHT} size={14} />
      </button>

      <Show when={expanded()}>
        <div class="flex flex-col gap-2 rounded-md border border-edge surface-card p-3">
          <Show when={props.entry.source}>
            {(src) => <span class="font-mono text-data text-ink-3">{src()}</span>}
          </Show>
          <div
            data-part="quote-comment-snippet"
            class="line-clamp-3 rounded-sm border-b border-[#7C7CFF]/60 bg-[#5B5BD6]/20 px-2 py-1 text-read text-ink"
          >
            {props.entry.quote}
          </div>
          <div class="flex items-start gap-2 border-l-2 border-[#7C7CFF] pl-3">
            <Avatar name={props.authorName ?? "You"} size={18} />
            <span class="min-w-0 flex-1 whitespace-pre-wrap text-read text-ink">{props.entry.comment}</span>
          </div>
        </div>
      </Show>
    </div>
  );
}
