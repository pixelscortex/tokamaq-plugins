import { render } from "@solidjs/web";
import { TokamaqClient, type Id, type JsonValue } from "@tokamaq/sdk";
import { ClientContext } from "@tokamaq/sdk/solid";
import { createSignal, flush } from "solid-js";
import { expect, test, vi } from "vitest";
import { openReview, review } from "../src/client/lib/changes";
import { ReviewPanel } from "../src/client/ui/review-panel";

test("the review shows the turn that was asked for, not the latest one, and closes", async () => {
  const threadId = "chat/threads:one" as Id<"threads">;
  const asked: JsonValue[] = [];
  const turns = ["one", "two"].map((name) => ({ _id: `ai/turns:${name}`, replyId: `chat/messages:${name}`, state: "done" }));
  const remote = async (name: string): Promise<JsonValue> => {
    if (name === "ai/turns:list") return turns;
    throw new Error("Unexpected server request " + name);
  };
  const client = new TokamaqClient(
    { action: remote, query: remote, mutation: remote, subscribe: () => () => {} },
    {
      action: remote,
      runner: {
        device: async () => "local", query: remote, mutation: remote, subscribe: () => () => {},
        async action(name, args): Promise<JsonValue> {
          if (name !== "code/changes:diff") throw new Error("Unexpected action " + name);
          asked.push(args);
          const { turnId } = args as { turnId: string };
          return {
            added: 1, removed: 0, cut: false,
            files: [{ path: "notes.txt", added: 1, removed: 0, patch: ["@@ -0,0 +1 @@", `+written in ${turnId}`], partial: false }],
          };
        },
      },
    },
  );
  const [turnId, setTurnId] = createSignal("ai/turns:one");
  const node = document.body.appendChild(document.createElement("div"));
  const stop = render(
    () => <ClientContext value={client}><ReviewPanel threadId={threadId} turnId={turnId()} /></ClientContext>,
    node,
  );
  try {
    await vi.waitFor(() => { flush(); expect(node.textContent).toContain("written in ai/turns:one"); });
    expect(node.querySelector("h2")!.getAttribute("aria-label")).toBe("Turn 1 · 1 file +1 −0");
    expect(asked).toEqual([{ threadId, turnId: "ai/turns:one" }]);

    setTurnId("ai/turns:two");
    await vi.waitFor(() => { flush(); expect(node.textContent).toContain("written in ai/turns:two"); });
    expect(node.textContent).not.toContain("written in ai/turns:one");

    openReview(threadId, turnId());
    flush();
    node.querySelector<HTMLButtonElement>('button[aria-label="Close panel"]')!.click();
    flush();
    expect(review()).toBeUndefined();
  } finally {
    stop();
    node.remove();
    review.set(undefined);
  }
});
