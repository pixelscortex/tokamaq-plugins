# Essentials

Open a local Markdown link in an assistant reply to preview the file beside
the conversation. For example, a reply can contain
`[Notes](./docs/notes.md)`. Links inside those notes resolve from their folder.
Use **Enable JavaScript** only for trusted, self-contained documents. Classic inline
scripts run inside an opaque-origin iframe. External scripts, inline event
attributes, modules, local asset loading and app storage are unavailable.
A sandbox does not guarantee protection from resource exhaustion.

The Runner resolves Chat’s folder for the caller on each read. Relative and
absolute paths must stay under that folder, including symlink targets. It can
read ignored files. Additional Code repositories and unrelated folders are
outside this binding. Files are read in 384 KiB chunks. Limits are 2 MiB for
documents and source text, 16 MiB for PDFs and images and 64 MiB for video.
Playback depends on the webview’s codecs. PDF rendering uses unpdf’s PDF.js
build. No remote document service is involved.

Build against the paired Tokamaq checkout. The shell needs the matching
sandbox loader hash and local media policy in both app/index.html and
app/src-tauri/tauri.conf.json. Rebuild older app versions before using
interactive HTML or video. Essentials depends on Chat and is optional.
From the plugins checkout run `./install.sh essentials` for a local install.

For checks run `bun run test` here and
`bun run test:suite browser essentials.spec.ts` from the plugins checkout.
