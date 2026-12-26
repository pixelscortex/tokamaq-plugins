# Essentials

## Screens

[Essentials · Markdown preview](https://app.paper.design/file/01M71V1GDSWDYPVJ0VPPF6TVNZ/Pb1V/b3EB4)
on App 1:1 · Essentials shows a local document alongside Chat. There is no rail entry.
The preview lives in the shell panel and closes with its conversation.

The header shows the path relative to the thread’s folder. Reload reads the
file again. Back returns to a previous document. Close releases the preview.
Markdown uses Chat’s renderer in a centered 560 px column with left-aligned text. Images and videos fit the available space.
PDF shows one page at a time. HTML starts with scripting off. Enable JavaScript starts
a fresh sandbox and Disable JavaScript returns to the static document.

## Parts it offers

The client entry exports FilePreview for callers with a path and bytes.
An open callback receives relative links resolved from the document.
PreviewPanel binds the shell panel to a thread and the surrounding conversation.

## What it adds to others

ConversationFiles appends a hidden marker to the conversation log inside
Chat’s OpenThread. The listener on that log handles local Markdown links
in Chat, Code and Brainstorm. External links and inline code keep their existing
behavior. Code’s Files panel and this preview can share the panel column.

## If you change X, check Y

- The conversation log or its Markdown anchors affect link handling in all three surfaces.
- Changes to panel height or scrolling need a check with Code’s Files panel open.
- Changes to the HTML loader require updating the hash in the sandbox policy,
  the shell’s index.html and the desktop content policy.

## Primitives used

Region.Panel, Button, icons, Chat Markdown and the native sandboxed iframe,
video, image and canvas elements.
