import { join } from "node:path";
import { getLanguage } from "@lumis-sh/lumis/client";
import { getThemeStyle, styleToCss } from "@lumis-sh/lumis/formatters/html";
import { scopes, syntaxKey, themes } from "./src/client/lib/syntax-theme";
import bash from "@lumis-sh/wasm-bash";
import css from "@lumis-sh/wasm-css";
import go from "@lumis-sh/wasm-go";
import html from "@lumis-sh/wasm-html";
import javascript from "@lumis-sh/wasm-javascript";
import json from "@lumis-sh/wasm-json";
import markdown from "@lumis-sh/wasm-markdown";
import python from "@lumis-sh/wasm-python";
import rust from "@lumis-sh/wasm-rust";
import sql from "@lumis-sh/wasm-sql";
import toml from "@lumis-sh/wasm-toml";
import tsx from "@lumis-sh/wasm-tsx";
import typescript from "@lumis-sh/wasm-typescript";
import yaml from "@lumis-sh/wasm-yaml";

async function pack({ id, aliases, wasm, languagePackage, requires }: typeof bash) {
  if (!(wasm instanceof URL)) throw new Error(`Missing grammar URL for ${id}`);
  const labels = new Set(aliases);
  for (const glob of getLanguage(id)?.extensions ?? []) {
    const extension = glob.slice(2);
    if (extension !== id && getLanguage(extension)?.id === id) labels.add(extension);
  }
  if (id === "bash") labels.add("zsh");
  const languages = languagePackage.languages as Record<string, object>;
  return {
    id,
    aliases: [...labels],
    languagePackage: {
      ...languagePackage,
      languages: { ...languages, [id]: { ...languages[id], aliases: [...labels] } },
    },
    compressed: Buffer.from(Bun.gzipSync(await Bun.file(wasm).bytes())).toString("base64"),
    requires: await Promise.all((requires ?? []).map(pack)),
  };
}

const grammars = await Promise.all([
  bash, css, go, html, javascript, json, markdown, python, rust, sql, toml, tsx, typescript, yaml,
].map(pack));
const bundle = await Bun.build({
  entrypoints: [join(import.meta.dir, "src/client/lib/syntax.worker.ts")],
  banner: `/*!
${await Bun.file(join(import.meta.dir, "syntax-licenses.txt")).text()}*/`,
  target: "browser",
  format: "iife",
  minify: true,
  define: { "import.meta.url": "self.location.href", PACKED_GRAMMARS: JSON.stringify(grammars) },
});
if (!bundle.success) throw new AggregateError(bundle.logs);
await Bun.write(join(import.meta.dir, "portable-client.js"), bundle.outputs[0]);

const viewer = '[data-part="file-viewer-code"]';
const stylesheet = themes.map(theme => {
  const prefix = theme.appearance === "light" ? '[data-theme="light"] ' : "";
  const rules = [`${prefix}${viewer}{color:${theme.highlights.normal.fg}}`];
  if (prefix) rules.push(`${prefix}${viewer} [data-syntax]{font-weight:normal;font-style:normal;text-decoration:none;color:inherit}`);
  for (const scope of scopes) {
    const key = syntaxKey(scope);
    const style = getThemeStyle(theme, scope);
    const token = styleToCss({ ...style, bg: undefined }, { compact: true });
    rules.push(`${prefix}${viewer} .tokamaq-syntax-${key}{${token}}`);
    rules.push(`${prefix}.tokamaq-snippet-${key}{color:${style?.fg ?? "inherit"}}`);
  }
  return rules.join("\n");
});
await Bun.write(join(import.meta.dir, "portable-syntax.css"), stylesheet.join("\n"));
