import { mdiBookOpenBlankVariantOutline, mdiFileOutline, mdiGit, mdiLanguageCss3, mdiLanguageMarkdownOutline, mdiLockOutline } from "@mdi/js";
import { render } from "@solidjs/web";
import { TokamaqClient, type Id, type JsonValue } from "@tokamaq/sdk";
import { ClientContext } from "@tokamaq/sdk/solid";
import { createAgent } from "@ui-sdk/solid/agent";
import { flush } from "solid-js";
import { expect, test, vi } from "vitest";
import * as syntax from "../src/client/lib/syntax";
import { FilesPanel } from "../src/client/ui/files-panel";
import { fileIcon, folderIcon } from "../src/client/lib/file-icon";
import { selectedFile } from "../src/client/lib/files-state";

const threadId = "chat/threads:a" as Id<"threads">;

function mount(read: (filePath: string) => string) {
  const remote = vi.fn(async () => { throw new Error("unexpected server request"); });
  const opened: string[] = [];
  const repo = { name: "app", path: "/app", primary: true, isGit: true, branch: "main", modifiedCount: 1 };
  const files = [
    { path: "README.md", modified: false },
    { path: "src/client/styles.css", modified: true },
    { path: "src/server/main.ts", modified: false },
  ];
  const client = new TokamaqClient(
    { action: remote, query: remote, mutation: remote, subscribe: () => { throw new Error("unexpected server subscription"); } },
    {
      action: remote,
      runner: {
        device: async () => "local", query: remote, mutation: remote, subscribe: () => () => {},
        async action(name, args): Promise<JsonValue> {
          const filePath = (args as { filePath?: string }).filePath ?? "";
          if (name === "code/files:tree") return { repos: [{ ...repo, files }] };
          if (name === "code/files:changedLines") return filePath.endsWith("styles.css") ? [2] : [];
          if (name === "code/files:read") {
            opened.push(filePath);
            return {
              repoName: repo.name, repoPath: repo.path, filePath, language: "text",
              content: read(filePath), changedLines: [], binary: false, truncated: false,
            };
          }
          throw new Error("Unexpected action " + name);
        },
      },
    },
  );
  const node = document.body.appendChild(document.createElement("div"));
  const stop = render(() => <ClientContext value={client}><FilesPanel threadId={threadId} /></ClientContext>, node);
  return {
    node,
    opened,
    stop() {
      stop();
      node.remove();
      selectedFile.set(undefined);
    },
  };
}

const settle = (check: () => void) => vi.waitFor(() => { flush(); check(); });

test("file icons recognize dotfiles, mixed-case extensions and lockfiles before language detection", () => {
  expect(fileIcon(".gitignore")).toBe(mdiGit);
  expect(fileIcon("guide.MDX")).toBe(mdiLanguageMarkdownOutline);
  expect(fileIcon("Cargo.lock")).toBe(mdiLockOutline);
  expect(fileIcon("App.tsx")).toBe(fileIcon("App.jsx"));
  expect(fileIcon("App.tsx")).not.toBe(fileIcon("App.ts"));
  expect(fileIcon("unknown.xyz")).toBe(mdiFileOutline);
});

test("repository and folder icons follow their expanded state", async () => {
  const panel = mount(() => "file");
  try {
    await settle(() => expect(panel.opened).toHaveLength(1));
    const path = (row: Element) => row.querySelector('svg[aria-hidden="true"] path')?.getAttribute("d");
    const repo = panel.node.querySelector<HTMLButtonElement>('[data-part="repo-row"]')!;
    const folder = panel.node.querySelector<HTMLButtonElement>('[data-part="folder-row"][title="src/server"]')!;
    expect(folderIcon(true)).not.toBe(folderIcon(false));
    expect(path(repo)).toBe(folderIcon(true));
    expect(path(folder)).toBe(folderIcon(false));
    folder.click();
    await settle(() => expect(path(folder)).toBe(folderIcon(true)));
    expect(folder.getAttribute("aria-expanded")).toBe("true");
    folder.click();
    await settle(() => expect(path(folder)).toBe(folderIcon(false)));
    expect(folder.getAttribute("aria-expanded")).toBe("false");
    repo.click();
    await settle(() => expect(path(repo)).toBe(folderIcon(false)));
    expect(repo.getAttribute("aria-expanded")).toBe("false");
    repo.click();
    await settle(() => expect(path(repo)).toBe(folderIcon(true)));
  } finally {
    panel.stop();
  }
});

test("the split between the file and explorer exposes a named layout control", async () => {
  const panel = mount(() => "file");
  try {
    await settle(() => expect(panel.opened).toHaveLength(1));
    const agent = createAgent();
    const layout = agent.snapshot().find((entry) => entry.label === "File viewer and explorer");
    expect(layout?.component).toBe("resizable");
    const result = await agent.act({
      steps: [{ ref: "File viewer and explorer", action: "setLayout", args: ["60,40"] }],
    });
    expect(result.ok, result.error?.message).toBe(true);
  } finally {
    panel.stop();
  }
});

test("the code sits before the tree, the changed file opens first and its changed line is marked", async () => {
  const panel = mount((path) => `first line of ${path}\nsecond line`);
  try {
    await settle(() => expect(panel.node.textContent).toContain("first line of src/client/styles.css"));
    const code = panel.node.querySelector('[data-part="code-pane"]')!;
    const tree = panel.node.querySelector('[data-part="file-tree"]')!;
    expect(code.compareDocumentPosition(tree) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(code.querySelector('input[aria-label="Go to file"]')).not.toBeNull();

    // The folder holding the change is open, the other one is closed, and the open file is current.
    const icons = tree.querySelectorAll('[data-part="file-row"] svg[aria-hidden="true"] path');
    expect(Array.from(icons, (path) => path.getAttribute("d"))).toEqual([mdiLanguageCss3, mdiBookOpenBlankVariantOutline]);
    const rows = [...tree.querySelectorAll("[data-tree-row]")].map((row) => row.textContent);
    expect(rows).toEqual(["appmain1", "src", "client", "styles.cssM", "server", "README.md"]);
    expect(tree.querySelector('[aria-current="true"]')?.textContent).toBe("styles.cssM");
    expect(tree.querySelector('[aria-label="Modified"]')).not.toBeNull();

    await settle(() => expect(panel.node.querySelectorAll('[data-part="changed-line"]')).toHaveLength(1));
    const marked = panel.node.querySelector('[data-part="changed-line"]')!.closest("[data-line]");
    expect(marked?.getAttribute("data-line")).toBe("2");
    expect(panel.node.textContent).toContain("1 changed line");
    expect(panel.node.textContent).toContain("2 lines");
  } finally {
    panel.stop();
  }
});

test("typing in Go to file lists matches and Enter opens the best one", async () => {
  const panel = mount((path) => `text of ${path}`);
  try {
    await settle(() => expect(panel.opened).toEqual(["src/client/styles.css"]));
    const input = panel.node.querySelector<HTMLInputElement>('input[aria-label="Go to file"]')!;
    input.focus();
    input.value = "main";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await settle(() => expect(panel.node.querySelector('[data-part="file-results"]')).not.toBeNull());
    const results = panel.node.querySelector('[data-part="file-results"]')!;
    expect(results.textContent).toContain("main.ts");
    expect(results.textContent).toContain("app/src/server");
    expect(results.textContent).toContain("1 of 3 files");

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle(() => expect(panel.node.textContent).toContain("text of src/server/main.ts"));
    expect(panel.opened).toEqual(["src/client/styles.css", "src/server/main.ts"]);
    expect(panel.node.querySelector('[data-part="file-results"]')).toBeNull();
    expect(input.value).toBe("");
    // The tree follows: the folder of the opened file is now open and the file is current.
    expect(panel.node.querySelector('[data-part="file-tree"] [aria-current="true"]')?.textContent).toBe("main.ts");
  } finally {
    panel.stop();
  }
});

test("a search with no match says how much was searched, and wrap is a pressed toggle", async () => {
  const panel = mount(() => "one\ntwo");
  try {
    await settle(() => expect(panel.node.textContent).toContain("one"));
    const input = panel.node.querySelector<HTMLInputElement>('input[aria-label="Go to file"]')!;
    input.focus();
    input.value = "styx";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await settle(() => expect(panel.node.textContent).toContain("No file matches “styx”"));
    expect(panel.node.textContent).toContain("Searched 3 files in app");

    const wrap = panel.node.querySelector<HTMLButtonElement>('button[aria-label="Wrap lines"]')!;
    expect(wrap.getAttribute("aria-pressed")).toBe("false");
    wrap.click();
    await settle(() => expect(wrap.getAttribute("aria-pressed")).toBe("true"));
    wrap.click();
    await settle(() => expect(wrap.getAttribute("aria-pressed")).toBe("false"));
  } finally {
    panel.stop();
  }
});

test("a delayed highlight preserves a selection until it clears", async () => {
  const highlighter = vi.spyOn(syntax, "highlightFile").mockImplementation(() => undefined);
  const panel = mount(() => "const name");
  const selection = document.getSelection()!;
  try {
    await settle(() => expect(panel.node.textContent).toContain("const name"));
    const line = panel.node.querySelector('[data-line="1"]')!.lastElementChild!;
    selection.selectAllChildren(line);
    expect(selection.toString()).toBe("const name");
    document.dispatchEvent(new Event("selectionchange"));
    highlighter.mock.calls.at(-1)![2]([[{ content: "const", color: "keyword" }, { content: " name", color: "plain" }]]);
    flush();
    expect(selection.toString()).toBe("const name");
    expect(line.querySelector("[data-syntax]")).toBeNull();
    selection.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
    await settle(() => expect(line.querySelector('[data-syntax="keyword"]')?.textContent).toBe("const"));
  } finally {
    highlighter.mockRestore();
    selection.removeAllRanges();
    panel.stop();
  }
});

test("selected lines can be quoted into the thread from the action under them", async () => {
  const panel = mount(() => "alpha\nbeta\ngamma");
  try {
    await settle(() => expect(panel.node.textContent).toContain("gamma"));
    expect(panel.node.querySelector('[data-part="quote-action"]')).toBeNull();
    const second = panel.node.querySelector('[data-line="2"]')!;
    const third = panel.node.querySelector('[data-line="3"]')!;
    const range = document.createRange();
    range.setStart(second.lastElementChild!, 0);
    range.setEnd(third.lastElementChild!, 1);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
    await settle(() => expect(panel.node.querySelector('[data-part="quote-action"]')).not.toBeNull());
    expect(panel.node.textContent).toContain("Ln 2–3 · 2 lines selected");

    // Pressing the action keeps it there for the click.
    const action = panel.node.querySelector<HTMLButtonElement>('[data-part="quote-action"] button')!;
    action.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    flush();
    expect(panel.node.querySelector('[data-part="quote-action"]')).not.toBeNull();
    action.click();
    await settle(() => expect(panel.node.querySelector('[data-part="inline-comment-box"]')).not.toBeNull());
    const quote = panel.node.querySelector('[data-part="inline-comment-quote"]')!.textContent!;
    expect(quote).toContain("beta");
    expect(quote).toContain("gamma");
    expect(quote).not.toContain("alpha");
    await settle(() => expect(panel.node.querySelector('[data-part="quote-action"]')).toBeNull());
  } finally {
    document.getSelection()?.removeAllRanges();
    panel.stop();
  }
});
