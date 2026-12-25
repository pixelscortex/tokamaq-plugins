import { createHighlighter, type Highlighter, type Language } from "@lumis-sh/lumis/client";
import { highlight } from "./highlight";

type Packed = { id: string; aliases: string[]; compressed: string; languagePackage: object; requires: Packed[] };
declare const PACKED_GRAMMARS: Packed[];

async function unpack({ id, aliases, compressed, languagePackage, requires }: Packed): Promise<Language> {
  const bytes = Uint8Array.from(atob(compressed), c => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return {
    id,
    aliases,
    packageName: `@lumis-sh/wasm-${id}`,
    languagePackage,
    wasm: await new Response(stream).arrayBuffer(),
    requires: await Promise.all(requires.map(unpack)),
  };
}

const grammars = new Map<string, Packed>();
for (const grammar of PACKED_GRAMMARS) {
  for (const label of [grammar.id, ...grammar.aliases]) grammars.set(label.toLowerCase(), grammar);
}
const parser = createHighlighter();
const loading = new Map<string, Promise<void>>();

function load(instance: Highlighter, grammar: Packed) {
  const language = grammar.id;
  if (!loading.has(language)) {
    loading.set(language, unpack(grammar).then(lang => instance.loadLanguage(lang)));
  }
  return loading.get(language);
}

async function parse(content: string, language: string) {
  const grammar = grammars.get(language.toLowerCase());
  if (!grammar) return;
  const instance = await parser;
  await load(instance, grammar);
  if (grammar.id === "markdown") {
    const embedded = new Set<Packed>();
    for (const match of content.matchAll(/^[ \t>]*(?:`{3,}|~{3,})[ \t]*([\w+-]+)/gm)) {
      const nested = grammars.get(match[1]!.toLowerCase());
      if (nested) embedded.add(nested);
    }
    await Promise.allSettled(Array.from(embedded, nested => load(instance, nested)));
  }
  return highlight(instance, content, grammar.id);
}

self.onmessage = async ({ data }: MessageEvent<{ id: number; content: string; language: string }>) => {
  const { id, content, language } = data;
  try {
    self.postMessage({ id, lines: await parse(content, language) });
  } catch {
    self.postMessage({ id });
  }
};
