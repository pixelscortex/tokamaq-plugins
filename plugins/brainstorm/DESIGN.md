# Brainstorm

## Screens

[Board and chat in Paper](https://app.paper.design/file/01M71V1GDSWDYPVJ0VPPF6TVNZ/Pa1P/a32QO) captures the dark desktop screen at 1728 × 1117. The sample board uses the workspace discussion. New users start with an empty board.

- src/client/api.tsx owns the board, saving, selection actions, the Undo bar, creation tray, view controls and conversation pane. The tray holds New note, Add file, New sketch and Connect cards. New arrows have no label unless one is typed. Zoom and Fit sit quietly at the bottom right, and move above the tray on a narrow canvas. Connect starts from the selected card, or asks for one. The selected card offers Ask, Edit, Connect and Delete. Double-click the background or use New note. The first line becomes the title.
- Cards are written in place, by the member or an agent. Double-click a card, press Enter on it or use Edit; there is no dialog. The card straightens and keeps its words where they were. Escape, ⌘Enter or a press outside saves. A save sends only what changed. If it fails, the words return to the editor. An empty new note is dropped.
- src/client/card.tsx draws one card. While it is open, the action bar becomes bold, italic, strikethrough, link, list, checklist, five colours and S, M, L widths. The round "+" on the bottom edge adds a piece at the end.
- src/client/editor.ts is a small ProseMirror editor over src/client/doc.ts. src/client/view.ts draws the same document at rest, so both share the `.bs-doc` rules in styles.css. src/shared/markdown.ts keeps text as light Markdown.
- Checks tick straight on the board.
- Cards an agent adds are ordinary cards. One bar above the tray says what arrived and offers Undo. Additions within a minute of each other share it. Undo leaves any card the member has moved or edited. The close button keeps everything and hides the bar.
- The canvas and Chat share the shell's stage, as Code does, and both run to its bottom edge. The shell draws the one rounded surface. Its footer (the MCP count) floats over the canvas at the bottom left. The panes have square corners and no fill or ring. The resize handle is the single `edge` line between them.
- The bottom line has three places, all centred 36 up from the edge: footer controls on the left, the creation tray in the middle, zoom and Fit on the right.
- Cards sit on the board with Paper's deep shadow (dark `0 12px 32px` 50% black, notes `0 10px 28px` 35%). Previews, sketches and control tracks are sunk into the card. The tray and other floating tools keep one small shadow (`0 2px 8px`, 20% black), so the bottom edge never cuts it. Floating tools use `card` with an `edge` ring.
- src/client/canvas.tsx owns the UI SDK viewport, dragging and SVG connections. Cards are 240, 320 or 480 canvas units wide. The toolbar sits outside the scaled world. Arrows start and end at the card edges and follow a card while it is dragged. src/shared/arrows.ts finds each label a free spot; with none, it sits on the line with a backing. src/shared/placement.ts puts an agent's card in the nearest free spot. Fit frames the saved cards. Scrolling zooms at the pointer. Drag the empty board, hold Shift while scrolling or use the arrow keys to pan. Alt and arrows move a focused note.
- src/client/attachment.tsx shows images or a text excerpt of HTML. It never executes the source.
- The kit has text, tags, facts, checklist, colours, code, quote, link, controls, frame and sketch. A link, frame or sketch in first place appears above the title.
- Controls (picker, slider, field, switch) work on the board and save what is chosen. src/shared/controls.ts keeps them as one line of text each, which is also how they are edited. They hold a choice; they do not run anything. A frame draws mock buttons in a well. A sketch is SVG paths drawn with the pointer while the card is open.
- Opening a card slides the board just enough to show the card and its bar.
- The card sets the gaps: 4 between a dark card's title and text, 16 elsewhere. Words sit 20 from the edge (28 on paper, 24 on pink), images and code 8.
- src/client/glyph.tsx holds the line icons copied from Paper.
- Coloured notes tilt up to 3 degrees, fixed by card ID. Their action bar counters the tilt. An open card and dark cards are straight. The selected card has a violet outline.

## Parts it offers

The window entry exports Brainstorm. The generated screen search exposes Board, Canvas, board-card, card-actions and Attachment. Other plugins can extend the selected card actions through the existing window contribution API. The canvas stays private. There is no arbitrary widget execution.

## What it adds to others

No additions to Code or the Chat screen. Brainstorm embeds Chat's Composer and OpenThread. First Send creates a Chat thread with its own folder. The board retains the thread ID. Ask copies the card revision into the editable draft and stages images through Chat on a local Runner. The thread's approved board tools can read an outline independently of selection.

Brainstorm registers the board’s conversation with Chat while loaded. Board
threads and their children stay out of the general Chat sidebar, including its
archive. The board still opens the same conversation.

## If you change X, check Y

- Composer size or placement affects Chat and AI's agent row, permission cards and send controls. Check the MCP trigger in the agent row on narrow panels.
- If the shell's stage fill, corners, ring or footer change, check the bottom line with Chat open and closed. `styles.css` positions the shell's `footer` at every width, including app builds from before the shell floated it.
- If an edit changes card size, check arrow endpoints, Fit, the attachment preview and the selected actions.
- If a piece or its spacing changes, check it at rest and while editing, on all five colours.
- If a board operation changes, check MCP exclusions, the thread binding and Undo.

## Primitives used

Tokamaq Button, Resizable and icons. UI SDK Toolbar, createViewport and createMove. ProseMirror for editing. The existing Chat components retain their own styling.

## Open questions

Paper also shows image grids, live components, phone pages, versions and comparison. These have no working action yet, so the app shows no buttons for them.

Shared project membership, reusable widget schemas, multiple boards and executable previews are deferred.
