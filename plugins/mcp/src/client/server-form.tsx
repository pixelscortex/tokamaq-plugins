import { For, Show, createSignal } from "solid-js";
import { Button, Input, Select, Switch, Textarea } from "@tokamaq/ui";
import type { ArgsOf } from "@tokamaq/sdk";
import { api } from "../server/_generated/api";
import type { Server } from "./shared";

type Auth = "none" | "bearer" | "oauth";
const authOptions: { value: Auth; label: string }[] = [
  { value: "none", label: "None" }, { value: "bearer", label: "Bearer token" }, { value: "oauth", label: "OAuth" },
];

/** Add or edit a registered server. Stored secrets are write-only: the form never fills them in. */
export function ServerForm(props: {
  server: Server | "new";
  busy: boolean;
  cancel(): void;
  save(args: ArgsOf<typeof api.servers.set>): void;
}) {
  const existing = props.server === "new" ? undefined : props.server;
  const [type, setType] = createSignal(existing?.type ?? "http");
  const [auth, setAuth] = createSignal<Auth>(existing?.type === "http" ? existing.auth : "none");
  const [clientId, setClientId] = createSignal("");
  const [name, setName] = createSignal(existing?.name ?? "");
  const [url, setUrl] = createSignal(existing?.type === "http" ? existing.url : "");
  const [command, setCommand] = createSignal(existing?.type === "stdio" ? existing.command : "");
  const [args, setArgs] = createSignal(existing?.type === "stdio" ? existing.args.join("\n") : "");
  const [key, setKey] = createSignal("");
  const [value, setValue] = createSignal("");
  const [secrets, setSecrets] = createSignal<{ key: string; value: string }[]>([]);
  const [clear, setClear] = createSignal(false);
  function stageSecret() {
    if (key() && value()) {
      setSecrets((items) => [...items.filter((item) => item.key !== key()), { key: key(), value: value() }]);
      setKey("");
      setValue("");
    }
  }
  return (
    <form class="flex max-w-[560px] flex-col gap-3" onSubmit={(event) => {
      event.preventDefault();
      if (type() === "stdio") stageSecret();
      props.save({ name: name().trim(), server: type() === "http"
        ? { type: "http", url: url().trim(), auth: auth(),
          ...(auth() === "bearer" && value() && { bearer: value() }),
          ...(auth() === "oauth" && (clientId() || clear()) && { clientId: clientId().trim() }) }
        : { type: "stdio", command: command(), args: args() ? args().split("\n") : [],
            ...((clear() || secrets().length) && { env: secrets() }) } });
      setValue("");
    }}>
      <h2 class="text-read font-semibold text-ink">{existing ? `Edit ${existing.name}` : "Add server"}</h2>
      <p class="text-row text-ink-2">Stored on this device. Its tools start on; turn off any you don’t want agents to use.</p>
      <Input aria-label="Server name" placeholder="Server name" required readonly={Boolean(existing)} value={name()}
        onInput={(event) => setName(event.currentTarget.value)} />
      <div class="flex items-center gap-3 text-row">
        <Switch aria-label="Use stdio transport" checked={type() === "stdio"} onCheckedChange={(on) => {
          setType(on ? "stdio" : "http"); setValue(""); setClear(false);
        }} />
        <span>{type() === "stdio" ? "Stdio" : "HTTP"}</span>
      </div>
      <Show when={type() === "http"} fallback={
        <>
          <p class="text-row text-ink-2">A command you register runs as you and can read your files, including Tokamaq’s stored connections.</p>
          <Input aria-label="Command" placeholder="Command" required value={command()}
            onInput={(event) => setCommand(event.currentTarget.value)} />
          <Textarea aria-label="Arguments, one per line" placeholder="Arguments, one per line" value={args()}
            onInput={(event) => setArgs(event.currentTarget.value)} />
          <div class="flex flex-wrap items-center gap-2">
            <Input aria-label="Environment variable name" placeholder="Variable name" value={key()}
              onInput={(event) => setKey(event.currentTarget.value)} />
            <Input type="password" autocomplete="new-password" aria-label="Environment secret" placeholder="Secret value" value={value()}
              onInput={(event) => setValue(event.currentTarget.value)} />
            <Button type="button" onClick={stageSecret} disabled={!key() || !value()}>Add secret</Button>
          </div>
          <Show when={secrets().length > 0}><p class="text-label text-ink-3">{secrets().length} secrets ready to save.</p></Show>
        </>
      }>
        <Input aria-label="Server URL" placeholder="https://example.com/mcp" required value={url()}
          onInput={(event) => setUrl(event.currentTarget.value)} />
        <Select.Root items={authOptions} value={auth()} onValueChange={(value) => {
          if (value === "none" || value === "bearer" || value === "oauth") setAuth(value);
          setValue(""); setClear(false);
        }}>
          <Select.Label>Authentication</Select.Label>
          <Select.Trigger><Select.Value /></Select.Trigger>
          <Select.Content>
            <For each={authOptions}>{(option) => <Select.Item value={option.value}>{option.label}</Select.Item>}</For>
          </Select.Content>
        </Select.Root>
        <Show when={auth() === "bearer"}>
          <Input type="password" autocomplete="new-password" aria-label="Bearer secret" placeholder="Bearer secret" value={value()}
            required={existing?.type !== "http" || !existing.hasSecrets} onInput={(event) => setValue(event.currentTarget.value)} />
        </Show>
        <Show when={auth() === "oauth"}>
          <Input aria-label="OAuth client ID" placeholder="Client ID (if required)" value={clientId()}
            onInput={(event) => setClientId(event.currentTarget.value)} />
          <p class="text-label text-ink-3">The server must accept a loopback redirect.</p>
        </Show>
      </Show>
      <Show when={type() === "stdio" && Boolean(existing?.hasSecrets) || auth() === "oauth" && existing?.type === "http" && existing.hasClientId}>
        <div class="flex items-center gap-3 text-label text-ink-2">
          <Switch aria-label="Clear saved secrets" checked={clear()} onCheckedChange={setClear} />
          <span>Clear saved secrets</span>
        </div>
      </Show>
      <div class="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={props.cancel}>Cancel</Button>
        <Button type="submit" disabled={props.busy}>Save server</Button>
      </div>
    </form>
  );
}
