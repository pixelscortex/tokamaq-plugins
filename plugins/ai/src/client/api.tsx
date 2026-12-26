/**
 * ai's window entry: it extends chat through the elements chat publishes and
 * imports no agent plugin. Agents reach `ai` only through `plugin:ai/contracts`.
 */
import { after, append, prepend, layer, useClient } from "@tokamaq/sdk/client";
import { Show } from "solid-js";
import * as chat from "plugin:chat/client";
import { AgentRow } from "./ui/agent-row";
import { SteeredBody } from "./ui/turn-steers";
import { StreamingText } from "./ui/reply-text";
import { hasSteers } from "./lib/steers";
import { StopButton } from "./ui/turn-controls";
import { editingQueued, QueuedActions, QueuedEditor } from "./ui/queued-message";
import { refreshAgents } from "./lib/agents";
import { newThreadChoices } from "./lib/choices";
import { AgentMark } from "./ui/agent-mark";
import { ReplyCards } from "./ui/reply-cards";
import { DelegatedMark, ReplyHeader } from "./ui/reply-header";
import { ReplyWork } from "./ui/reply-work";
import { isAgentReply, shownTurn } from "./lib/replies";
import { PermissionCard } from "./ui/permission-card";
import { activeFor } from "./lib/turn-controls";
import { listenForSends } from "./lib/turn";
import { questionFor } from "./lib/questions";
import { isDelegated, isWorking, statusOf } from "./lib/thread-status";
import { ThreadDetail, ThreadHelpers, ThreadStatusIcon } from "./ui/thread-status";

listenForSends();

/** The agent row sits under the composer box, inside the composer's tray. */
export const Agent = after(chat.find("box"), AgentRow);
/** "What should Claude work on?" in place of "Start a conversation". */
export const Heading = layer(chat.find("heading"), (_props, Original) => {
  void refreshAgents(useClient());
  return (
    <Show when={newThreadChoices()?.agent} fallback={<Original />}>
      {(agent) => <Original>What should {agent().name} work on?</Original>}
    </Show>
  );
});
/** The permission question, on the composer's tray above the prompt, while the sender's turn waits. */
export const Permission = prepend(chat.find("top"), PermissionCard, {
  when: (composer) => questionFor(composer.threadId) !== undefined,
});

/** An agent's reply: "✳ Claude  opus 5.5" in place of chat's author line. */
export const ReplyAuthor = layer(chat.find("header"), (props) => (
  <Show when={!hasSteers(shownTurn(props))}><ReplyHeader {...props} /></Show>
), { when: isAgentReply });
/** A delegated child's first prompt: the parent agent's mark before chat's "Gemini 4 Neon · delegated". */
export const DelegatedAuthor = prepend(chat.find("header"), DelegatedMark, {
  when: (props) => props.message.delegatedBy !== undefined,
});
/** One activity block at the tail of the transcript, including after a steer. */
export const Work = prepend(chat.find("footer"), ReplyWork, { when: isAgentReply });
/** Under the reply's text: Tasks, the plan card and usage. */
export const Cards = after(chat.find("body"), ReplyCards, { when: isAgentReply });
export const QueuedControls = after(chat.find("body"), QueuedActions, {
  when: (props) => props.message.status === "queued",
});
export const EditQueued = layer(
  chat.find("body"),
  (props, Original) => (
    <Original>
      <QueuedEditor message={props} />
    </Original>
  ),
  { when: (props) => Boolean(editingQueued(props)) },
);
export const Stop = layer(chat.find("SendButton"), StopButton, {
  when: (props) => Boolean(activeFor(props.threadId)),
});

export const StreamingReply = layer(
  chat.find("body"),
  (props, Original) => (
    <Original>
      <StreamingText {...props} />
    </Original>
  ),
  { when: (props) => isAgentReply(props) && props.message.status === "streaming" && !hasSteers(shownTurn(props)) },
);

/**
 * A reply the person steered: its text cut where each follow-up arrived, the
 * follow-up drawn between as their own message. Other replies keep chat's body.
 */
export const Steers = layer(chat.find("body"), SteeredBody, {
  when: (props) => isAgentReply(props) && hasSteers(shownTurn(props)),
});

/** Hide delegated child threads from chat's flat sidebar; they belong under their parent task. */
export const HideDelegatedThread = layer(chat.find("thread-row"), () => null, {
  when: (row) => isDelegated(row.thread._id),
});
/** The status icon before each thread's title in chat's list. */
export const ThreadStatus = prepend(chat.find("status"), ThreadStatusIcon);
/** The agent's mark wherever a list names an agent. */
export const ListedAgentMark = append(chat.find("agent-mark"), AgentMark);
/** The second line (agent, model, folder), only while the thread's turn runs or waits. */
export const ThreadWork = append(chat.find("detail"), ThreadDetail, {
  when: (row) => isWorking(statusOf(row.thread._id)),
});
/** The working turn's helper agents, as small rows under the thread. */
export const Helpers = after(chat.find("detail"), ThreadHelpers, {
  when: (row) => isWorking(statusOf(row.thread._id)) && (statusOf(row.thread._id)?.helpers.length ?? 0) > 0,
});

export { hasLiveThreadDetail, SavedAgentDetail } from "./ui/thread-status";
export { AgentMark } from "./ui/agent-mark";
export { Agents } from "./ui/agents-page";
