# Brainstorm

## Screens

[Board and chat in Paper](https://app.paper.design/file/01M71V1GDSWDYPVJ0VPPF6TVNZ/Pa1P/a32QO) captures the dark desktop screen at 1728 × 1117. The sample board uses the workspace discussion. New users start with an empty board.

- src/client/api.tsx owns the board, draft editor, selection actions, creation tray, view controls and conversation pane. The tray holds New note, Add file and Connect cards. Zoom and Fit sit quietly at the bottom right, and move above the tray on a narrow canvas. Connect starts from the selected card, or asks for one. The selected card offers Ask, Edit, Connect and Delete. Double-click the background or use New note. The first line becomes the title.
- The canvas and Chat share the shell's stage, as Code does, and both run to its bottom edge. The shell draws the one rounded surface. Its footer (the MCP count) floats over the canvas at the bottom left. The panes have square corners and no fill or ring. The resize handle is the single `edge` line between them.
- The bottom line has three places, all centred 36 up from the edge: footer controls on the left, the creation tray in the middle, zoom and Fit on the right.
- Cards, the tray and other floating tools use one small shadow (`0 2px 8px`, 20% black), short enough that the bottom edge never cuts the tray's. Floating tools use `card` with an `edge` ring.
- src/client/canvas.tsx owns the UI SDK viewport, dragging and SVG connections. Cards are 240, 320 or 480 canvas units wide. The toolbar sits outside the scaled world. Fit frames the saved cards. Alt and arrows move a focused note.
- src/client/attachment.tsx shows images or a text excerpt of HTML. It never executes the source.
- src/client/pieces.tsx draws the kit: tags, facts, checklist, colours, code, quote and link. Checklists are read only. A link in first place appears above the title. The card sets the gaps: 4 between a dark card's title and text, 16 elsewhere. Words sit 20 from the edge (28 on paper, 24 on pink), images and code 8.
- src/client/glyph.tsx holds the line icons copied from Paper.
- Coloured notes tilt up to 3 degrees, fixed by card ID. Their action bar counters the tilt. Dark and proposed cards remain straight. The selected card has a violet outline. Proposed cards have a dashed outline with Keep and Dismiss.

## Parts it offers

The window entry exports Brainstorm. The generated screen search exposes Board, Canvas, board-card, card-actions and Attachment. Other plugins can extend the selected card actions through the existing window contribution API. The canvas stays private. There is no arbitrary widget execution.

## What it adds to others

No additions to Code or the Chat screen. Brainstorm embeds Chat's Composer and OpenThread. First Send creates a Chat thread with its own folder. The board retains the thread ID. Ask copies the card revision into the editable draft and stages images through Chat on a local Runner. The thread's approved board tools can read an outline independently of selection.

## If you change X, check Y

- Composer size or placement affects Chat and AI's agent row, permission cards and send controls. Check the MCP trigger in the agent row on narrow panels.
- If the shell's stage fill, corners, ring or footer change, check the bottom line with Chat open and closed. `styles.css` positions the shell's `footer` at every width, including app builds from before the shell floated it.
- If an edit changes card size, check arrow endpoints, Fit, the attachment preview and the selected actions.
- If a board operation changes, check MCP exclusions, the thread binding and pending suggestion acceptance.

## Primitives used

Tokamaq Button, Resizable and icons. UI SDK Toolbar, createViewport and createMove. The existing Chat components retain their own styling.

## Open questions

Paper also shows sketches, live components, phone pages, versions and comparison. These have no working action yet, so the app shows no buttons for them.

Shared project membership, reusable widget schemas, multiple boards and executable previews are deferred.
