import { contract } from "@tokamaq/sdk";

interface FieldBase {
  /** Saved under this name; renaming it forgets the saved value. */
  readonly key: string;
  readonly title: string;
  /** One line under the title. */
  readonly note?: string;
  /**
   * Who shares the value: this computer (folders, local tools), the person on every
   * device, or everyone on the server (owners and admins change it).
   */
  readonly scope: "computer" | "person" | "server";
}

export type Field = FieldBase & (
  | { readonly type: "text"; readonly default?: string; readonly placeholder?: string }
  | { readonly type: "number"; readonly default: number; readonly min?: number; readonly max?: number }
  | { readonly type: "switch"; readonly default: boolean }
  | { readonly type: "choice"; readonly default: string; readonly options: readonly { readonly value: string; readonly label: string }[] }
  | { readonly type: "folder"; readonly placeholder?: string }
);

export type Value = string | number | boolean;

/** One plugin's settings. `id` is that plugin's id, and `name` heads its group on the page. */
export interface Section {
  readonly id: string;
  readonly name: string;
  readonly fields: readonly Field[];
  /** Refuses a value for a reason only this plugin knows, as a sentence for the person. */
  check?(input: { key: string; value: Value }): Promise<string | null>;
}

/**
 * Declare settings and get a form, storage and checks for them:
 *
 * ```ts
 * import * as settings from "plugin:settings/contracts";
 * export default provide(settings.section, { id: "code", name: "Code", fields: [ … ] });
 * ```
 *
 * Read them in an action with `read` from `plugin:settings/server`; an unset field is
 * absent there, so the reader keeps its own default. A plugin that needs its own layout
 * declares no section and draws a view with `placement: "settings"`.
 */
export const section = contract<Section>("section", { on: "caller", dataMethods: true });
