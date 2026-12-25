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
  close: "M5.5 5.5L14.5 14.5M14.5 5.5L5.5 14.5",
  bold: "M6 4H11A3 3 0 0 1 11 10H6Z M6 10H12A3 3 0 0 1 12 16H6Z",
  italic: "M8.5 4H14 M6 16H11.5 M11.5 4L8.5 16",
  strike: "M4 10H16 M13.5 6.5C13 4.800 11.700 4 10 4C8 4 6.500 5 6.500 6.800C6.500 8.300 7.500 9.200 10 10C12.500 10.800 13.500 11.700 13.500 13.200C13.500 15 12 16 10 16C8.200 16 6.800 15.200 6.300 13.500",
  code: "M7 6L3 10L7 14 M13 6L17 10L13 14",
  link: "M8.500 11.500A3 3 0 0 0 12.700 11.500L15.200 9A3 3 0 0 0 11 4.800L10 5.800 M11.500 8.500A3 3 0 0 0 7.300 8.500L4.800 11A3 3 0 0 0 9 15.200L10 14.200",
  list: "M8 5.500H16 M8 10H16 M8 14.500H16 M4.200 5.500H4.210 M4.200 10H4.210 M4.200 14.500H4.210",
  check: "M4 4H16V16H4Z M7 10.200L9.200 12.400L13 7.800",
  text: "M4.500 5H15.500 M10 5V15.500",
  quote: "M8 6C6 6.500 4.500 8 4.500 10.500V14H8.500V10H6 M15 6C13 6.500 11.500 8 11.500 10.500V14H15.500V10H13",
  facts: "M4 5.500H7.500 M10 5.500H16 M4 10H7.500 M10 10H16 M4 14.500H7.500 M10 14.500H16",
  tags: "M4 4H10L16.500 10.500L10.500 16.500L4 10Z M7 7H7.010",
  colours: "M10 3.500C12.500 6.500 15 9 15 12A5 5 0 0 1 5 12C5 9 7.500 6.500 10 3.500Z",
  frame: "M3.500 4.500H16.500V15.500H3.500Z M7 10H13",
  picker: "M3 7H17V13H3Z M10 7V13",
  slider: "M3.500 10H8 M12 10H16.500 M10 8A2 2 0 0 1 10 12A2 2 0 0 1 10 8Z",
  field: "M3 6.500H17V13.500H3Z M6 9V11",
  switch: "M7 6H13A4 4 0 0 1 13 14H7A4 4 0 0 1 7 6Z M13 8.500A1.500 1.500 0 0 1 13 11.500A1.500 1.500 0 0 1 13 8.500Z",
  tick: "M4.500 10.500L8.500 14.500L15.500 6",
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
