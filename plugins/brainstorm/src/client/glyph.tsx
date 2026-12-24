/** Line icons from the Brainstorm board in Paper, drawn in a 20 x 20 box. */
export const glyphs = {
  note: "M4 4.5H16V11.5L11.5 16H4Z M11.5 16V11.5H16",
  image: "M3.5 4.5H16.5V15.5H3.5Z M3.5 13L7.5 9.5L11 12.5L13 11L16.5 13.5",
  arrow: "M4 16L15.5 4.5 M8.5 4.5H15.5V11.5",
  edit: "M4 16L5 12.5L13.5 4L16 6.5L7.5 15Z",
  ask: "M3.5 4H16.5V14H9L5.5 17V14H3.5Z",
  minus: "M5 10H15",
  plus: "M10 5V15 M5 10H15",
  fit: "M4 8V4H8 M12 4H16V8 M16 12V16H12 M8 16H4V12",
};

export function Glyph(props: { name: keyof typeof glyphs; size?: 16 | 20 }) {
  return (
    <svg
      viewBox="0 0 20 20"
      width={props.size ?? 20}
      height={props.size ?? 20}
      class="block shrink-0"
      aria-hidden="true"
    >
      <path
        d={glyphs[props.name]}
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  );
}
