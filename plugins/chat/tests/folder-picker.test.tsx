import { fireEvent, screen, waitFor, within } from "@testing-library/dom";
import userEvent from "@testing-library/user-event";
import { render } from "@solidjs/web";
import { TokamaqClient, type ClientTransport } from "@tokamaq/sdk";
import { ClientContext } from "@tokamaq/sdk/solid";
import { afterEach, expect, test, vi } from "vitest";
import { Empty } from "../src/client/ui/empty";

afterEach(() => vi.unstubAllGlobals());

function picker() {
  const host = document.createElement("div");
  document.body.append(host);
  const action = vi.fn(async (..._args: unknown[]) => "/verified/project");
  const onFolder = vi.fn();
  const client = new TokamaqClient({ action } as unknown as ClientTransport);
  const unmount = render(() => (
    <ClientContext value={client}>
      <Empty folders={["/existing"]} folder={{ kind: "chosen", path: "/existing" }} onFolder={onFolder} />
    </ClientContext>
  ), host);
  return { action, onFolder, view: within(host), close: () => { unmount(); host.remove(); } };
}

test("cancelled native picker keeps the selection and does not check a path", async () => {
  const native = vi.fn(async () => null);
  vi.stubGlobal("tokamaqChooseProjectFolder", native);
  const { action, onFolder, close } = picker();
  try {
    await userEvent.click(screen.getByRole("button", { name: "Choose a folder…" }));
    await waitFor(() => expect(native).toHaveBeenCalledOnce());
    expect(action).not.toHaveBeenCalled();
    expect(onFolder).not.toHaveBeenCalled();
    expect(screen.getByRole("radio", { name: "existing" }).getAttribute("aria-checked")).toBe("true");
  } finally {
    close();
  }
});

test("native picker paths go through folder checking before selection", async () => {
  const native = vi.fn(async () => "/picked/project");
  vi.stubGlobal("tokamaqChooseProjectFolder", native);
  const { action, onFolder, close } = picker();
  try {
    await userEvent.click(screen.getByRole("button", { name: "Choose a folder…" }));
    await waitFor(() => expect(onFolder).toHaveBeenCalledWith({ kind: "chosen", path: "/verified/project" }));
    expect(native).toHaveBeenCalledOnce();
    expect(action.mock.calls[0]).toContainEqual({ path: "/picked/project" });
    expect(screen.getByRole("button", { name: "Type a path…" })).toBeTruthy();
  } finally {
    close();
  }
});

test("without a native picker Choose a folder opens the typed dialog", async () => {
  const { close } = picker();
  try {
    await userEvent.click(screen.getByRole("button", { name: "Choose a folder…" }));
    expect(await screen.findByRole("dialog", { name: "Choose a folder" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Type a path…" })).toBeNull();
  } finally {
    close();
  }
});

test("recent folders and No folder clear a native picker error", async () => {
  const native = vi.fn(async () => { throw new Error("Picker unavailable"); });
  vi.stubGlobal("tokamaqChooseProjectFolder", native);
  const { close, onFolder, view } = picker();
  try {
    for (const [name, selection] of [
      ["existing", { kind: "chosen", path: "/existing" }],
      ["No folder", { kind: "own" }],
    ] as const) {
      fireEvent.click(view.getByRole("button", { name: "Choose a folder…" }));
      expect((await view.findByRole("alert")).textContent).toBe("Picker unavailable");
      fireEvent.click(view.getByRole("radio", { name }));
      expect(onFolder).toHaveBeenLastCalledWith(selection);
      await waitFor(() => expect(view.queryByRole("alert")).toBeNull());
    }
    expect(native).toHaveBeenCalledTimes(2);
  } finally {
    close();
  }
});
