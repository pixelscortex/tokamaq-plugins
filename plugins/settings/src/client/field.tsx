import { For, Show, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Button, Input, Select, Switch } from "@tokamaq/ui";
import type { Field, Value } from "../contracts";

const SCOPES = { computer: "Only on this computer", person: "On all your devices", server: "For everyone on this server" } as const;

/** The desktop's own folder dialog; a browser has none, so the path is typed. */
function folderPicker(): (() => Promise<string | null>) | undefined {
  return (window as Window & { tokamaqChooseProjectFolder?: () => Promise<string | null> }).tokamaqChooseProjectFolder;
}

/** One setting: what it is on the left, its control on the right, and why a value was refused under both. */
export function FieldRow(props: {
  readonly field: Field;
  /** Undefined while the default applies. */
  readonly value: Value | undefined;
  /** Resolves with the reason when the value was refused. */
  readonly onSave: (value: Value | undefined) => Promise<string | undefined>;
}): JSX.Element {
  const [problem, setProblem] = createSignal<string>();
  const problemId = () => `setting-problem-${props.field.key}`;
  const save = async (value: Value | undefined) => {
    const refused = await props.onSave(value);
    setProblem(refused);
    return !refused;
  };
  return (
    <div class="flex flex-col gap-1">
      <div class="flex min-h-12 flex-wrap items-center gap-x-6 gap-y-2">
        <div class="flex min-w-0 flex-1 flex-col">
          <span class="text-row text-ink">{props.field.title}</span>
          <span class="text-label text-ink-3">{[props.field.note, `${SCOPES[props.field.scope]}.`].filter(Boolean).join(" ")}</span>
        </div>
        <Control field={props.field} value={props.value} invalid={problem() !== undefined} describedBy={problemId()} onSave={save} />
      </div>
      <Show when={problem()}>{(message) => <p id={problemId()} role="alert" class="text-label text-removed">{message()}</p>}</Show>
    </div>
  );
}

function Control(props: {
  readonly field: Field;
  readonly value: Value | undefined;
  readonly invalid: boolean;
  readonly describedBy: string;
  readonly onSave: (value: Value | undefined) => Promise<boolean>;
}): JSX.Element {
  const { field } = props;
  if (field.type === "switch") {
    return <Switch aria-label={field.title} checked={(props.value ?? field.default) === true} onCheckedChange={(on: boolean) => void props.onSave(on)} />;
  }
  if (field.type === "choice") {
    return (
      <Select.Root value={String(props.value ?? field.default)} items={field.options.map(({ value, label }) => ({ value, label }))}
        onValueChange={(value: unknown) => { if (typeof value === "string") void props.onSave(value); }}>
        <Select.Trigger aria-label={field.title}><Select.Value /></Select.Trigger>
        <Select.Content>
          <For each={field.options}>{(option) => <Select.Item value={option.value}>{option.label}</Select.Item>}</For>
        </Select.Content>
      </Select.Root>
    );
  }
  const picker = field.type === "folder" ? folderPicker() : undefined;
  const [edited, setEdited] = createSignal<string>();
  const saved = () => String(props.value ?? (field.type === "folder" ? "" : field.default ?? ""));
  async function commit(raw = edited()) {
    const next = raw?.trim();
    if (next === undefined || next === saved()) return void setEdited(undefined);
    const value = next === "" ? undefined : field.type === "number" ? Number(next) : next;
    if (await props.onSave(value)) setEdited(undefined);
  }
  return (
    <div class="flex items-center gap-2">
      <Input class="w-field" mono={field.type === "folder"} aria-label={field.title} aria-invalid={props.invalid ? "true" : undefined}
        aria-describedby={props.invalid ? props.describedBy : undefined}
        placeholder={"placeholder" in field ? field.placeholder : undefined} inputmode={field.type === "number" ? "decimal" as const : undefined}
        value={edited() ?? saved()}
        onInput={(event) => setEdited(event.currentTarget.value)}
        onBlur={() => void commit()}
        onKeyDown={(event) => {
          if (event.isComposing) return;
          if (event.key === "Enter") { event.preventDefault(); void commit(); }
          if (event.key === "Escape") setEdited(undefined);
        }} />
      <Show when={picker}>
        {(pick) => (
          <Button onClick={() => void pick()().then((folder) => {
            if (!folder) return;
            setEdited(folder);
            return commit(folder);
          })}>Choose…</Button>
        )}
      </Show>
    </div>
  );
}
