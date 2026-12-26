import { render } from "@solidjs/web";
import { TokamaqClient, type Id, type JsonValue } from "@tokamaq/sdk";
import { ClientContext } from "@tokamaq/sdk/solid";
import { createSignal, flush } from "solid-js";
import { expect, test, vi } from "vitest";
import { FilesPanel } from "../src/client/ui/files-panel";
import { selectedFile } from "../src/client/lib/files-state";

test("the viewer paints local text without Git and drops late results after A → B → A", async () => {
  const a = "chat/threads:a" as Id<"threads">;
  const b = "chat/threads:b" as Id<"threads">;
  const [thread, setThread] = createSignal(a);
  const remote = vi.fn(async () => { throw new Error("unexpected server request"); });
  const delayed: Array<(value: JsonValue) => void> = [];
  let reads = 0;
  const repo = { name: "app", path: "/app", primary: true, isGit: true, branch: "main", modifiedCount: 0 };
  const file = (content: string) => ({
    repoName: repo.name, repoPath: repo.path, filePath: "file.txt", language: "text",
    content, changedLines: [], binary: false, truncated: false,
  });
  const client = new TokamaqClient(
    { action: remote, query: remote, mutation: remote, subscribe: () => { throw new Error("unexpected server subscription"); } },
    {
      action: remote,
      runner: {
        device: async () => "local", query: remote, mutation: remote, subscribe: () => () => {},
        async action(name): Promise<JsonValue> {
          if (name === "code/files:tree") return { repos: [{ ...repo, files: [{ path: "file.txt", modified: false }] }] };
          if (name === "code/files:read" && ++reads === 3) return file("fresh-content");
          if (name === "code/files:read" || name === "code/files:changedLines")
            return new Promise((resolve) => delayed.push(resolve));
          throw new Error("Unexpected action " + name);
        },
      },
    },
  );
  const node = document.body.appendChild(document.createElement("div"));
  const stop = render(() => <ClientContext value={client}><FilesPanel threadId={thread()} /></ClientContext>, node);
  try {
    await vi.waitFor(() => { flush(); expect(reads).toBe(1); });
    setThread(b);
    await vi.waitFor(() => { flush(); expect(reads).toBe(2); });
    setThread(a);
    await vi.waitFor(() => { flush(); expect(node.textContent).toContain("fresh-content"); });
    expect(delayed).toHaveLength(3);
    delayed[1]!(file("stale-b"));
    delayed[0]!(file("stale-a"));
    delayed[2]!([1]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
    expect(node.textContent).toContain("fresh-content");
    expect(node.textContent).not.toContain("stale");
    expect(remote).not.toHaveBeenCalled();
  } finally {
    stop();
    node.remove();
    selectedFile.set(undefined);
  }
});
