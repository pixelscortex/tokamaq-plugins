# Brainstorm

One persistent canvas per member in the connected workspace. Depends on Chat. Install AI, a configured provider and MCP for agent turns. The first Send creates the thread, so a board with no messages needs no thread or repository. Closing the pane leaves the conversation intact.

Double-click the board to write a note, or a card to edit it. Typing `- `, `[] `, `> ` or `**bold**` formats as you go. Checks tick on the board, and pickers, sliders, fields and switches work there too. The pencil starts a sketch.

Use Connect on one card, type the relationship and select the other card. Click an arrow to remove it. Ask adds a snapshot to the visible draft. Cards an agent adds appear at once with one Undo, which leaves cards you have since touched. Agents cannot edit or delete cards. Disabling MCP tools leaves manual reference sharing available.

## Board thread tools

- `brainstorm/tools:outline` pages through card summaries. Use `brainstorm/tools:read` for one card, its pieces and neighbours.
- `brainstorm/tools:propose` adds a note. `brainstorm/tools:apply` adds cards, links or both in one step. A link may join two existing cards. A refused request returns `error` and changes nothing. Widths are 240, 320 and 480 pixels.
- `brainstorm/assets:open` copies an image into the local thread folder for an agent with an image viewer or returns an HTML source excerpt. The image path is local to that runner. MCP returns text.
- `brainstorm/assets:proposeImage` takes a plain PNG, JPEG or WebP filename in that folder and adds an image card. The board stores its own copy.

## Persistence

Server tables store board membership, thread ID, cards and labeled edges. Each edit or move checks the card version. Uploaded PNG, JPEG, WebP and HTML files are limited to 20 MB. Storage owns the bytes beside the connected database. A card references the file ID. The server checks that the upload belongs to this board and has no other card before attaching. Deleting the card removes its edges and owned file. A failed add attempts to discard the completed upload. An interrupted client can still leave an unattached file.

Storage links grant read access. Never publish them through outline or put them in a draft. HTML previews show the first 4096 bytes as text. Ask includes up to 1600 bytes of source. An image sent through Ask uses a separate local Chat copy. Removing the original leaves past messages intact.

## Testing

Run the repository's brainstorm suite with Bun. It uses a disposable Runner and the AI test bridge, opens a real turn, checks the MCP catalog and thread scope and exercises storage, stale edits and Undo. It does not call a paid model. `brainstorm.spec.ts` in the browser suite covers writing, editing, ticking, dragging, pasting and Undo. Use the updated Chat and MCP builds alongside Brainstorm. The window uses Chat's stageImage helper and Brainstorm registers only its thread tools and image actions in `src/server/mcp.ts`.
