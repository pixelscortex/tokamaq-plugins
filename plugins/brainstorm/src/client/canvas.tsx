import {
  For,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  type Accessor,
} from "solid-js";
import type { JSX } from "@solidjs/web";
import {
  css,
  createMove,
  createViewport,
  definePrimitive,
  live,
  type MoveDraft,
  type MovePoint,
  type Viewport,
} from "@ui-sdk/core";
import { usePrimitive } from "@ui-sdk/solid/primitive";
import { arrow } from "../shared/arrows";
import type { Rect } from "../shared/placement";
import type { Card, Edge, Point } from "../shared/types";

const CARD_WIDTH = 320;
const CARD_DEFAULT_HEIGHT = 120;
const PAN_STEP = 48;
const PAN_STEP_LARGE = 160;

type CanvasApi = {
  fit: () => void;
  zoom: (factor: number) => void;
  center: () => Point;
};

type CanvasProps = {
  cards: Card[];
  edges: Edge[];

  select: (card?: Card) => void;
  open: (card: Card, at: Point) => void;
  /** The card being written. The board slides just enough to show it and its tools. */
  editing: string | undefined;
  move: (card: Card, p: Point) => Promise<boolean>;
  add: (p: Point) => void;
  render: (card: Accessor<Card>) => JSX.Element;
  unlink: (edge: Edge) => void;
  ready: (api: CanvasApi) => void;
};

type BoardOptions = {
  getSurface: () => HTMLElement | null;
  onMove: (id: string, point: Point) => void;
  onFit: () => void;
  onAdd: (point: Point) => void;
  onClearSelection: () => void;
  onDrag: (draft: MoveDraft | null) => void;
};

type BoardState = {
  viewport: Viewport;
  positions: Record<string, MovePoint>;
  moving: MoveDraft | null;
};

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return target.matches("input, textarea, select") || (target as HTMLElement).isContentEditable;
}

const boardPrimitive = definePrimitive({
  name: "brainstorm-canvas",
  state: (): BoardState => ({
    viewport: { x: 0, y: 0, zoom: 1 },
    positions: {},
    moving: null,
  }),
  live: ["viewport", "moving"],
  api(context) {
    const opts = () => context.options() as unknown as BoardOptions;
    let dragged: MoveDraft | null = null;
    context.store.subscribe(() => {
      const { moving } = context.store.get();
      if (moving === dragged) return;
      dragged = moving;
      opts().onDrag(moving);
    });
    const viewport = createViewport(context, {
      key: "viewport",
      surface: () => opts().getSurface(),
    });
    const move = createMove(context, {
      key: "positions",
      draft: "moving",
      scale: () => viewport.get().zoom,
      set(positions) {
        const prev = context.store.get().positions;
        context.store.set({ positions });
        const onMove = opts().onMove;
        for (const [id, next] of Object.entries(positions)) {
          const old = prev[id];
          if (!old || old.x !== next.x || old.y !== next.y) {
            onMove(id, { x: next.x, y: next.y });
          }
        }
        return true;
      },
    });
    return {
      viewport,
      move,
      syncPositions(positions: Record<string, MovePoint>) {
        context.store.set({ positions });
      },
      onFit() {
        opts().onFit();
      },
      onAdd(point: Point) {
        opts().onAdd(point);
      },
      onClearSelection() {
        opts().onClearSelection();
      },
    };
  },
  slots: (slot) => ({
    surface: slot({
      attrs: () => ({
        "data-canvas-bg": "",
        style: css({
          position: "relative",
          flex: "1 1 0%",
          "min-width": "0",
          "min-height": "0",
          width: "100%",
          height: "100%",
          overflow: "hidden",
          "touch-action": "none",
          background: "transparent",
          outline: "none",
        }),
      }),
      on: {
        wheel: (event, { api }) => {
          // A pinch arrives as Ctrl. Shift pans. Both are the viewport's own.
          if (event.ctrlKey || event.metaKey || event.shiftKey) return api.viewport.wheel(event);
          event.preventDefault();
          const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 100 : 1;
          const delta = Math.max(-100, Math.min(100, event.deltaY * unit));
          if (delta)
            api.viewport.zoomBy(
              Math.exp(-delta * 0.0025),
              { x: event.clientX, y: event.clientY },
              { reason: "wheel", event },
            );
        },
        pointerdown: (event, { el, api }) => {
          const target = event.target;
          if (
            target === el ||
            (target instanceof Element && target.hasAttribute("data-canvas-bg"))
          ) {
            api.onClearSelection();
            api.viewport.pointerdown(event);
          }
        },
        dblclick: (event, { el, api }) => {
          const target = event.target;
          if (
            target === el ||
            (target instanceof Element && target.hasAttribute("data-canvas-bg"))
          ) {
            api.onAdd(api.viewport.toCanvas(event.clientX, event.clientY));
          }
        },
        keydown: (event, { api }) => {
          if (isEditableTarget(event.target)) return;
          if (api.viewport.keydown(event)) return;
          if (
            (event.key === "f" || event.key === "F") &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.altKey
          ) {
            event.preventDefault();
            api.onFit();
            return;
          }
          if (!event.altKey && !event.metaKey && !event.ctrlKey) {
            const step = event.shiftKey ? PAN_STEP_LARGE : PAN_STEP;
            if (event.key === "ArrowLeft") {
              event.preventDefault();
              api.viewport.panBy(step, 0, { reason: "imperative", event });
            } else if (event.key === "ArrowRight") {
              event.preventDefault();
              api.viewport.panBy(-step, 0, { reason: "imperative", event });
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              api.viewport.panBy(0, step, { reason: "imperative", event });
            } else if (event.key === "ArrowDown") {
              event.preventDefault();
              api.viewport.panBy(0, -step, { reason: "imperative", event });
            }
          }
        },
      },
    }),
    world: slot({
      attrs: () => ({
        style: css({
          position: "absolute",
          left: "0",
          top: "0",
          "transform-origin": "0 0",
        }),
      }),
      live: live((state, { api }) => ({
        style: api.viewport.style(state),
      })),
    }),
    card: slot<{ value: string }>({
      props: { value: "string" },
      attrs: (state, { key }) => {
        const pos = state.positions[key] ?? { x: 0, y: 0 };
        return {
          style: css({
            position: "absolute",
            left: `${pos.x}px`,
            top: `${pos.y}px`,
            width: "max-content",
          }),
        };
      },
      live: live((state, { key, api }) => ({
        style: api.move.style(state, key),
      })),
      on: {
        pointerdown: (event, { el, api, key }) => {
          const target = event.target instanceof Element ? event.target : null;
          if (target?.closest("[data-handle]") && el) {
            api.move.pointerdown(event, key, el);
          }
        },
        keydown: (event, { api, key }) => {
          if (isEditableTarget(event.target)) return;
          api.move.keydown(event, key);
        },
      },
    }),
  }),
});

/** Half the width of the edit bar, with some air. */
const EDIT_ROOM = 284;

export function Canvas(props: CanvasProps): JSX.Element {
  let surfaceEl: HTMLDivElement | undefined;
  const cardEls = new Map<string, HTMLElement>();
  const [measurement, measure] = createSignal(0);
  const observer = new ResizeObserver(() => measure((n) => n + 1));
  onCleanup(() => observer.disconnect());

  const cardMap = createMemo(() => {
    const map = new Map<string, Card>();
    for (const card of props.cards) {
      map.set(String(card._id), card);
    }
    return map;
  });

  // Arrows follow a card while it is dragged.
  const [drag, setDrag] = createSignal<MoveDraft | null>(null);
  const rects = createMemo(() => {
    measurement();
    const moving = drag();
    const map = new Map<string, Rect>();
    for (const card of props.cards) {
      const id = String(card._id);
      const el = cardEls.get(id);
      const by = moving?.keys.includes(id) ? moving : undefined;
      map.set(id, {
        x: card.x + (by?.dx ?? 0),
        y: card.y + (by?.dy ?? 0),
        w: el?.offsetWidth || card.width || CARD_WIDTH,
        h: el?.offsetHeight || CARD_DEFAULT_HEIGHT,
      });
    }
    return map;
  });
  const arrows = createMemo(() => {
    const all = rects();
    const cards = [...all.values()];
    return props.edges.flatMap((edge) => {
      const from = all.get(String(edge.from));
      const to = all.get(String(edge.to));
      return from && to ? [{ edge, ...arrow(edge.label, from, to, cards) }] : [];
    });
  });

  const fit = () => {
    const cards = props.cards;
    if (cards.length === 0) {
      handle.api.viewport.setViewport({ x: 0, y: 0, zoom: 1 }, { reason: "imperative" });
      return;
    }
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const card of cards) {
      const el = cardEls.get(String(card._id));
      const w = el?.offsetWidth || CARD_WIDTH;
      const h = el?.offsetHeight || CARD_DEFAULT_HEIGHT;
      if (card.x < left) left = card.x;
      if (card.y < top) top = card.y;
      if (card.x + w > right) right = card.x + w;
      if (card.y + h > bottom) bottom = card.y + h;
    }
    handle.api.viewport.fit(
      // Room for the tray and the Undo bar.
      { left, top, right, bottom: bottom + 72 },
      { padding: 64, maxZoom: 1 },
      { reason: "imperative" },
    );
  };

  const zoom = (factor: number) => {
    handle.api.viewport.zoomBy(factor, undefined, { reason: "imperative" });
  };

  createEffect(
    () => props.editing,
    (id) => {
      if (!id) return;
      // After the caret is placed, which reads the press's place on screen.
      const frame = requestAnimationFrame(() => {
        const card = cardEls.get(id);
        const at = rects().get(id);
        if (!card || !at) return;
        const middle = at.x + at.w / 2;
        handle.api.viewport.reveal(
          { left: middle - EDIT_ROOM, right: middle + EDIT_ROOM, top: at.y - 60, bottom: at.y + at.h + 24 },
          { padding: 8 },
        );
      });
      return () => cancelAnimationFrame(frame);
    },
  );

  const center = (): Point => {
    const v = handle.api.viewport.visible();
    const origin = { x: (v.left + v.right) / 2, y: (v.top + v.bottom) / 2 };
    const offsets = [0, -1, 1, -2, 2];
    for (const dy of offsets) {
      for (const dx of offsets) {
        const x = origin.x + dx * 352;
        const y = origin.y + dy * 210;
        if (x - EDIT_ROOM < v.left || x + EDIT_ROOM > v.right || y - 122 < v.top || y + 96 > v.bottom) continue;
        if (props.cards.every(card => Math.abs(card.x + 160 - x) >= 344 ||
          card.y >= y + 100 || card.y + (cardEls.get(card._id)?.offsetHeight ?? CARD_DEFAULT_HEIGHT) <= y - 130)) {
          return { x, y };
        }
      }
    }
    return origin;
  };

  const handle = usePrimitive(
    boardPrimitive,
    () =>
      ({
        getSurface: () => surfaceEl ?? null,
        onMove: (id: string, point: Point) => {
          const card = cardMap().get(id);
          if (card)
            void props.move(card, point).then((saved) => {
              if (!saved)
                handle.api.syncPositions(
                  Object.fromEntries(props.cards.map((c) => [c._id, { x: c.x, y: c.y }])),
                );
            });
        },
        onFit: fit,
        onAdd: (point: Point) => props.add(point),
        onClearSelection: () => props.select(undefined),
        onDrag: setDrag,
      }) as unknown as Parameters<typeof boardPrimitive>[0],
  );

  createEffect(
    () => props.cards,
    (cards) => {
      const positions: Record<string, MovePoint> = {};
      for (const card of cards) {
        positions[String(card._id)] = { x: card.x, y: card.y };
      }
      handle.api.syncPositions(positions);
    },
  );

  createEffect(
    () => true,
    () => {
      props.ready({ fit, zoom, center });
    },
  );

  const surfaceSlot = handle.slot("surface", undefined, {
    ref: (el: HTMLDivElement) => {
      surfaceEl = el;
    },
  });
  const worldSlot = handle.slot("world");

  return (
    <div {...surfaceSlot} tabindex={0}>
      <div {...worldSlot}>
        <svg
          color="#8a8a8a"
          style={{
            position: "absolute",
            left: "0",
            top: "0",
            width: "1px",
            height: "1px",
            overflow: "visible",
            "pointer-events": "none",
          }}
        >
          <defs>
            <marker
              id="brainstorm-arrow"
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path
                d="M 0 1.5 L 9 5 L 0 8.5"
                fill="none"
                stroke="currentColor"
                stroke-width="1.5"
              />
            </marker>
          </defs>
          <For each={arrows()} keyed={(item) => item.edge._id}>
            {(item) => (
              <g>
                <path
                  d={item().d}
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.5"
                  stroke-linecap="round"
                  marker-end="url(#brainstorm-arrow)"
                />
                <path
                  d={item().d}
                  fill="none"
                  stroke="transparent"
                  stroke-width="14"
                  style={{ "pointer-events": "stroke", cursor: "pointer" }}
                  onClick={(event) => {
                    event.stopPropagation();
                    props.unlink(item().edge);
                  }}
                />
              </g>
            )}
          </For>
        </svg>

        <For each={props.cards} keyed={(card) => card._id}>
          {(card) => {
            const key = String(card()._id);
            onCleanup(() => {
              const element = cardEls.get(key);
              if (element) observer.unobserve(element);
              cardEls.delete(key);
            });
            const cardSlot = handle.slot("card", () => ({ value: key }), {
              ref: (el: HTMLDivElement) => {
                cardEls.set(key, el);
                observer.observe(el);
              },
              onPointerDown: () => {
                props.select(card());
              },
              onDblClick: (event: MouseEvent) => {
                props.open(card(), { x: event.clientX, y: event.clientY });
              },
            });
            return <div {...cardSlot}>{props.render(card)}</div>;
          }}
        </For>
        <For each={arrows().filter((item) => item.edge.label)} keyed={(item) => item.edge._id}>
          {(item) => (
            <div
              class="bs-label"
              data-over={item().label.over ? "" : undefined}
              style={{ left: `${item().label.x}px`, top: `${item().label.y}px` }}
            >
              {item().edge.label}
            </div>
          )}
        </For>
      </div>
    </div>
  );
}
