import { mcp } from "plugin:mcp/contracts";
import { api } from "./_generated/api";

const written =
  "Text takes light Markdown: **bold**, *italic*, `code`, [links](https://…), - lists and [ ] checks. Tone dark/paper/yellow/pink/green. Width 240/320/480. Piece kinds: text, quote, tags (comma separated), code, facts (one Key: value per line), checklist ([ ] or [x] lines), link (https URL), colours (#RRGGBB separated by spaces), controls (one per line: \"State: Rest | [Holding] | Kept\" picker, \"Hold time: 600 / 1200 ms\" slider, \"Label: words\" field, \"Sound: on\" switch), frame (button mock-ups side by side: Hold | Swipe), sketch (one SVG path per line, starting with M, in a 304 by 200 box). A link, frame or sketch given first sits above the title. Prefer cards built from pieces over plain text.";

export const tools = mcp.register({
  tools__outline: {
    description: "Read a paginated outline of the current Brainstorm board, including note IDs, versions, and labeled connections. Only available in this board’s thread.",
    run: api.tools.outline,
  },
  tools__read: {
    description: "Read a full card on the current Brainstorm board, including file metadata, neighbors, and versions. Use assets.open to inspect the actual file.",
    run: api.tools.read,
  },
  tools__propose: {
    description: "Add one card to the current Brainstorm board. It appears at once; the member can undo it. Put the title on the first line and details below. Optional near is a card ID. " +
      written,
    run: api.tools.propose,
  },
  tools__apply: {
    description: "Add cards, labelled links or both to the current Brainstorm board in one step. They appear at once; the member can undo the batch. Link new cards by ref and existing cards by ID; a link may join two existing cards. You cannot edit or delete cards. Title on the first line of text. " +
      written,
    run: api.tools.apply,
  },
  assets__open: {
    description: "Copy a board image to this thread's folder for inspection with your image viewer, or read a short inert HTML source excerpt. Requires a card ID from outline.",
    run: api.assets.open,
  },
  assets__proposeImage: {
    description: "Add an image card. Save a PNG, JPEG or WebP in the current board thread folder first. Provide its plain filename only, with no directories. It appears at once; the member can undo it.",
    run: api.assets.proposeImage,
  },
});
